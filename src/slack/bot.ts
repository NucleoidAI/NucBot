import { App, LogLevel } from "@slack/bolt"
import type { WebClient } from "@slack/web-api"
import type { OpencodeClient } from "@opencode-ai/sdk/v2"
import type { Engine } from "../engine.ts"
import { runTurn, type ToolStep, type TurnResult } from "../core/turn.ts"
import { RepoNotAccessible, type RepoRef } from "../github/app.ts"
import { findRepoCandidates, parseRepo, repoKey, type RepoCache } from "../server/repos.ts"
import type { Store } from "../server/store.ts"

export type SlackBotOptions = {
  botToken: string
  appToken: string
  engine: Engine
  repos: RepoCache
  store: Store
  agent: string
  model?: { providerID: string; modelID: string }
}

type Incoming = {
  channel: string
  threadTs: string
  user: string
  team?: string
  text: string
}

const TOOL_LABELS: Record<string, string> = {
  read: "Reading",
  grep: "Searching",
  glob: "Finding files",
  list: "Listing",
  bash: "Running",
  webfetch: "Fetching",
  websearch: "Searching the web",
  codesearch: "Searching code",
  todowrite: "Plan",
  lsp: "LSP",
}

const HELP = [
  "*NucBot* answers questions about your repositories.",
  "• `@nucbot <question>`: I reply in a thread; keep writing in the thread to continue the conversation.",
  "• Pick a repository by adding `owner/repo` or a GitHub link to your message.",
  "• `@nucbot repo owner/repo`: set this channel's default repository (`repo -` clears it).",
  "• `@nucbot stop`: stop the work running in this thread.",
  "For now I am read-only: I read, search and explain code; I don't change files.",
].join("\n")

function stepLabel(step: ToolStep): string {
  const input = step.input
  const name = TOOL_LABELS[step.tool] ?? step.tool
  const arg =
    input.filePath ?? input.pattern ?? input.command ?? input.url ?? input.query ?? input.path ?? step.title ?? ""
  const text = String(arg).replace(/\s+/g, " ").slice(0, 80)
  return text ? `${name}: \`${text.replace(/`/g, "'")}\`` : name
}

function summarize(result: TurnResult, steps: number): string {
  const parts = [
    result.modelID ?? "",
    steps ? `${steps} steps` : "",
    result.tokens.input ? `${Math.round(result.tokens.input / 1000)}k context` : "",
    `${result.seconds}s`,
    result.cost > 0 ? `$${result.cost.toFixed(4)}` : "",
  ]
  return parts.filter(Boolean).join(" · ")
}

function chunks(text: string, size = 11_000): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > size) {
    const cut = rest.lastIndexOf("\n", size) > size / 2 ? rest.lastIndexOf("\n", size) : size
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest.trim()) out.push(rest)
  return out
}

export class SlackBot {
  readonly app: App
  private queues = new Map<string, Promise<void>>()
  private running = new Map<string, { client: OpencodeClient; sessionID: string }>()

  constructor(private readonly options: SlackBotOptions) {
    this.app = new App({
      token: options.botToken,
      appToken: options.appToken,
      socketMode: true,
      logLevel: LogLevel.WARN,
    })

    this.app.event("app_mention", async ({ event, context }) => {
      if (this.isExternal(event as { user_team?: string }, context.teamId)) return
      if (!event.user) return
      this.enqueue({
        channel: event.channel,
        threadTs: event.thread_ts ?? event.ts,
        user: event.user,
        team: context.teamId,
        text: event.text,
      })
    })

    this.app.message(async ({ message, context }) => {
      const m = message as {
        channel_type?: string
        subtype?: string
        bot_id?: string
        user?: string
        text?: string
        channel: string
        ts: string
        thread_ts?: string
        user_team?: string
      }
      if (m.channel_type !== "im" || m.subtype || m.bot_id || !m.user || !m.text) return
      if (this.isExternal(m, context.teamId)) return
      this.enqueue({ channel: m.channel, threadTs: m.thread_ts ?? m.ts, user: m.user, team: context.teamId, text: m.text })
    })
  }

  async start() {
    await this.app.start()
  }

  async stop() {
    await this.app.stop()
  }

  private isExternal(event: { user_team?: string }, teamId?: string): boolean {
    return Boolean(event.user_team && teamId && event.user_team !== teamId)
  }

