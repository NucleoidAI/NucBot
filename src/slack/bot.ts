import { App, LogLevel, type BlockAction, type ButtonAction, type GlobalShortcut, type MessageShortcut, type OverflowAction, type RespondFn, type types } from "@slack/bolt"
import { Cron } from "croner"
import type { WebClient } from "@slack/web-api"
import type { Command, OpencodeClient } from "@opencode-ai/sdk/v2"
import type { Engine } from "../engine.ts"
import { waitFor } from "../core/wait.ts"
import { runTurn, type PermissionReply, type PermissionRequest, type ToolStep, type TurnResult } from "../core/turn.ts"
import { RepoNotAccessible, type RepoRef } from "../github/account.ts"
import { findRepoCandidates, parseRepo, repoKey, type RepoCache } from "../server/repos.ts"
import type { History } from "../server/history.ts"
import { cardByIdentifier, type Card } from "../server/pickup.ts"
import { dockmonUpdate, parseLandRequest, validBranch, type Land, type LandResult } from "../server/land.ts"
import type { Schedule, Store } from "../server/store.ts"
import type { SlackPerson, Team } from "../server/team.ts"
import type { SlackMessage } from "../hooks/threads.ts"
import { importItems, type ImportResult } from "../hooks/service.ts"
import { assignIssue, createCard, issueByIdentifier, linearViewer, startIssue } from "../hooks/linear.ts"
import { cardDescription, cardTitle, draftPrompt, mentionedUsers, slackToMarkdown, featureRequest, feedbackKind, isApproval, isReplyTo, liveFallback, livePrompt, parseDraftReply, type FeedbackMessage } from "./feedback.ts"
import {
  ACTION,
  SHORTCUT,
  VIEW,
  askText,
  askView,
  bugText,
  bugView,
  cardBlocks,
  cardIdentifiers,
  decodeOrigin,
  draftBlocks,
  draftClosed,
  featureText,
  featureView,
  landView,
  parseCardChoice,
  parsePermissionChoice,
  permissionAnswered,
  permissionPrompt,
  readBug,
  readFeature,
  readLand,
  readSchedule,
  scheduleCron,
  scheduleView,
  stopBlock,
  summarizeText,
  summaryBlock,
  type CardRow,
  type CardVerb,
  type Origin,
} from "./interactive.ts"
import { checkCron, checkSchedule, describeCron, formatTime, nextRun, parseWhen, TIMEZONE, upcomingRuns, type ScheduleInput } from "./schedule.ts"

export type SlackBotOptions = {
  botToken: string
  appToken: string
  engine: Engine
  coderEngine?: Engine
  repos: RepoCache
  store: Store
  history?: History
  team?: Team
  agent: string
  coderRepos?: string[]
  coderChannel?: string
  linearKey?: string
  deployedHas?: (sha: string) => Promise<boolean>
  cardThread?: (id: string, search?: boolean) => Promise<{ ts: string } | undefined>
  claimThread?: (id: string, channel: string, ts: string) => void
  feedbackChannel?: string
  feedbackRepo?: string
  feedbackTeam?: string
  feedbackLabel?: string
  land?: Land
}

type CardRun = { directory: string; repos: string[]; card: string }

type Incoming = {
  channel: string
  threadTs: string
  user: string
  team?: string
  text: string
  raw?: string
  scheduleId?: number
}

export type RunningInfo = {
  key: string
  runId?: number
  scheduleId?: number
  channel: string
  threadTs: string
  user: string
  agent: string
  repo?: string
  text: string
  startedAt: number
  current: string
  steps: number
}

export type ScheduleView = Schedule & { when: string; nextRunAt?: number; channelName: string; targetNames: string[]; createdByName: string; images?: Record<string, string> }

type SlashCommand = { name: string; arguments: string; agent?: string }

type Parsed = { error: string } | { text: string; picked?: string; command?: SlashCommand }

export const SLACK_AGENTS: Record<string, string> = {
  mentor: "nucbot-manager",
  coder: "nucbot-coder",
  docs: "nucbot-docs",
}

const CODER = "nucbot-coder"

const APPROVAL_MS = 20 * 60_000

const LINEAR_POST_WAIT_MS = 2 * 60_000

const LINEAR_POST_CHECK_MS = 10_000

const CARD_COMMANDS = ["stale", "idle"]

const AGENT_ALIASES: Record<string, string> = { manager: "nucbot-manager" }

function agentFor(word: string): string | undefined {
  const name = word.toLowerCase().replace(/:$/, "")
  if (SLACK_AGENTS[name]) return SLACK_AGENTS[name]
  if (AGENT_ALIASES[name]) return AGENT_ALIASES[name]
  return Object.values(SLACK_AGENTS).includes(name) ? name : undefined
}

function agentName(agent: string): string {
  return Object.entries(SLACK_AGENTS).find(([, id]) => id === agent)?.[0] ?? agent
}

const agentList = () => Object.keys(SLACK_AGENTS).map((n) => `\`${n}\``).join(", ")

export function slackReplyContext(custom?: Record<string, string>): string {
  const own = Object.keys(custom ?? {})
    .filter((name) => name.toLowerCase().includes("nucbot"))
    .sort()
  return [
    "# Slack messages",
    "Make every human-readable Slack message, including messages inside a report, easy to scan:",
    "• Lead with the answer or outcome. Use the fewest words that fully answer; no preamble, repeated request, process narration or closing summary.",
    "• Keep paragraphs to one or two short sentences. Use `•` bullets whenever you list multiple items, with one fact per bullet.",
    "• Add one or two fitting emojis to each standalone message or section. Prefer NucBot's own custom emojis where they fit, and never invent custom emoji names.",
    "• Keep the requester's language and required links, identifiers, code and structured output. Do not cut content explicitly requested for a Linear card or document.",
    own.length ? `Available NucBot custom emojis: ${own.map((name) => `:${name}:`).join(" ")}.` : "No NucBot custom emoji list is available; use standard Slack emojis.",
  ].join("\n")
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

const help = (current: string) => [
  `:wave: *NucBot* · default agent: \`${agentName(current)}\``,
  "• `@nucbot <message>`: ask here; keep writing in the thread to continue.",
  `• Agents: \`mentor\` for Linear, \`coder\` for code and PRs, \`docs\` for documents. Pick one with \`@nucbot coder …\` (${agentList()}); coder works only in a card's dev-channel thread.`,
  "• Commands: `@nucbot /<command>` or `/nucbot <command>`; `@nucbot commands` lists them. In a thread, use `@nucbot /<command>`.",
  "• Settings: `agent coder` or `repo owner/repo`; `agent`/`repo` shows the setting and `-` resets it. You can also name `owner/repo` in a message.",
  "• Schedules: `schedule add <when> <message>`; `schedule` lists and `schedule rm <id>` removes. Add `→ @person` to send DMs.",
  "• Deploy: `land <branch>` or `land <repo> <branch>`; in a card thread, `land` uses the card's branch.",
  "• `stop`: stop this thread's run.",
].join("\n")

function stepLabel(step: ToolStep): string {
  const input = step.input
  if (step.tool.startsWith("linear_")) {
    const action = step.tool.slice("linear_".length).replace(/_/g, " ")
    const subject = String(input.id ?? input.issueId ?? input.query ?? input.title ?? "").replace(/\s+/g, " ").slice(0, 80)
    return subject ? `Linear ${action}: \`${subject.replace(/`/g, "'")}\`` : `Linear ${action}`
  }
  if (step.tool.startsWith("granola_")) {
    const action = step.tool.slice("granola_".length).replace(/_/g, " ")
    const subject = String(input.query || (Array.isArray(input.ids) ? input.ids.join(", ") : "") || input.folder || "").replace(/\s+/g, " ").slice(0, 80)
    return subject ? `Granola ${action}: \`${subject.replace(/`/g, "'")}\`` : `Granola ${action}`
  }
  const name = TOOL_LABELS[step.tool] ?? step.tool
  const arg =
    input.filePath ?? input.pattern ?? input.command ?? input.url ?? input.query ?? input.path ?? step.title ?? ""
  const text = String(arg).replace(/\s+/g, " ").slice(0, 80)
  return text ? `${name}: \`${text.replace(/`/g, "'")}\`` : name
}

function elapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  if (m < 60) return seconds % 60 ? `${m}m ${seconds % 60}s` : `${m}m`
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`
}

function footnote(text: string): { text: string; blocks: types.KnownBlock[] } {
  return { text, blocks: [{ type: "context", elements: [{ type: "mrkdwn", text }] }] }
}

function cardLink(card: Card): string {
  return `<${card.url}|${card.identifier} ${card.title.replace(/[<>|]/g, " ")}>`
}

function summarize(result: TurnResult, steps: number, agent: string, repo?: string) {
  const icon = result.error ? ":x:" : result.aborted ? ":black_square_for_stop:" : ":white_check_mark:"
  const parts = [
    `*${agentName(agent)}*`,
    repo ? `\`${repo}\`` : "",
    elapsed(result.seconds),
    steps ? `${steps} ${steps === 1 ? "step" : "steps"}` : "",
  ]
  return footnote(`${icon}  ${parts.filter(Boolean).join("  ·  ")}`)
}

function longTime(ms: number): string {
  const text = new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(ms))
  return `${text} (${TIMEZONE}, ${new Date(ms).toISOString()})`
}

function commandContext(name: string, previous: number | undefined): string {
  return [
    "# This run",
    `Now: ${longTime(Date.now())}.`,
    previous ? `\`/${name}\` last ran in this conversation on ${longTime(previous)}.` : `\`/${name}\` has not run in this conversation before.`,
  ].join("\n")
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

function threadTitle(text: string): string {
  const plain = text
    .replace(/<@[A-Z0-9]+>/g, "")
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
    .replace(/<([^|>]+)\|([^>]+)>/g, "$2")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  return plain.length > 60 ? `${plain.slice(0, 59)}…` : plain || "New chat"
}

function contextChannel(id?: string): string | undefined {
  return id && /^[CG][A-Z0-9]+$/.test(id) ? id : undefined
}

export const SLASH_COMMANDS = ["standup", "summarize", "stale", "idle", "bug", "feature", "ask", "doc", "product-doc", "release-notes", "doc-update", "schedule", "land"]

export class SlackBot {
  readonly app: App
  private queues = new Map<string, Promise<void>>()
  private running = new Map<string, { client: OpencodeClient; sessionID: string; info: RunningInfo }>()
  private channelNames = new Map<string, string>()
  private workspaceUrl?: string
  private jobs = new Map<number, Cron>()
  private names = new Map<string, string>()
  private botId?: string
  private channelWatcher?: (channel: string, message: SlackMessage) => void
  private emojiCache?: { at: number; list?: Record<string, string> }
  private peopleCache?: { at: number; list: Promise<SlackPerson[]> }
  private lastWork = new Map<string, { msg: Incoming; work: () => Promise<unknown> }>()
  private approvals = new Map<string, { key: string; agent: string; owner?: string; decide: (reply: PermissionReply, by?: string) => void }>()
  private cardUrls = new Map<string, string>()
  private viewer?: Promise<{ id: string; name: string }>
  private botUserId?: string
  private approving = new Set<string>()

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

    for (const name of ["nucbot", ...SLASH_COMMANDS]) this.app.command(`/${name}`, async ({ command, ack, respond, context }) => {
      await ack()
      const typed = command.text.trim()
      if (name === "land" && !typed) {
        await this.openLandForm(command.trigger_id, { channel: command.channel_id })
        return
      }
      const input = name === "nucbot" ? typed : `${name} ${typed}`.trim()
      const shown = `/${name} ${typed}`.trim().replace(/`/g, "'")
      const posted = await this.client.chat
        .postMessage({ channel: command.channel_id, text: `<@${command.user_id}>: \`${shown}\`` })
        .catch(() => undefined)
      if (!posted?.ts) {
        await respond({
          response_type: "ephemeral",
          text: "I can't post in this conversation. Invite me with `/invite @nucbot`, or send me a DM.",
        }).catch(() => {})
        return
      }
      this.enqueue({
        channel: command.channel_id,
        threadTs: posted.ts,
        user: command.user_id,
        team: context.teamId,
        text: await this.slashText(input),
      })
    })

    this.app.event("assistant_thread_started", async ({ event }) => {
      const t = event.assistant_thread
      const near = contextChannel(t.context.channel_id)
      this.options.store.setAssistantThread(`${t.channel_id}:${t.thread_ts}`, { context: near })
      await this.suggestPrompts(t.channel_id, t.thread_ts, near)
    })

    this.app.event("assistant_thread_context_changed", async ({ event }) => {
      const t = event.assistant_thread
      const key = `${t.channel_id}:${t.thread_ts}`
      const near = contextChannel(t.context.channel_id)
      const titled = this.options.store.assistantThread(key)?.titled
      this.options.store.setAssistantThread(key, { context: near })
      if (!titled) await this.suggestPrompts(t.channel_id, t.thread_ts, near)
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
        message?: SlackMessage
      }
      if (m.channel_type === "channel" || m.channel_type === "group") {
        if (m.channel === this.options.feedbackChannel && !this.isExternal(m, context.teamId)) void this.feedbackMessage(m, context.teamId)
        const seen = m.subtype === "message_changed" ? m.message : (m as SlackMessage)
        if (seen && seen.bot_id !== this.botId && m.subtype !== "message_deleted") {
          this.channelWatcher?.(m.channel, seen)
          if (seen.bot_id && m.subtype !== "message_changed") void this.landUpdated(seen)
        }
        return
      }
      if (m.channel_type !== "im" || m.subtype || m.bot_id || !m.user || !m.text) return
      if (this.isExternal(m, context.teamId)) return
      const threadTs = m.thread_ts ?? m.ts
      this.nameThread(m.channel, threadTs, m.text)
      this.enqueue({ channel: m.channel, threadTs, user: m.user, team: context.teamId, text: m.text })
    })

    this.app.event("reaction_added", async ({ event }) => {
      const item = event.item as { type: string; channel?: string; ts?: string }
      if (item.type !== "message" || !item.ts || item.channel !== this.options.feedbackChannel || !isApproval(event.reaction)) return
      void this.approveSuggestion(item.ts, event.user)
    })

    this.interactions()
  }

  async start() {
    await this.app.start()
    const auth = await this.client.auth.test().catch(() => undefined)
    this.workspaceUrl = auth?.url
    this.botId = auth?.bot_id
    this.botUserId = auth?.user_id
    if (this.options.feedbackChannel) await this.client.conversations.join({ channel: this.options.feedbackChannel }).catch(() => {})
    for (const schedule of this.options.store.schedules()) this.register(schedule)
    for (const [key, suggestion] of this.options.store.suggestions()) {
      if (suggestion.merged && !suggestion.live) void this.announceLive(key, true)
    }
  }

  async stop() {
    for (const job of this.jobs.values()) job.stop()
    this.jobs.clear()
    await this.app.stop()
  }

  private async suggestPrompts(channel: string, threadTs: string, near?: string) {
    const prompts = [
      { title: "Yesterday's standup", message: "/standup" },
      { title: "Which cards are stuck?", message: "/stale" },
      { title: "Who has no card?", message: "/idle" },
      near
        ? { title: "Catch me up on this channel", message: `Catch me up on what happened in <#${near}> today.` }
        : { title: "What can you do?", message: "help" },
    ]
    await this.client.assistant.threads
      .setSuggestedPrompts({ channel_id: channel, thread_ts: threadTs, title: "Try one of these", prompts })
      .catch(() => {})
  }

  private nameThread(channel: string, threadTs: string, text: string) {
    const key = `${channel}:${threadTs}`
    const thread = this.options.store.assistantThread(key)
    if (!thread || thread.titled) return
    this.options.store.setAssistantThread(key, { titled: true })
    void this.client.assistant.threads.setTitle({ channel_id: channel, thread_ts: threadTs, title: threadTitle(text) }).catch(() => {})
  }

  private async nearContext(key: string): Promise<string | undefined> {
    const near = this.options.store.assistantThread(key)?.context
    if (!near) return undefined
    const name = await this.channelName(near)
    return [
      "# Where the user is",
      `The user is talking to you in Slack's side panel, opened next to the channel <#${near}> (${name}, id ${near}).`,
      `When they say "this channel", "here" or "this conversation", they mean that channel. Read it with the Slack tools when you have them and need it.`,
    ].join("\n")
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
    this.submit(key, msg, () => this.handle(key, { ...msg, text, raw: msg.text }))
  }

  private submit(key: string, msg: Incoming, work: () => Promise<unknown>, remember = true) {
    if (remember) {
      this.lastWork.delete(key)
      this.lastWork.set(key, { msg, work })
      if (this.lastWork.size > 500) this.lastWork.delete(this.lastWork.keys().next().value!)
    }
    const previous = this.queues.get(key) ?? Promise.resolve()
    const next = previous
      .then(async () => {
        await work()
      })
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
    const near = this.options.store.assistantThread(`${msg.channel}:${msg.threadTs}`)?.context
    const fallback = thread?.repo ?? this.options.store.channelRepo(msg.channel) ?? (near ? this.options.store.channelRepo(near) : undefined)
    return { ref: fallback ? parseRepo(fallback) : undefined }
  }

  private async handle(key: string, msg: Incoming) {
    const { store, repos, engine } = this.options
    const channelAgent = () => store.channelAgent(msg.channel) ?? this.options.agent
    if (msg.text && store.suggestion(key)?.state === "drafting") return this.draft(key, msg.text)
    if (!msg.text || /^help$/i.test(msg.text)) return this.reply(msg, help(channelAgent()))

    const agentCommand = msg.text.match(/^agent(?:\s+(\S+))?$/i)
    if (agentCommand) {
      const value = agentCommand[1]
      if (!value) return this.reply(msg, `This channel's default agent: \`${agentName(channelAgent())}\`.`)
      if (value === "-") {
        store.setChannelAgent(msg.channel, undefined)
        return this.reply(msg, `This channel's default agent is back to \`${agentName(this.options.agent)}\`.`)
      }
      const agent = agentFor(value)
      if (!agent) return this.reply(msg, `Unknown agent \`${value}\`. Use one of ${agentList()}.`)
      store.setChannelAgent(msg.channel, agent)
      return this.reply(msg, `This channel's default agent is now \`${agentName(agent)}\`.`)
    }

    if (/^commands$/i.test(msg.text)) {
      const commands = await this.commands()
      if (!commands.length) return this.reply(msg, "No commands are set up.")
      return this.reply(
        msg,
        commands
          .map((c) => `• \`/${c.name}\`${c.agent ? ` (${agentName(c.agent)})` : ""}${c.description ? `: ${c.description}` : ""}`)
          .join("\n"),
      )
    }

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

    const scheduleCommand = msg.text.match(/^schedules?(?:\s+([\s\S]*))?$/i)
    if (scheduleCommand) return this.scheduleCommand(msg, (scheduleCommand[1] ?? "").trim())

    const landWords = msg.text.match(/^land(?:\s+([\s\S]+))?$/i)
    if (landWords) return this.landCommand(key, msg, landWords[1])

    const parsed = await this.interpret(msg.text)
    if ("error" in parsed) return this.reply(msg, parsed.error)
    msg = { ...msg, text: parsed.text }
    const { ref, note } = await this.resolveRepo(msg)
    if (note) return this.reply(msg, `✘ ${note}`)
    const agent = parsed.command?.agent ?? parsed.picked ?? store.thread(key)?.agent ?? channelAgent()
    const refused = this.refusal(msg.user, agent)
    if (refused) return this.reply(msg, refused)
    if (agent === CODER) {
      const id = store.thread(key)?.card
      if (!id)
        return this.reply(
          msg,
          "The coder works only on a Linear card, in the card's thread in the dev channel. To start it, assign the card to NucBot and move it to In Progress, or ask the mentor to.",
        )
      const card = this.options.linearKey ? await cardByIdentifier(this.options.linearKey, id) : undefined
      if (!card) return this.reply(msg, `✘ Could not read ${id} from Linear.`)
      return this.runCard(key, msg, card, parsed.command)
    }
    await this.launch(key, msg, agent, ref, parsed.command)
  }

  private refusal(user: string, agent: string): string | undefined {
    const team = this.options.team
    if (!team || team.canUse(user, agent)) return undefined
    const allowed = team.allowedAgents(user, Object.values(SLACK_AGENTS)).map(agentName)
    return [
      `You cannot use the \`${agentName(agent)}\` agent. An admin can give you access on the Team page of the NucBot admin.`,
      allowed.length ? `You can use ${allowed.map((a) => `\`${a}\``).join(", ")}: start your message with its name, e.g. \`@nucbot ${allowed[0]} …\`.` : "",
    ]
      .filter(Boolean)
      .join(" ")
  }

  private async slashText(text: string): Promise<string> {
    const lead = text.match(/^\S+\s+/)?.[0] ?? ""
    const head = lead && agentFor(lead.trim()) ? lead : ""
    const rest = text.slice(head.length)
    const word = rest.match(/^[\w-]+(?=\s|$)/)?.[0]?.toLowerCase()
    if (!word) return text
    const known = (await this.commands()).some((c) => c.name === word)
    return known ? `${head}/${rest}` : text
  }

  private async interpret(input: string): Promise<Parsed> {
    let text = input
    const prefix = text.match(/^(\S+)(?:\s+([\s\S]*))?$/)
    const picked = prefix ? agentFor(prefix[1]!) : undefined
    if (picked) {
      text = (prefix![2] ?? "").trim()
      if (!text) return { error: `Write your message after \`${agentName(picked)}\`, e.g. \`@nucbot ${agentName(picked)} …\`.` }
    }
    const slash = text.match(/^\/([\w-]+)(?:\s+([\s\S]*))?$/)
    if (!slash) return { text, picked }
    const found = (await this.commands()).find((c) => c.name === slash[1]!.toLowerCase())
    if (!found) return { error: `Unknown command \`/${slash[1]}\`. \`@nucbot commands\` lists them.` }
    return { text, picked, command: { name: found.name, arguments: (slash[2] ?? "").trim(), agent: found.agent } }
  }

  private async launch(key: string, msg: Incoming, agent: string, ref: RepoRef | undefined, command?: SlashCommand, card?: CardRun) {
    const { store, repos, engine } = this.options
    const coding = agent === CODER
    const runner = coding ? this.options.coderEngine : engine
    if (!runner)
      return this.reply(msg, "✘ The coder needs a GitHub login on the server (`gh auth login`, or `GH_TOKEN` in `.env`), so it cannot work yet.")
    if (coding && !card) return this.reply(msg, "The coder works only on a Linear card, in the card's thread in the dev channel.")
    const directory = card ? card.directory : ref ? await repos.checkout(ref) : await repos.scratch()
    const repo = card ? card.repos.join(", ") : ref ? repoKey(ref) : undefined
    const client = runner.clientFor(directory)

    const previous = store.thread(key)
    let thread = previous
    if (!thread || thread.directory !== directory) {
      const created = await client.session.create({ title: `Slack: ${msg.text.slice(0, 60)}` })
      if (!created.data) throw new Error("Could not create a session")
      thread = { sessionID: created.data.id, repo: card ? card.repos[0] : repo, repos: card?.repos, directory, updatedAt: Date.now() }
    }
    store.setThread(key, { ...thread, card: card?.card ?? previous?.card, agent, updatedAt: Date.now() })

    await this.runInThread(key, msg, runner, client, thread.sessionID, agent, repo, command)
  }

  private async landCommand(key: string, msg: Incoming, args?: string) {
    const land = this.options.land
    if (!land?.enabled) return this.reply(msg, "Deploying to land is not set up on this server (`NUCBOT_LAND_WORKFLOWS`).")
    const usage = `Name the branch: \`land <branch>\` or \`land <repo> <branch>\`, with a repository of ${land.list().map((t) => `\`${t.repo.repo}\``).join(", ")}.`
    let result: LandResult
    if (args?.trim()) {
      const request = parseLandRequest(args)
      if (!request) return this.reply(msg, usage)
      const refused = this.refusal(msg.user, CODER)
      if (refused) return this.reply(msg, refused)
      result = await land.startBranch(request.branch, request.repo)
    } else {
      const card = this.options.store.thread(key)?.card
      if (!card) return this.reply(msg, `In a card's thread, \`land\` deploys the card's branch. ${usage}`)
      const refused = this.refusal(msg.user, CODER)
      if (refused) return this.reply(msg, refused)
      result = await land.start(card)
    }
    if (!result.ok) return this.reply(msg, `✘ ${result.message}`)
    const { target, branch, run } = result
    const who = /^[UW][A-Z0-9]+$/.test(msg.user) ? `<@${msg.user}>` : "Someone"
    if (!run) return this.reply(msg, `:rocket: ${who} started \`${target.workflow}\` on \`${target.repo.repo}:${branch}\`, but I could not find its run yet: check GitHub Actions.`)
    await this.reply(msg, `:rocket: ${who} started deploying \`${target.repo.repo}:${branch}\` to land: <${run.url}|workflow run>. I'll let you know when it is live.`)
    const mention = /^[UW][A-Z0-9]+$/.test(msg.user) ? `<@${msg.user}> ` : ""
    void land
      .wait(target, branch, run)
      .then(async (done) => {
        if (done.status !== "completed") return this.reply(msg, `${mention}The land deploy of \`${branch}\` is still running after 45 minutes: <${done.url}|workflow run>.`)
        if (done.conclusion !== "success")
          return this.reply(msg, `${mention}✘ The land deploy of \`${branch}\` ended with \`${done.conclusion}\`: <${done.url}|workflow run>.`)
        if (!target.image) return this.reply(msg, `${mention}:white_check_mark: \`${branch}\` is built and pushed to land.`)
        await this.reply(msg, `:package: \`${branch}\` is built and pushed as \`${target.image}\`. Waiting for land to pick it up.`)
        this.waitForLand({ image: target.image, after: Date.now() - 60_000, channel: msg.channel, threadTs: msg.threadTs, mention, branch })
      })
      .catch(() => {})
  }

  private landWaits: { image: string; after: number; channel: string; threadTs: string; mention: string; branch: string; timer: ReturnType<typeof setTimeout> }[] = []

  private landSeen: { image: string; ok: boolean; at: number }[] = []

  private waitForLand(wait: { image: string; after: number; channel: string; threadTs: string; mention: string; branch: string }) {
    const seen = this.landSeen.find((u) => u.image === wait.image && u.at >= wait.after)
    if (seen) {
      void this.postMessage(wait.channel, wait.threadTs, this.landResult(wait, seen.ok)).catch(() => {})
      return
    }
    const timer = setTimeout(() => {
      this.landWaits = this.landWaits.filter((w) => w.timer !== timer)
      void this.postMessage(
        wait.channel,
        wait.threadTs,
        `${wait.mention}\`${wait.branch}\` was pushed, but land has not reported updating \`${wait.image}\` in 30 minutes. Check DockMon.`,
      ).catch(() => {})
    }, 30 * 60_000)
    this.landWaits.push({ ...wait, timer })
  }

  private landResult(wait: { image: string; mention: string; branch: string }, ok: boolean): string {
    return ok ? `${wait.mention}:white_check_mark: \`${wait.branch}\` is live on land.` : `${wait.mention}✘ Land failed to update \`${wait.image}\` with \`${wait.branch}\`. Check DockMon.`
  }

  private async landUpdated(message: SlackMessage) {
    const update = dockmonUpdate(JSON.stringify([message.text ?? "", message.attachments ?? null, message.blocks ?? null]))
    if (!update) return
    const at = Number(message.ts) * 1000
    this.landSeen = [...this.landSeen.filter((u) => Date.now() - u.at < 60 * 60_000), { ...update, at }].slice(-50)
    const due = this.landWaits.filter((w) => w.image === update.image && at >= w.after)
    if (!due.length) return
    this.landWaits = this.landWaits.filter((w) => !due.includes(w))
    for (const w of due) {
      clearTimeout(w.timer)
      await this.postMessage(w.channel, w.threadTs, this.landResult(w, update.ok)).catch(() => {})
    }
  }

  private async cardHome(card: Card): Promise<{ channel: string; threadTs: string } | undefined> {
    const channel = this.options.coderChannel
    if (!channel) return undefined
    const lookup = this.options.cardThread
    let searched = false
    const known = lookup
      ? await waitFor(() => lookup(card.identifier, !searched).finally(() => (searched = true)), { timeoutMs: LINEAR_POST_WAIT_MS, everyMs: LINEAR_POST_CHECK_MS })
      : undefined
    if (known) return { channel, threadTs: known.ts }
    const ts = await this.postMessage(channel, undefined, `:hammer_and_wrench: ${cardLink(card)}`)
    if (!ts) return undefined
    this.options.claimThread?.(card.identifier, channel, ts)
    return { channel, threadTs: ts }
  }

  private async runCard(key: string, msg: Incoming, card: Card, command?: SlashCommand) {
    const { named, all } = await this.cardRepos(key, msg.channel, card)
    if (!all.length)
      return this.reply(
        msg,
        `:warning: ${cardLink(card)} has no repository. Add \`Repository: owner/repo\` to its description, then move it out of In Progress and back.`,
      )
    const repos = all.map(repoKey)
    this.cardUrls.set(card.identifier, card.url)
    const context = [
      "",
      `Card: ${card.identifier} ${card.title} (${card.url}).`,
      `Your working directory holds a work copy of each of these repositories, in \`owner/repo\` folders: ${repos.map((r) => `\`${r}\``).join(", ")}.`,
      named.length ? `The card names: ${named.map((r) => `\`${repoKey(r)}\``).join(", ")}.` : "The card names no repository: tell from the card and the code which ones it is about.",
    ].join("\n")
    const directory = await this.options.repos.cardWorkspace(all, card.identifier)
    await this.launch(key, { ...msg, text: `${msg.text}\n${context}` }, CODER, all[0], command, { directory, repos, card: card.identifier })
  }

  private async scheduleCommand(msg: Incoming, args: string) {
    const { store } = this.options
    if (!args || /^(list|ls)$/i.test(args)) {
      const here = store.schedules().filter((s) => s.channel === msg.channel)
      if (!here.length) return this.reply(msg, "Nothing is scheduled here. Add one with `@nucbot schedule add hafta içi 09:00 /standup`.")
      const lines = await Promise.all(here.map((s) => this.describeSchedule(s)))
      return this.reply(msg, [`Scheduled here (times in ${TIMEZONE}):`, ...lines].join("\n"))
    }

    const remove = args.match(/^(?:rm|remove|delete|del|sil)\s+#?(\d+)$/i)
    if (remove) {
      const id = Number(remove[1])
      const schedule = store.schedules().find((s) => s.id === id)
      if (!schedule || (schedule.channel !== msg.channel && schedule.createdBy !== msg.user))
        return this.reply(msg, `There is no schedule #${id} here.`)
      this.jobs.get(id)?.stop()
      this.jobs.delete(id)
      store.removeSchedule(id)
      return this.reply(msg, `Removed schedule #${id}.`)
    }

    const add = args.match(/^add\s+([\s\S]+)$/i)
    if (!add)
      return this.reply(
        msg,
        "Use `schedule add <when> <message>`, `schedule` to list, or `schedule rm <id>`. Example: `@nucbot schedule add hafta içi 09:00 /standup → @ayse`.",
      )

    const arrow = /\s*(?:→|->|-&gt;)\s*/
    const [body, ...afterArrow] = add[1]!.split(arrow)
    const rawTargets = (msg.raw ?? "").split(arrow).slice(1).join(" ")
    const targets = [...new Set([...rawTargets.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]!))]
    if (afterArrow.length && !targets.length) return this.reply(msg, "After `→`, mention the people to send it to, e.g. `→ @ayse @mehmet`.")

    const created = await this.createSchedule({ channel: msg.channel, team: msg.team, when: body!, targets, createdBy: msg.user })
    if ("error" in created) return this.reply(msg, created.error)
    return this.reply(msg, `Scheduled:\n${await this.describeSchedule(created)}`)
  }

  async createSchedule(input: {
    channel: string
    team?: string
    when?: string
    cron?: string
    text?: string
    targets: string[]
    createdBy: string
  }): Promise<Schedule | { error: string }> {
    const when = this.scheduleTime(input)
    if ("error" in when) return when
    const run = await this.scheduleRun(input.channel, when.rest, input.createdBy)
    if ("error" in run) return run
    const schedule = this.options.store.addSchedule({
      channel: input.channel,
      team: input.team,
      cron: when.cron,
      label: when.label,
      text: when.rest,
      ...run,
      targets: input.targets,
      createdBy: input.createdBy,
      createdAt: Date.now(),
    })
    this.register(schedule)
    return schedule
  }

  async editSchedule(id: number, input: { channel: string; cron: string; text: string; targets: string[] }): Promise<Schedule | { error: string } | undefined> {
    const { store } = this.options
    const current = store.schedules().find((s) => s.id === id)
    if (!current) return undefined
    const when = this.scheduleTime(input)
    if ("error" in when) return when
    const run = await this.scheduleRun(input.channel, when.rest, "admin")
    if ("error" in run) return run
    store.updateSchedule(id, { channel: input.channel, cron: when.cron, label: when.label, text: when.rest, agent: run.agent, repo: run.repo, targets: input.targets })
    const updated = store.schedules().find((s) => s.id === id)!
    this.register(updated)
    return updated
  }

  async previewSchedule(input: { channel?: string; cron?: string; text?: string }) {
    const cron = (input.cron ?? "").trim()
    const cronError = cron ? checkCron(cron) : "Pick when it runs"
    const text = (input.text ?? "").trim()
    const run = text ? await this.scheduleRun(input.channel ?? "", text, "admin") : undefined
    return {
      when: cronError ? undefined : describeCron(cron),
      next: cronError ? [] : upcomingRuns(cron, 3).map((d) => d.getTime()),
      cronError,
      agent: run && "agent" in run ? run.agent : undefined,
      repo: run && "agent" in run ? run.repo : undefined,
      textError: run && "error" in run ? run.error : undefined,
    }
  }

  async commandList(): Promise<{ name: string; description?: string; agent?: string }[]> {
    return (await this.commands()).map((c) => ({ name: c.name, description: c.description, agent: c.agent }))
  }

  private scheduleTime(input: { when?: string; cron?: string; text?: string }): { cron: string; label: string; rest: string } | { error: string } {
    if (input.cron !== undefined) {
      const cron = input.cron.trim().replace(/\s+/g, " ")
      const error = checkCron(cron)
      if (error) return { error }
      const rest = (input.text ?? "").trim()
      if (!rest) return { error: "Write the message to run" }
      return { cron, label: describeCron(cron), rest }
    }
    return parseWhen(input.text === undefined ? (input.when ?? "") : `${input.when ?? ""} ${input.text}`)
  }

  private async scheduleRun(channel: string, text: string, createdBy: string): Promise<{ agent: string; repo?: string } | { error: string }> {
    const { store } = this.options
    const parsed = await this.interpret(text)
    if ("error" in parsed) return parsed
    const agent = parsed.command?.agent ?? parsed.picked ?? store.channelAgent(channel) ?? this.options.agent
    if (agent === CODER) return { error: "The coder cannot be scheduled: it changes code and opens pull requests, which needs someone to ask for it." }
    const refused = createdBy === "admin" ? undefined : this.refusal(createdBy, agent)
    if (refused) return { error: refused }
    const { ref, note } = await this.resolveRepo({ channel, threadTs: "", user: createdBy, text: parsed.text })
    if (note) return { error: note }
    return { agent, repo: ref ? repoKey(ref) : undefined }
  }

  exportSchedules(): { schedules: ScheduleInput[] } {
    return { schedules: this.options.store.schedules().map(({ id, createdAt, lastRunAt, ...rest }) => rest) }
  }

  importSchedules(input: unknown): ImportResult {
    const { store } = this.options
    const items = importItems(input, "schedules")
    const agents = Object.values(SLACK_AGENTS).filter((a) => a !== CODER)
    const shape = (s: ScheduleInput) => JSON.stringify([s.channel, s.cron, s.text, [...s.targets].sort()])
    const seen = new Set(store.schedules().map(shape))
    const result: ImportResult = { added: 0, skipped: 0, errors: [] }
    for (const [index, item] of items.entries()) {
      const text = (item as { text?: unknown })?.text
      const label = typeof text === "string" && text ? `“${text.slice(0, 60)}”` : `#${index + 1}`
      try {
        const checked = checkSchedule(item, agents)
        if (seen.has(shape(checked))) {
          result.skipped++
          continue
        }
        seen.add(shape(checked))
        this.register(store.addSchedule({ ...checked, createdAt: Date.now() }))
        result.added++
      } catch (err) {
        result.errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return result
  }

  setSchedulePaused(id: number, paused: boolean): boolean {
    if (!this.options.store.schedules().some((s) => s.id === id)) return false
    this.options.store.updateSchedule(id, { paused })
    return true
  }

  deleteSchedule(id: number): boolean {
    if (!this.options.store.schedules().some((s) => s.id === id)) return false
    this.jobs.get(id)?.stop()
    this.jobs.delete(id)
    this.options.store.removeSchedule(id)
    return true
  }

  async runScheduleNow(id: number): Promise<boolean> {
    if (!this.options.store.schedules().some((s) => s.id === id)) return false
    await this.fire(id, true)
    return true
  }

  async scheduleViews(): Promise<ScheduleView[]> {
    const people = await this.people().catch(() => [] as SlackPerson[])
    const imageOf = new Map(people.filter((p) => p.image).map((p) => [p.id, p.image!]))
    const images = (ids: string[]) => Object.fromEntries(ids.filter((id) => imageOf.has(id)).map((id) => [id, imageOf.get(id)!]))
    return Promise.all(
      this.options.store.schedules().map(async (s) => ({
        ...s,
        when: describeCron(s.cron),
        nextRunAt: s.paused ? undefined : nextRun(s.cron)?.getTime(),
        channelName: await this.channelName(s.channel),
        targetNames: await Promise.all(s.targets.map((u) => this.userName(u))),
        createdByName: s.createdBy === "admin" ? "admin" : await this.userName(s.createdBy),
        images: images([...s.targets, s.createdBy]),
      })),
    )
  }

  watchChannels(fn: (channel: string, message: SlackMessage) => void) {
    this.channelWatcher = fn
  }

  async postMessage(channel: string, threadTs: string | undefined, text: string): Promise<string | undefined> {
    const posted = await this.client.chat.postMessage({ channel, text, unfurl_links: false, ...(threadTs ? { thread_ts: threadTs } : {}) })
    return posted.ts
  }

  async customEmoji(fresh = false): Promise<Record<string, string> | undefined> {
    const cached = this.emojiCache
    if (cached && Date.now() - cached.at < (fresh ? 15_000 : 5 * 60_000)) return cached.list
    const res = await this.client.emoji.list({}).catch(() => undefined)
    const list = res?.ok ? ((res.emoji ?? {}) as Record<string, string>) : undefined
    this.emojiCache = { at: Date.now(), list }
    return list
  }

  async runHookAgent(channel: string, threadTs: string | undefined, agent: string, text: string, title: string): Promise<string | undefined> {
    let ts = threadTs
    if (!ts) ts = (await this.client.chat.postMessage({ channel, text: `🪝 ${title}` })).ts
    if (!ts) throw new Error("Could not post to the channel")
    const key = `${channel}:${ts}`
    const msg: Incoming = { channel, threadTs: ts, user: "hook", text }
    this.submit(key, msg, async () => {
      const { ref } = await this.resolveRepo(msg)
      await this.launch(key, msg, agent, ref)
    })
    return ts
  }

  async fixPullRequest(request: { card: string; url: string; reason: string }) {
    const { linearKey, coderEngine } = this.options
    if (!linearKey || !coderEngine) return
    const card = await cardByIdentifier(linearKey, request.card)
    if (!card) throw new Error(`Could not read ${request.card} from Linear`)
    const home = await this.cardHome(card)
    if (!home) throw new Error("NUCBOT_CODER_CHANNEL is not set")
    const parsed = await this.interpret(`/fix ${request.url} (${request.reason})`)
    if ("error" in parsed) throw new Error(parsed.error)
    const key = `${home.channel}:${home.threadTs}`
    await this.postMessage(home.channel, home.threadTs, `:wrench: <${request.url}|The pull request>: ${request.reason}. The coder is on it.`)
    const msg: Incoming = { channel: home.channel, threadTs: home.threadTs, user: "github", text: parsed.text }
    this.submit(key, msg, () => this.runCard(key, msg, card, parsed.command))
  }

  async startCard(card: Card) {
    void this.startInHome(card).catch((err: unknown) => console.warn(`Could not start the coder on ${card.identifier}: ${err instanceof Error ? err.message : String(err)}`))
  }

  private async startInHome(card: Card) {
    const home = await this.cardHome(card)
    if (!home) throw new Error("NUCBOT_CODER_CHANNEL is not set")
    const key = `${home.channel}:${home.threadTs}`
    await this.postMessage(home.channel, home.threadTs, `:hammer_and_wrench: Coder starting ${cardLink(card)}. Talk to it here.`)
    const msg: Incoming = {
      channel: home.channel,
      threadTs: home.threadTs,
      user: "linear",
      text: `Work on ${card.identifier}. The card is assigned to NucBot and was moved to In Progress. Read the card, decide which repositories it needs changes in, make the change and open the pull requests.`,
    }
    this.submit(key, msg, () => this.runCard(key, msg, card))
  }

  private async cardRepos(key: string, channel: string, card: Card): Promise<{ named: RepoRef[]; all: RepoRef[] }> {
    const { store, repos } = this.options
    const parse = (values: string[]) => values.map((r) => parseRepo(r)).filter((r): r is RepoRef => Boolean(r))
    const fromCard = findRepoCandidates([card.title, card.description, ...card.links].join("\n"))
    const team = this.options.coderRepos?.length ? parse(this.options.coderRepos) : await repos.cachedRepos()
    const fallback = store.channelRepo(channel)
    const named: RepoRef[] = []
    const all: RepoRef[] = []
    for (const ref of [...fromCard, ...parse(store.thread(key)?.repos ?? []), ...team, ...parse(fallback ? [fallback] : [])]) {
      if (all.some((r) => repoKey(r) === repoKey(ref))) continue
      try {
        await repos.checkout(ref)
      } catch (err) {
        if (!(err instanceof RepoNotAccessible)) throw err
        if (!fromCard.includes(ref)) console.warn(`${card.identifier}: skipping ${repoKey(ref)}: ${err.message}`)
        continue
      }
      all.push(ref)
      if (fromCard.includes(ref)) named.push(ref)
    }
    return { named, all }
  }

  async channelHistory(channel: string, oldest: number, pages = 5): Promise<SlackMessage[]> {
    const out: SlackMessage[] = []
    let cursor: string | undefined
    for (let page = 0; page < pages; page++) {
      const res = await this.client.conversations.history({ channel, oldest: String(oldest / 1000), limit: 200, cursor })
      out.push(...((res.messages ?? []) as SlackMessage[]))
      cursor = res.response_metadata?.next_cursor || undefined
      if (!cursor) break
    }
    return out
  }

  async memberChannels(): Promise<{ id: string; name: string }[]> {
    const out: { id: string; name: string }[] = []
    let cursor: string | undefined
    do {
      const res = await this.client.users.conversations({ types: "public_channel,private_channel", exclude_archived: true, limit: 200, cursor }).catch(() => undefined)
      if (!res) break
      for (const c of res.channels ?? []) if (c.id) out.push({ id: c.id, name: `#${c.name ?? c.id}` })
      cursor = res.response_metadata?.next_cursor || undefined
    } while (cursor)
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  runningRuns(): RunningInfo[] {
    return [...this.running.values()].map((r) => ({ ...r.info }))
  }

  async stopRun(key: string): Promise<boolean> {
    const run = this.running.get(key)
    if (!run) return false
    await run.client.session.abort({ sessionID: run.sessionID }).catch(() => {})
    return true
  }

  threadUrl(channel: string, threadTs: string): string | undefined {
    if (!this.workspaceUrl) return undefined
    return `${this.workspaceUrl}archives/${channel}/p${threadTs.replace(".", "")}`
  }

  async channelName(channel: string): Promise<string> {
    const cached = this.channelNames.get(channel)
    if (cached) return cached
    const info = await this.client.conversations.info({ channel }).catch(() => undefined)
    const c = info?.channel as { name?: string; is_im?: boolean; user?: string } | undefined
    const name = c?.is_im && c.user ? `DM ${await this.userName(c.user)}` : c?.name ? `#${c.name}` : channel
    if (info) this.channelNames.set(channel, name)
    return name
  }

  async channels(): Promise<{ id: string; name: string }[]> {
    return Promise.all(this.options.store.knownChannels().map(async (id) => ({ id, name: await this.channelName(id) })))
  }

  async people(): Promise<SlackPerson[]> {
    if (this.peopleCache && Date.now() - this.peopleCache.at < 5 * 60_000) return this.peopleCache.list
    const list = this.fetchPeople()
    this.peopleCache = { at: Date.now(), list }
    list.then((l) => !l.length && (this.peopleCache = undefined)).catch(() => (this.peopleCache = undefined))
    return list
  }

  private async fetchPeople(): Promise<SlackPerson[]> {
    const members: NonNullable<Awaited<ReturnType<WebClient["users"]["list"]>>["members"]> = []
    let cursor: string | undefined
    do {
      const res = await this.client.users.list({ limit: 500, cursor }).catch(() => undefined)
      if (!res) break
      members.push(...(res.members ?? []))
      cursor = res.response_metadata?.next_cursor || undefined
    } while (cursor)
    return members
      .filter((u) => !u.deleted && !u.is_bot && u.id !== "USLACKBOT")
      .map((u) => ({
        id: u.id!,
        name: `@${u.profile?.display_name || u.real_name || u.name}`,
        realName: u.profile?.real_name || u.real_name || "",
        ...(u.profile?.email ? { email: u.profile.email } : {}),
        ...(u.profile?.image_72 ? { image: u.profile.image_72 } : {}),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  private async describeSchedule(s: Schedule): Promise<string> {
    const next = nextRun(s.cron)
    const to = s.targets.length ? ` → ${(await Promise.all(s.targets.map((u) => this.userName(u)))).join(", ")}` : ""
    const cron = s.label === s.cron ? "" : ` (\`${s.cron}\`)`
    const repo = s.repo ? ` · \`${s.repo}\`` : ""
    const by = s.createdBy === "admin" ? "admin" : await this.userName(s.createdBy)
    const paused = s.paused ? " · _paused_" : ""
    return `• *#${s.id}* ${s.label}${cron} · ${agentName(s.agent)}${repo} · \`${s.text.replace(/`/g, "'")}\`${to} · by ${by}${paused || (next ? ` · next ${formatTime(next)}` : "")}`
  }

  private async userName(user: string): Promise<string> {
    const cached = this.names.get(user)
    if (cached) return cached
    const info = await this.client.users.info({ user }).catch(() => undefined)
    const name = `@${info?.user?.profile?.display_name || info?.user?.real_name || info?.user?.name || user}`
    this.names.set(user, name)
    return name
  }

  private register(schedule: Schedule) {
    this.jobs.get(schedule.id)?.stop()
    this.jobs.set(
      schedule.id,
      new Cron(schedule.cron, { timezone: TIMEZONE, protect: true }, () => {
        this.fire(schedule.id).catch((err: unknown) =>
          console.warn(`Schedule #${schedule.id} failed: ${err instanceof Error ? err.message : String(err)}`),
        )
      }),
    )
  }

  private async fire(id: number, force = false) {
    const { store } = this.options
    const schedule = store.schedules().find((s) => s.id === id)
    if (!schedule || (schedule.paused && !force)) return
    store.markScheduleRun(id, Date.now())
    const destinations: { channel: string; user: string }[] = []
    if (!schedule.targets.length) destinations.push({ channel: schedule.channel, user: schedule.createdBy })
    for (const user of schedule.targets) {
      const opened = await this.client.conversations.open({ users: user }).catch(() => undefined)
      if (opened?.channel?.id) destinations.push({ channel: opened.channel.id, user })
    }
    for (const destination of destinations) {
      const posted = await this.client.chat.postMessage({
        channel: destination.channel,
        text: `⏰ Scheduled #${schedule.id} (${schedule.label}): \`${schedule.text.replace(/`/g, "'")}\``,
      })
      if (!posted.ts) continue
      const key = `${destination.channel}:${posted.ts}`
      const msg: Incoming = {
        channel: destination.channel,
        threadTs: posted.ts,
        user: destination.user,
        team: schedule.team,
        text: schedule.text,
        scheduleId: schedule.id,
      }
      this.submit(key, msg, async () => {
        const parsed = await this.interpret(schedule.text)
        if ("error" in parsed) return this.reply(msg, parsed.error)
        const ref = schedule.repo ? parseRepo(schedule.repo) : undefined
        await this.launch(key, { ...msg, text: parsed.text }, schedule.agent, ref, parsed.command)
      })
    }
  }

  private async commands(): Promise<Command[]> {
    const res = await this.options.engine.client.command.list().catch(() => undefined)
    const all = (res?.data ?? []) as Command[]
    return all.filter((c) => c.source === "command" && c.name !== "init" && (!c.agent || Object.values(SLACK_AGENTS).includes(c.agent)))
  }

  private async runInThread(
    key: string,
    msg: Incoming,
    engine: Engine,
    client: OpencodeClient,
    sessionID: string,
    agent: string,
    repo?: string,
    command?: { name: string; arguments: string },
  ) {
    const slack = this.client
    const where = `*${agentName(agent)}*` + (repo ? `  ·  \`${repo}\`` : "")
    const running = (note: { text: string; blocks: types.KnownBlock[] }) => ({ text: note.text, blocks: [...note.blocks, stopBlock(key)] })
    const status = await slack.chat.postMessage({
      channel: msg.channel,
      thread_ts: msg.threadTs,
      ...running(footnote(`:hourglass_flowing_sand:  ${where}  ·  Looking…`)),
    })
    const assistant = Boolean(this.options.store.assistantThread(key))
    const setStatus = (text: string) => {
      if (!assistant) return
      void slack.assistant.threads.setStatus({ channel_id: msg.channel, thread_ts: msg.threadTs, status: text }).catch(() => {})
    }
    setStatus("is thinking…")

    const done: string[] = []
    let current = ""
    let statusTimer: ReturnType<typeof setTimeout> | undefined
    let statusDirty = false
    const renderStatus = () => {
      const lines = [`:hourglass_flowing_sand:  ${where}  ·  ${current || "Thinking…"}`, ...done.slice(-4).map((l) => `✓ ${l}`)]
      return running(footnote(lines.join("\n")))
    }
    const scheduleStatus = () => {
      statusDirty = true
      if (statusTimer || !status.ts) return
      statusTimer = setTimeout(() => {
        statusTimer = undefined
        if (!statusDirty) return
        statusDirty = false
        slack.chat.update({ channel: msg.channel, ts: status.ts!, ...renderStatus() }).catch(() => {})
        if (!streamer) setStatus(current ? `is working: ${current.replace(/`/g, "")}`.slice(0, 100) : "is thinking…")
      }, 1500)
    }

    let streamer: ReturnType<WebClient["chatStream"]> | undefined
    let streamFailed = false
    let streamed = ""
    let streamChain: Promise<unknown> = Promise.resolve()
    const append = (delta: string) => {
      streamed += delta
      if (streamFailed || !/^[UW][A-Z0-9]{2,}$/.test(msg.user)) return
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

    const info: RunningInfo = {
      key,
      scheduleId: msg.scheduleId,
      channel: msg.channel,
      threadTs: msg.threadTs,
      user: msg.user,
      agent,
      repo,
      text: command ? `/${command.name} ${command.arguments}`.trim() : msg.text,
      startedAt: Date.now(),
      current: "",
      steps: 0,
    }
    const previous = command ? this.options.history?.lastCommand(command.name, msg.channel) : undefined
    info.runId = this.options.history?.start({
      scheduleId: msg.scheduleId,
      channel: msg.channel,
      threadTs: msg.threadTs,
      user: msg.user,
      agent,
      repo,
      command: command?.name,
      text: info.text,
    })
    this.running.set(key, { client, sessionID, info })
    const teamContext = !this.options.team
      ? undefined
      : /^[UW][A-Z0-9]+$/.test(msg.user)
        ? this.options.team.context(msg.user, await this.userName(msg.user))
        : this.options.team.mentions() || undefined
    const near = await this.nearContext(key)
    const custom = await this.customEmoji()
    const context = [teamContext, near, slackReplyContext(custom), command ? commandContext(command.name, previous) : undefined].filter(Boolean).join("\n\n") || undefined
    let result: TurnResult
    try {
      result = await runTurn(
        engine,
        client,
        { sessionID, text: msg.text, agent, context, ...(command ? { command } : {}) },
        {
          onText: append,
          onTool: (step) => {
            if (step.status === "pending" || step.status === "running") current = stepLabel(step)
            else if (step.status === "completed") {
              done.push(stepLabel(step))
              current = ""
            } else if (step.status === "error") current = `${stepLabel(step)} (failed)`
            info.current = current
            info.steps = done.length
            scheduleStatus()
          },
          onPermission: (request) => {
            current = `Waiting for approval: ${request.permission}`
            info.current = current
            scheduleStatus()
            setStatus("is waiting for approval")
            return this.askApproval(key, msg, agent, request)
          },
        },
      )
    } catch (err) {
      if (info.runId) this.options.history?.finish(info.runId, { status: "error", error: err instanceof Error ? err.message : String(err), inputTokens: 0, outputTokens: 0, cost: 0, seconds: Math.round((Date.now() - info.startedAt) / 1000), steps: done.length })
      if (status.ts) {
        const failed = footnote(`:x:  ${where}  ·  ${elapsed(Math.round((Date.now() - info.startedAt) / 1000))}`)
        const retry = summaryBlock({ retry: this.lastWork.has(key) ? key : undefined })
        await slack.chat.update({ channel: msg.channel, ts: status.ts, text: failed.text, blocks: [...failed.blocks, ...(retry ? [retry] : [])] }).catch(() => {})
      }
      throw err
    } finally {
      this.running.delete(key)
      clearTimeout(statusTimer)
      setStatus("")
      this.expireApprovals(key)
    }
    if (info.runId)
      this.options.history?.finish(info.runId, {
        status: result.error ? "error" : result.aborted ? "stopped" : "done",
        error: result.error,
        model: result.modelID,
        inputTokens: result.tokens.input,
        outputTokens: result.tokens.output,
        cost: result.cost,
        seconds: result.seconds,
        steps: done.length,
      })

    await streamChain
    const summary = summarize(result, done.length, agent, repo)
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

    const card = this.options.store.thread(key)?.card
    const ok = !result.error && !result.aborted
    const actions = summaryBlock({
      retry: !ok && this.lastWork.has(key) ? key : undefined,
      cardUrl: card ? this.cardUrls.get(card) : undefined,
      land: card && agent === CODER && ok && this.options.land?.enabled ? key : undefined,
    })
    if (status.ts) {
      await slack.chat.update({ channel: msg.channel, ts: status.ts, text: summary.text, blocks: [...summary.blocks, ...(actions ? [actions] : [])] }).catch(() => {})
    }
    if (command && CARD_COMMANDS.includes(command.name) && ok && result.text) await this.postCardActions(msg, result.text)
  }

  private async askApproval(key: string, msg: Incoming, agent: string, request: PermissionRequest): Promise<PermissionReply> {
    const owner = /^[UW][A-Z0-9]+$/.test(msg.user) ? msg.user : undefined
    const name = agentName(agent)
    const posted = await this.client.chat
      .postMessage({ channel: msg.channel, thread_ts: msg.threadTs, ...permissionPrompt(request.id, name, request.permission, request.patterns, owner) })
      .catch(() => undefined)
    const ts = posted?.ts
    if (!ts) return "reject"
    return new Promise<PermissionReply>((resolve) => {
      const decide = (reply: PermissionReply, by?: string) => {
        if (this.approvals.get(request.id)?.decide !== decide) return
        this.approvals.delete(request.id)
        clearTimeout(timer)
        void this.client.chat.update({ channel: msg.channel, ts, ...permissionAnswered(name, request.permission, request.patterns, reply, by) }).catch(() => {})
        resolve(reply)
      }
      const timer = setTimeout(() => decide("reject"), APPROVAL_MS)
      this.approvals.set(request.id, { key, agent, owner, decide })
    })
  }

  private expireApprovals(key: string) {
    for (const pending of [...this.approvals.values()]) if (pending.key === key) pending.decide("reject")
  }

  private async postCardActions(msg: Incoming, text: string) {
    const key = this.options.linearKey
    if (!key) return
    const ids = cardIdentifiers(text)
    if (!ids.length) return
    const found = await Promise.all(ids.map((id) => issueByIdentifier(key, id)))
    const cards: CardRow[] = []
    for (const issue of found) {
      if (!issue || cards.some((c) => c.identifier === issue.identifier)) continue
      cards.push({ identifier: issue.identifier, title: issue.title, url: issue.url, state: issue.state?.name, assignee: issue.assignee?.name })
    }
    if (!cards.length) return
    const canGive = Boolean(this.options.coderEngine && this.options.coderChannel)
    await this.client.chat.postMessage({ channel: msg.channel, thread_ts: msg.threadTs, ...cardBlocks(cards, canGive) }).catch(() => {})
  }

  private async cardAction(verb: CardVerb, id: string, user: string): Promise<{ done: string } | { note: string }> {
    const key = this.options.linearKey
    if (!key) return { note: "Linear is not set up on this server (`LINEAR_API_KEY`)." }
    if (verb === "nucbot") {
      const refused = this.refusal(user, CODER)
      if (refused) return { note: refused }
      if (!this.options.coderEngine || !this.options.coderChannel)
        return { note: "The coder cannot pick up cards on this server: it needs a GitHub login and `NUCBOT_CODER_CHANNEL`." }
      this.viewer ??= linearViewer(key).catch((err: unknown) => {
        this.viewer = undefined
        throw err
      })
      const viewer = await this.viewer
      await assignIssue(key, id, viewer.id)
      await startIssue(key, id)
      return { done: `:robot_face: <@${user}> gave ${id} to NucBot. The coder picks it up within a minute in <#${this.options.coderChannel}>.` }
    }
    const refused = this.refusal(user, SLACK_AGENTS.mentor!)
    if (refused) return { note: refused }
    if (verb === "assign") {
      const link = this.options.team?.links()[user]
      if (!link) return { note: "Your Slack user is not linked to a Linear user yet. An admin can link it on the Team page of the NucBot admin." }
      await assignIssue(key, id, link.id)
      return { done: `:raising_hand: <@${user}> took ${id}.` }
    }
    const state = await startIssue(key, id)
    return state ? { done: `:arrow_forward: <@${user}> moved ${id} to ${state}.` } : { note: `${id} is already in progress.` }
  }

  private async permalink(channel?: string, ts?: string): Promise<string | undefined> {
    if (!channel || !ts) return undefined
    const res = await this.client.chat.getPermalink({ channel, message_ts: ts }).catch(() => undefined)
    return res?.permalink
  }

  private async dmUser(user: string, text: string): Promise<{ channel: string; ts: string } | undefined> {
    const opened = await this.client.conversations.open({ users: user }).catch(() => undefined)
    const channel = opened?.channel?.id
    if (!channel) return undefined
    const ts = await this.postMessage(channel, undefined, text).catch(() => undefined)
    return ts ? { channel, ts } : undefined
  }

  private async startFrom(user: string, team: string | undefined, origin: Origin | undefined, text: string, intro: string) {
    let where: { channel: string; threadTs: string } | undefined
    if (origin?.channel && origin.threadTs) {
      const ts = await this.postMessage(origin.channel, origin.threadTs, intro).catch(() => undefined)
      if (ts) where = { channel: origin.channel, threadTs: origin.threadTs }
    }
    if (!where) {
      const dm = await this.dmUser(user, intro)
      if (dm) where = { channel: dm.channel, threadTs: dm.ts }
    }
    if (!where) return
    const key = `${where.channel}:${where.threadTs}`
    const msg: Incoming = { ...where, user, team, text, raw: text }
    this.submit(key, msg, () => this.handle(key, msg))
  }

  private async feedbackMessage(message: FeedbackMessage & { channel: string }, team?: string) {
    const parent = isReplyTo(message)
    if (parent) {
      const key = `${message.channel}:${parent}`
      const suggestion = this.options.store.suggestion(key)
      if (suggestion?.state !== "drafting" || message.user !== suggestion.author) return
      if (this.botUserId && (message.text ?? "").includes(`<@${this.botUserId}>`)) return
      const msg: Incoming = { channel: message.channel, threadTs: parent, user: message.user!, team, text: message.text ?? "" }
      this.submit(key, msg, () => this.draft(key, msg.text), false)
      return
    }
    if (feedbackKind(message, this.botUserId) !== "feature") return
    const request = featureRequest(message.text ?? "")
    if (!request) return
    const link = await this.permalink(message.channel, message.ts)
    const key = `${message.channel}:${message.ts}`
    const text = featureText({ what: request, why: "", link })
    const msg: Incoming = { channel: message.channel, threadTs: message.ts, user: message.user!, team, text, raw: text }
    this.submit(key, msg, () => this.handle(key, msg))
  }

  private feedbackRepo(): string {
    return this.options.feedbackRepo ?? "NucleoidAI/NucBot"
  }

  private async approveSuggestion(ts: string, approver: string) {
    const channel = this.options.feedbackChannel
    if (!channel) return
    const key = `${channel}:${ts}`
    if (this.options.store.suggestion(key) || this.approving.has(key)) return
    this.approving.add(key)
    try {
      const res = await this.client.conversations.history({ channel, latest: ts, oldest: ts, inclusive: true, limit: 1 }).catch(() => undefined)
      const message = res?.messages?.[0] as FeedbackMessage | undefined
      if (!message || message.ts !== ts || feedbackKind(message, this.botUserId) !== "suggestion" || this.options.store.suggestion(key)) return
      this.options.store.setSuggestion(key, { author: message.user!, approver, state: "drafting" })
      const msg: Incoming = { channel, threadTs: ts, user: message.user!, text: message.text ?? "" }
      this.submit(key, msg, () => this.draft(key, draftPrompt({ text: message.text ?? "", author: message.user!, repo: this.feedbackRepo() })), false)
    } finally {
      this.approving.delete(key)
    }
  }

  private async quietTurn(key: string, user: string, text: string): Promise<TurnResult> {
    const { store, repos, engine } = this.options
    const agent = SLACK_AGENTS.mentor!
    const directory = await repos.scratch()
    const client = engine.clientFor(directory)
    let thread = store.thread(key)
    if (!thread || thread.directory !== directory) {
      const created = await client.session.create({ title: "Slack: NucBot suggestion" })
      if (!created.data) throw new Error("Could not create a session")
      thread = { sessionID: created.data.id, directory, updatedAt: Date.now() }
    }
    store.setThread(key, { ...thread, agent, updatedAt: Date.now() })
    const teamContext = this.options.team ? this.options.team.context(user, await this.userName(user)) : undefined
    const context = [teamContext, slackReplyContext(await this.customEmoji())].filter(Boolean).join("\n\n")
    return runTurn(engine, client, { sessionID: thread.sessionID, text, agent, context })
  }

  private async draft(key: string, text: string) {
    const { store } = this.options
    const suggestion = store.suggestion(key)
    if (suggestion?.state !== "drafting") return
    const cut = key.indexOf(":")
    const channel = key.slice(0, cut)
    const threadTs = key.slice(cut + 1)
    const note = await this.postMessage(channel, threadTs, ":pencil2: Writing it up as a card…").catch(() => undefined)
    const show = async (message: string) => {
      if (note) await this.client.chat.update({ channel, ts: note, text: message }).catch(() => {})
      else await this.postMessage(channel, threadTs, message).catch(() => {})
    }
    const result = await this.quietTurn(key, suggestion.author, text).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err), text: "" }))
    if (result.error || !result.text) {
      await show(`✘ I could not write the card: ${result.error ?? "no answer"}. Answer here to try again.`)
      return
    }
    const reply = parseDraftReply(result.text)
    if (reply.message) await show(reply.message)
    else if (note) await this.client.chat.delete({ channel, ts: note }).catch(() => {})
    if (reply.status === "draft") {
      if (suggestion.draft?.ts)
        await this.client.chat
          .update({ channel, ts: suggestion.draft.ts, ...draftClosed(suggestion.draft.title, suggestion.draft.description, "Replaced by the draft below.") })
          .catch(() => {})
      const posted = await this.client.chat
        .postMessage({ channel, thread_ts: threadTs, ...draftBlocks(key, cardTitle(reply.title), reply.description, suggestion.author) })
        .catch(() => undefined)
      store.setSuggestion(key, { ...suggestion, draft: { title: cardTitle(reply.title), description: reply.description, ts: posted?.ts } })
    } else if (reply.status === "confirmed" && suggestion.draft) {
      await this.openSuggestionCard(key)
    }
  }

  private async openSuggestionCard(key: string) {
    const { store } = this.options
    const suggestion = store.suggestion(key)
    if (suggestion?.state !== "drafting" || !suggestion.draft) return
    const cut = key.indexOf(":")
    const channel = key.slice(0, cut)
    const threadTs = key.slice(cut + 1)
    const say = (text: string) => this.postMessage(channel, threadTs, text).catch(() => undefined)
    const linearKey = this.options.linearKey
    if (!linearKey || !this.options.coderEngine || !this.options.coderChannel) {
      await say("✘ I cannot open cards for the coder on this server: it needs `LINEAR_API_KEY`, a GitHub login and `NUCBOT_CODER_CHANNEL`.")
      return
    }
    try {
      this.viewer ??= linearViewer(linearKey).catch((err: unknown) => {
        this.viewer = undefined
        throw err
      })
      const res = await this.client.conversations.history({ channel, latest: threadTs, oldest: threadTs, inclusive: true, limit: 1 }).catch(() => undefined)
      const raw = (res?.messages?.[0] as FeedbackMessage | undefined)?.text ?? ""
      const ids = mentionedUsers(raw)
      const names = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await this.userName(id)] as const)))
      const original = slackToMarkdown(raw, names)
      const [viewer, author, approver, link] = await Promise.all([this.viewer, this.userName(suggestion.author), this.userName(suggestion.approver), this.permalink(channel, threadTs)])
      const card = await createCard(linearKey, {
        team: this.options.feedbackTeam,
        title: suggestion.draft.title,
        description: cardDescription({ description: suggestion.draft.description, text: original, author, approver, link, repo: this.feedbackRepo() }),
        label: this.options.feedbackLabel ?? "NucBot Feature",
        assignee: viewer.id,
      })
      store.setSuggestion(key, { ...suggestion, state: "carded", card: card.identifier, cardUrl: card.url })
      await startIssue(linearKey, card.identifier)
      if (suggestion.draft.ts)
        await this.client.chat
          .update({ channel, ts: suggestion.draft.ts, ...draftClosed(suggestion.draft.title, suggestion.draft.description, `Opened as <${card.url}|${card.identifier}>.`) })
          .catch(() => {})
      await say(
        `:hammer_and_wrench: Opened <${card.url}|${card.identifier}> for NucBot. Coder starts in <#${this.options.coderChannel}>; I'll report back when it is merged.`,
      )
    } catch (err) {
      await say(`✘ I could not open the card: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async githubEvent(event: { type: string; issueId?: string; vars: Record<string, string> }) {
    if (event.type !== "pr.merged" || !event.issueId) return
    const found = this.options.store.suggestionForCard(event.issueId)
    if (!found) return
    const [key, suggestion] = found
    if (suggestion.merged) return
    const pr = event.vars["pr.link"] ?? event.vars["pr.url"] ?? "the pull request"
    this.options.store.setSuggestion(key, { ...suggestion, merged: true, mergeSha: event.vars["pr.merge_sha"], mergedPr: pr })
    await this.announceLive(key, false)
  }

  private async announceLive(key: string, started: boolean) {
    const suggestion = this.options.store.suggestion(key)
    if (!suggestion?.merged || suggestion.live) return
    const live = suggestion.mergeSha && this.options.deployedHas ? await this.options.deployedHas(suggestion.mergeSha).catch(() => false) : started
    if (!live) return
    this.options.store.setSuggestion(key, { ...suggestion, live: true })
    const cut = key.indexOf(":")
    const channel = key.slice(0, cut)
    const threadTs = key.slice(cut + 1)
    const pr = suggestion.mergedPr ?? "the pull request"
    const msg: Incoming = { channel, threadTs, user: suggestion.author, text: "" }
    this.submit(
      key,
      msg,
      async () => {
        const result = await this.quietTurn(key, suggestion.author, livePrompt({ author: suggestion.author, pr, card: suggestion.card ?? "" })).catch(() => undefined)
        const text = result && !result.error && result.text ? parseDraftReply(result.text).message : ""
        await this.postMessage(channel, threadTs, text || liveFallback(suggestion.author, pr))
      },
      false,
    )
  }

  private async openLandForm(trigger: string, origin: Origin) {
    const land = this.options.land
    const targets = land?.enabled ? land.list().map((t) => repoKey(t.repo)) : []
    await this.client.views
      .open({ trigger_id: trigger, view: landView(origin, targets) })
      .catch((err: unknown) => console.warn(`Could not open the land form: ${err instanceof Error ? err.message : String(err)}`))
  }

  private async landFrom(user: string, team: string | undefined, origin: Origin, repo: string, branch: string) {
    const intro = `:rocket: <@${user}> asked to deploy \`${repo}:${branch}\` to land.`
    let where: { channel: string; threadTs: string } | undefined
    if (origin.channel) {
      const ts = await this.postMessage(origin.channel, undefined, intro).catch(() => undefined)
      if (ts) where = { channel: origin.channel, threadTs: ts }
    }
    if (!where) {
      const dm = await this.dmUser(user, intro)
      if (dm) where = { channel: dm.channel, threadTs: dm.ts }
    }
    if (!where) return
    const key = `${where.channel}:${where.threadTs}`
    const msg: Incoming = { ...where, user, team, text: `land ${repo} ${branch}` }
    this.submit(key, msg, () => this.landCommand(key, msg, `${repo} ${branch}`), false)
  }

  private async scheduleFromForm(user: string, team: string | undefined, channel: string, cron: string, text: string, targets: string[]) {
    await this.client.conversations.join({ channel }).catch(() => {})
    const created = await this.createSchedule({ channel, team, cron, text, targets, createdBy: user }).catch((err: unknown) => ({
      error: err instanceof Error ? err.message : String(err),
    }))
    if ("error" in created) {
      await this.dmUser(user, `✘ I could not schedule that: ${created.error}`)
      return
    }
    const line = await this.describeSchedule(created)
    const posted = await this.postMessage(channel, undefined, `:alarm_clock: <@${user}> scheduled:\n${line}`).catch(() => undefined)
    if (!posted) await this.dmUser(user, `Scheduled in <#${channel}>, but I cannot post there, so it will not run until someone invites me with \`/invite @nucbot\`.\n${line}`)
  }

  private interactions() {
    const app = this.app
    const outsider = (user: { team_id?: string }, team?: { id: string } | null) => Boolean(user.team_id && team?.id && user.team_id !== team.id)
    const tell = (respond: RespondFn, text: string) => respond({ response_type: "ephemeral", replace_original: false, text }).then(() => {}, () => {})
    const open = (trigger: string, view: types.ModalView) =>
      this.client.views.open({ trigger_id: trigger, view }).then(
        () => {},
        (err: unknown) => console.warn(`Could not open a NucBot form: ${err instanceof Error ? err.message : String(err)}`),
      )
    const origin = (s: MessageShortcut): Origin => ({ channel: s.channel.id, ts: s.message.ts, threadTs: s.message.thread_ts ?? s.message.ts, quote: s.message.text })

    app.action<BlockAction<ButtonAction>>(ACTION.stop, async ({ ack, action, body, respond }) => {
      await ack()
      if (outsider(body.user, body.team)) return
      if (!(await this.stopRun(action.value ?? ""))) await tell(respond, "Nothing is running in this thread anymore.")
    })

    app.action<BlockAction<ButtonAction>>(ACTION.retry, async ({ ack, action, body, respond }) => {
      await ack()
      if (outsider(body.user, body.team)) return
      const key = action.value ?? ""
      const last = this.lastWork.get(key)
      if (!last) return tell(respond, "I no longer have that request, so write it again.")
      if (this.queues.has(key)) return tell(respond, "Something is already running in this thread.")
      const agent = this.options.store.thread(key)?.agent
      const refused = agent ? this.refusal(body.user.id, agent) : undefined
      if (refused) return tell(respond, refused)
      await this.reply(last.msg, `:repeat: <@${body.user.id}> asked me to try again.`)
      this.submit(key, last.msg, last.work)
    })

    app.action<BlockAction<ButtonAction>>(ACTION.land, async ({ ack, action, body }) => {
      await ack()
      if (outsider(body.user, body.team)) return
      const key = action.value ?? ""
      const cut = key.indexOf(":")
      if (cut <= 0) return
      const msg: Incoming = { channel: key.slice(0, cut), threadTs: key.slice(cut + 1), user: body.user.id, team: body.team?.id, text: "land" }
      this.submit(key, msg, () => this.landCommand(key, msg), false)
    })

    app.action(ACTION.link, async ({ ack }) => {
      await ack()
    })

    app.action<BlockAction<ButtonAction>>(ACTION.suggestion, async ({ ack, action, body, respond }) => {
      await ack()
      const key = action.value ?? ""
      const suggestion = this.options.store.suggestion(key)
      if (suggestion?.state !== "drafting" || !suggestion.draft) return tell(respond, "This draft is no longer open.")
      if (body.user.id !== suggestion.author) return tell(respond, `Only <@${suggestion.author}>, who made the suggestion, can open the card.`)
      const cut = key.indexOf(":")
      const msg: Incoming = { channel: key.slice(0, cut), threadTs: key.slice(cut + 1), user: body.user.id, team: body.team?.id, text: "" }
      this.submit(key, msg, () => this.openSuggestionCard(key), false)
    })

    app.action<BlockAction<OverflowAction>>(ACTION.card, async ({ ack, action, body, respond }) => {
      await ack()
      if (outsider(body.user, body.team)) return
      const choice = parseCardChoice(action.selected_option.value)
      if (!choice) return
      const result = await this.cardAction(choice.verb, choice.id, body.user.id).catch((err: unknown) => ({
        note: `✘ ${err instanceof Error ? err.message : String(err)}`,
      }))
      if ("note" in result) return tell(respond, result.note)
      const channel = body.channel?.id
      const ts = body.message?.thread_ts ?? body.message?.ts
      const posted = channel && ts ? await this.postMessage(channel, ts, result.done).catch(() => undefined) : undefined
      if (!posted) await tell(respond, result.done)
    })

    app.action<BlockAction<ButtonAction>>(ACTION.permission, async ({ ack, action, body, respond }) => {
      await ack()
      if (outsider(body.user, body.team)) return
      const choice = parsePermissionChoice(action.value ?? "")
      const pending = choice ? this.approvals.get(choice.id) : undefined
      if (!choice || !pending) return tell(respond, "This request is no longer waiting for an answer.")
      if (pending.owner && pending.owner !== body.user.id) return tell(respond, `Only <@${pending.owner}>, who started this, can answer it.`)
      const refused = this.refusal(body.user.id, pending.agent)
      if (refused) return tell(respond, refused)
      pending.decide(choice.reply, body.user.id)
    })

    app.shortcut<MessageShortcut>(SHORTCUT.bugMessage, async ({ ack, shortcut }) => {
      await ack()
      if (!outsider(shortcut.user, shortcut.team)) await open(shortcut.trigger_id, bugView(origin(shortcut)))
    })

    app.shortcut<MessageShortcut>(SHORTCUT.featureMessage, async ({ ack, shortcut }) => {
      await ack()
      if (!outsider(shortcut.user, shortcut.team)) await open(shortcut.trigger_id, featureView(origin(shortcut)))
    })

    app.shortcut<MessageShortcut>(SHORTCUT.ask, async ({ ack, shortcut }) => {
      await ack()
      if (!outsider(shortcut.user, shortcut.team)) await open(shortcut.trigger_id, askView(origin(shortcut)))
    })

    app.shortcut<GlobalShortcut>(SHORTCUT.bug, async ({ ack, shortcut }) => {
      await ack()
      if (!outsider(shortcut.user, shortcut.team)) await open(shortcut.trigger_id, bugView({}))
    })

    app.shortcut<GlobalShortcut>(SHORTCUT.schedule, async ({ ack, shortcut }) => {
      await ack()
      if (!outsider(shortcut.user, shortcut.team)) await open(shortcut.trigger_id, scheduleView())
    })

    app.shortcut<GlobalShortcut>(SHORTCUT.land, async ({ ack, shortcut }) => {
      await ack()
      if (!outsider(shortcut.user, shortcut.team)) await this.openLandForm(shortcut.trigger_id, {})
    })

    app.view(VIEW.land, async ({ ack, view, body }) => {
      const input = readLand(view.state.values)
      if (!validBranch(input.branch)) return ack({ response_action: "errors", errors: { branch: "That is not a branch name" } })
      await ack()
      void this.landFrom(body.user.id, body.team?.id, decodeOrigin(view.private_metadata), input.repo, input.branch)
    })

    app.shortcut<MessageShortcut>(SHORTCUT.summarize, async ({ ack, shortcut }) => {
      await ack()
      if (outsider(shortcut.user, shortcut.team)) return
      const user = shortcut.user.id
      if (shortcut.channel.id.startsWith("D")) {
        await this.dmUser(user, "I cannot read direct messages, so I cannot summarize that conversation.")
        return
      }
      const link = await this.permalink(shortcut.channel.id, shortcut.message.thread_ts ?? shortcut.message.ts)
      if (!link) {
        await this.dmUser(user, "I could not get a link to that message. Invite me to the channel with `/invite @nucbot` and try again.")
        return
      }
      await this.startFrom(user, shortcut.team?.id, undefined, summarizeText(link), `:memo: Summarizing <${link}|this thread> for you.`)
    })

    app.view(VIEW.bug, async ({ ack, view, body }) => {
      await ack()
      const from = decodeOrigin(view.private_metadata)
      const link = await this.permalink(from.channel, from.ts)
      const text = bugText({ ...readBug(view.state.values), link })
      await this.startFrom(body.user.id, body.team?.id, from, text, `:beetle: <@${body.user.id}> is reporting a bug${link ? ` from <${link}|this message>` : ""}.`)
    })

    app.view(VIEW.feature, async ({ ack, view, body }) => {
      await ack()
      const from = decodeOrigin(view.private_metadata)
      const link = await this.permalink(from.channel, from.ts)
      const text = featureText({ ...readFeature(view.state.values), link })
      await this.startFrom(body.user.id, body.team?.id, from, text, `:bulb: <@${body.user.id}> is requesting a feature${link ? ` from <${link}|this message>` : ""}.`)
    })

    app.view(VIEW.ask, async ({ ack, view, body }) => {
      await ack()
      const from = decodeOrigin(view.private_metadata)
      const link = await this.permalink(from.channel, from.ts)
      const question = (view.state.values.question?.value?.value ?? "").trim()
      const intro = `:speech_balloon: You asked${link ? ` about <${link}|this message>` : ""}:\n> ${question.replace(/\n/g, "\n> ")}`
      await this.startFrom(body.user.id, body.team?.id, undefined, askText(question, link, from.quote), intro)
    })

    app.view(VIEW.schedule, async ({ ack, view, body }) => {
      const input = readSchedule(view.state.values)
      const cron = scheduleCron(input.days, input.time)
      if (!cron) return ack({ response_action: "errors", errors: { days: "Pick at least one day" } })
      const cronError = checkCron(cron)
      if (cronError) return ack({ response_action: "errors", errors: { time: cronError } })
      await ack()
      void this.scheduleFromForm(body.user.id, body.team?.id, input.channel, cron, input.text, input.targets)
    })
  }
}