  private enqueue(msg: Incoming) {
    const key = `${msg.channel}:${msg.threadTs}`
    const text = msg.text.replace(/<@[A-Z0-9]+>/g, "").trim()
    if (/^(stop|cancel|abort)$/i.test(text)) {
      void this.abort(key, msg)
      return
    }
    const previous = this.queues.get(key) ?? Promise.resolve()
    const next = previous
      .then(() => this.handle(key, { ...msg, text }))
      .catch((err: unknown) => this.reply(msg, `✘ ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        if (this.queues.get(key) === next) this.queues.delete(key)
      })
    this.queues.set(key, next)
  }

  private get client(): WebClient {
    return this.app.client
  }

  private async reply(msg: Incoming, text: string) {
    await this.client.chat.postMessage({ channel: msg.channel, thread_ts: msg.threadTs, text }).catch(() => {})
  }

  private async abort(key: string, msg: Incoming) {
    const run = this.running.get(key)
    if (!run) return this.reply(msg, "Nothing is running in this thread.")
    await run.client.session.abort({ sessionID: run.sessionID }).catch(() => {})
  }

  private async resolveRepo(msg: Incoming): Promise<{ ref?: RepoRef; note?: string }> {
    for (const candidate of findRepoCandidates(msg.text)) {
      try {
        await this.options.repos.checkout(candidate)
        return { ref: candidate }
      } catch (err) {
        if (!(err instanceof RepoNotAccessible)) throw err
        if (msg.text.toLowerCase().includes(`github.com/${repoKey(candidate)}`)) return { note: err.message }
      }
    }
    const thread = this.options.store.thread(`${msg.channel}:${msg.threadTs}`)
    const fallback = thread?.repo ?? this.options.store.channelRepo(msg.channel)
    return { ref: fallback ? parseRepo(fallback) : undefined }
  }

  private async handle(key: string, msg: Incoming) {
    const { store, repos, engine } = this.options
    if (!msg.text || /^help$/i.test(msg.text)) return this.reply(msg, HELP)

    const repoCommand = msg.text.match(/^repo(?:\s+(\S+))?$/i)
    if (repoCommand) {
      const value = repoCommand[1]
      if (!value) {
        const current = store.channelRepo(msg.channel)
        return this.reply(msg, current ? `This channel's default repository: \`${current}\`` : "This channel has no default repository.")
      }
      if (value === "-") {
        store.setChannelRepo(msg.channel, undefined)
        return this.reply(msg, "Cleared this channel's default repository.")
      }
      const ref = parseRepo(value)
      if (!ref) return this.reply(msg, "Use the form `owner/repo`.")
      await repos.checkout(ref)
      store.setChannelRepo(msg.channel, repoKey(ref))
      return this.reply(msg, `This channel's default repository is now \`${repoKey(ref)}\`.`)
    }

    const { ref, note } = await this.resolveRepo(msg)
    if (note) return this.reply(msg, `✘ ${note}`)
    const directory = ref ? await repos.checkout(ref) : await repos.scratch()
    const repo = ref ? repoKey(ref) : undefined
    const client = engine.clientFor(directory)

    let thread = store.thread(key)
    if (!thread || thread.directory !== directory) {
      const created = await client.session.create({ title: `Slack: ${msg.text.slice(0, 60)}` })
      if (!created.data) throw new Error("Could not create a session")
      thread = { sessionID: created.data.id, repo, directory, updatedAt: Date.now() }
    }
    store.setThread(key, { ...thread, updatedAt: Date.now() })

    await this.runInThread(key, msg, client, thread.sessionID, repo)
  }

  private async runInThread(key: string, msg: Incoming, client: OpencodeClient, sessionID: string, repo?: string) {
    const slack = this.client
    const where = repo ? ` · \`${repo}\`` : ""
    const status = await slack.chat.postMessage({
      channel: msg.channel,
      thread_ts: msg.threadTs,
      text: `⏳ Looking…${where}`,
    })

    const done: string[] = []
    let current = ""
    let statusTimer: ReturnType<typeof setTimeout> | undefined
    let statusDirty = false
    const renderStatus = () => {
      const lines = [`⏳ ${current || "Thinking…"}${where}`, ...done.slice(-4).map((l) => `✓ ${l}`)]
      return lines.join("\n")
    }
    const scheduleStatus = () => {
      statusDirty = true
      if (statusTimer || !status.ts) return
      statusTimer = setTimeout(() => {
        statusTimer = undefined
        if (!statusDirty) return
        statusDirty = false
        slack.chat.update({ channel: msg.channel, ts: status.ts!, text: renderStatus() }).catch(() => {})
      }, 1500)
    }

    let streamer: ReturnType<WebClient["chatStream"]> | undefined
    let streamFailed = false
    let streamed = ""
    let streamChain: Promise<unknown> = Promise.resolve()
    const append = (delta: string) => {
      streamed += delta
      if (streamFailed) return
      streamer ??= slack.chatStream({
        channel: msg.channel,
        thread_ts: msg.threadTs,
        recipient_user_id: msg.user,
        ...(msg.team ? { recipient_team_id: msg.team } : {}),
      })
      const s = streamer
      streamChain = streamChain.then(() => s.append({ markdown_text: delta })).catch(() => {
        streamFailed = true
      })
    }

    this.running.set(key, { client, sessionID })
    let result: TurnResult
    try {
      result = await runTurn(
        this.options.engine,
        client,
        { sessionID, text: msg.text, agent: this.options.agent, model: this.options.model },
        {
          onText: append,
          onTool: (step) => {
            if (step.status === "pending" || step.status === "running") current = stepLabel(step)
            else if (step.status === "completed") {
              done.push(stepLabel(step))
              current = ""
            } else if (step.status === "error") current = `${stepLabel(step)} (failed)`
            scheduleStatus()
          },
        },
      )
    } finally {
      this.running.delete(key)
      clearTimeout(statusTimer)
    }

    await streamChain
    const summary = summarize(result, done.length)
    if (streamer && !streamFailed) {
      await streamer.stop().catch(() => {
        streamFailed = true
      })
    }
    if ((!streamer || streamFailed) && result.text) {
      for (const part of chunks(result.text)) {
        await slack.chat.postMessage({ channel: msg.channel, thread_ts: msg.threadTs, markdown_text: part })
      }
    }
    if (result.error) await this.reply(msg, `✘ ${result.error}`)
    else if (result.aborted) await this.reply(msg, "⏹ Stopped.")
    else if (!result.text && !streamed) await this.reply(msg, "I could not produce an answer.")

    if (status.ts) {
      const icon = result.error ? "✘" : result.aborted ? "⏹" : "✔"
      await slack.chat.update({ channel: msg.channel, ts: status.ts, text: `${icon} ${summary}${where}` }).catch(() => {})
    }
  }
}
