import { execFile } from "node:child_process"
import os from "node:os"
import path from "node:path"
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import { ask, readInput, watchInterrupt, type Completer } from "./input.ts"
import { linearAction } from "../core/linear.ts"
import { defaultModel, type Engine, type EngineEvent } from "../engine.ts"
import { explainError, printBody, relPath, renderDiff, Turn } from "./render.ts"
import { MarkdownLines } from "./markdown.ts"
import { brand, c, columns, hold, println, release, relTime, setSpinner, stopSpinner, truncate } from "./term.ts"
import { printBanner } from "./banner.ts"

type ModelRef = { providerID: string; modelID: string }

export type AppOptions = {
  model?: string
  agent: string
  autoApprove: boolean
  thinking: boolean
  version: string
}

const COMMANDS: [string, string][] = [
  ["/help", "Show commands and shortcuts"],
  ["/new", "Start a new conversation (alias /clear)"],
  ["/sessions", "List recent conversations in this directory"],
  ["/resume", "Resume a conversation: /resume <number|id>"],
  ["/model", "Show or change the model: /model <provider/model>"],
  ["/models", "List available models: /models [filter]"],
  ["/diff", "Show files changed in this conversation"],
  ["/compact", "Summarize the conversation to free up context"],
  ["/init", "Analyze the project and write AGENTS.md"],
  ["/auto", "Toggle auto-approve for edits and commands"],
  ["/thinking", "Show or hide the model's reasoning"],
  ["/exit", "Quit (alias /quit, ctrl+d)"],
]

const STATE_DIR = path.join(process.env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state"), "nucbot")
const HISTORY_FILE = path.join(STATE_DIR, "history")

function parseModel(value: string): ModelRef | undefined {
  const i = value.indexOf("/")
  if (i <= 0 || i === value.length - 1) return undefined
  return { providerID: value.slice(0, i), modelID: value.slice(i + 1) }
}

function describeInput(input: Record<string, any> | undefined): string[] {
  if (!input) return [c.dim("(details not available)")]
  const width = columns() - 6
  const lines: string[] = []
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null || value === "") continue
    const text = typeof value === "string" ? value : JSON.stringify(value)
    const [first = "", ...rest] = text.split("\n")
    lines.push(`${c.dim(`${key}:`)} ${truncate(first, width - key.length - 2)}`)
    for (const line of rest.slice(0, 6)) lines.push(`  ${truncate(line, width - 2)}`)
    if (rest.length > 6) lines.push(c.dim(`  … ${rest.length - 6} more lines`))
  }
  return lines.length ? lines : [c.dim("(no arguments)")]
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
}

export class App {
  sessionID = ""
  private explicitModel?: ModelRef
  private sessionModel?: ModelRef
  private history: string[] = []
  private files: string[] = []
  private lastSessions: { id: string }[] = []
  private permissionQueue: Promise<void> = Promise.resolve()
  private toolInputs = new Map<string, Record<string, any>>()
  private activeTurn?: Turn
  private stopKeys?: () => void
  private interruptedAt = 0
  private shownDiffs = new Set<string>()

  constructor(
    readonly engine: Engine,
    readonly cwd: string,
    readonly options: AppOptions,
  ) {
    if (options.model) {
      this.explicitModel = parseModel(options.model)
      if (!this.explicitModel) throw new Error(`Invalid model "${options.model}". Use provider/model, e.g. openrouter/anthropic/claude-sonnet-5.5`)
    }
    engine.on((event) => this.onEvent(event))
  }

  get client() {
    return this.engine.client
  }

  get model(): ModelRef | undefined {
    return this.explicitModel ?? this.sessionModel
  }

  get modelLabel(): string {
    const m = this.model
    return m ? `${m.providerID}/${m.modelID}` : defaultModel()
  }

  async newSession() {
    const res = await this.client.session.create({
      agent: this.options.agent,
      ...(this.explicitModel ? { model: { id: this.explicitModel.modelID, providerID: this.explicitModel.providerID } } : {}),
    })
    if (!res.data) throw new Error(`Could not create a session: ${JSON.stringify(res.error)}`)
    this.adoptSession(res.data)
  }

  async continueLast(): Promise<boolean> {
    const res = await this.client.session.list({ roots: true, limit: 1 })
    const last = res.data?.[0]
    if (!last) return false
    this.adoptSession(last)
    return true
  }

  async resume(id: string): Promise<boolean> {
    const res = await this.client.session.get({ sessionID: id })
    if (!res.data) return false
    this.adoptSession(res.data)
    return true
  }

  private adoptSession(session: { id: string; model?: { id: string; providerID: string } }) {
    this.sessionID = session.id
    if (session.model) this.sessionModel = { providerID: session.model.providerID, modelID: session.model.id }
  }

  private onEvent(event: EngineEvent) {
    this.activeTurn?.handle(event)
    const p = event.properties
    if (event.type === "message.part.updated" && p.part?.type === "tool" && p.part.state?.input) {
      this.toolInputs.set(p.part.callID, p.part.state.input)
      if (this.toolInputs.size > 200) this.toolInputs.delete(this.toolInputs.keys().next().value!)
    }
    if (p.sessionID !== this.sessionID) return
    if (event.type === "permission.asked") this.enqueue(() => this.handlePermission(p as any))
    else if (event.type === "question.asked") this.enqueue(() => this.handleQuestion(p as any))
    else if (event.type === "session.updated" && p.info?.model)
      this.sessionModel = { providerID: p.info.model.providerID, modelID: p.info.model.id }
  }

  private enqueue(fn: () => Promise<void>) {
    this.permissionQueue = this.permissionQueue.then(fn, fn)
  }

  private pauseKeys() {
    this.stopKeys?.()
    this.stopKeys = undefined
  }

  private resumeKeys() {
    if (this.activeTurn && !this.stopKeys) this.stopKeys = watchInterrupt(() => this.interrupt())
  }

  private async handlePermission(req: {
    id: string
    permission: string
    patterns: string[]
    always: string[]
    metadata: Record<string, any>
    tool?: { callID: string }
  }) {
    const { title, body } = this.describePermission({ ...req, input: req.tool ? this.toolInputs.get(req.tool.callID) : undefined })
    if (this.options.autoApprove) {
      await this.client.permission.reply({ requestID: req.id, reply: "once" })
      return
    }
    if (!process.stdin.isTTY) {
      println(`${c.yellow("!")} ${title} ${c.dim("rejected: not running interactively (use --yes to allow)")}`)
      await this.client.permission.reply({
        requestID: req.id,
        reply: "reject",
        message: "The user is not available to approve this. Do not retry; explain what you would have done.",
      })
      return
    }
    stopSpinner()
    this.pauseKeys()
    const bar = brand("│")
    println(`${brand("╭─")} ${c.bold(title)}`)
    for (const line of body) println(`${bar} ${line}`)
    const always = req.always.length ? c.dim(` (${truncate(req.always.join(", "), 40)})`) : ""
    println(`${bar} ${c.bold("y")} yes   ${c.bold("a")} always${always}   ${c.bold("n")} no, or type what to do instead`)
    hold()
    const answer = (await ask(`${brand("╰─›")} `))?.trim() ?? null
    let reply: "once" | "always" | "reject"
    let message: string | undefined
    if (answer === null || /^(n|no)$/i.test(answer)) reply = "reject"
    else if (answer === "" || /^(y|yes)$/i.test(answer)) reply = "once"
    else if (/^(a|always)$/i.test(answer)) reply = "always"
    else {
      reply = "reject"
      message = answer
    }
    if (reply !== "reject" && req.tool?.callID && req.permission === "edit") this.shownDiffs.add(req.tool.callID)
    await this.client.permission.reply({ requestID: req.id, reply, ...(message ? { message } : {}) })
    const verdict = reply === "reject" ? c.dim(`  ${c.red("✘")} rejected${message ? `: ${message}` : ""}`) : c.dim(`  ${c.green("✔")} allowed${reply === "always" ? " (for this session)" : ""}`)
    process.stdout.write(verdict + "\n")
    release()
    if (this.activeTurn) setSpinner("Working…")
    this.resumeKeys()
  }

  private describePermission(req: { permission: string; patterns: string[]; metadata: Record<string, any>; input?: Record<string, any> }): {
    title: string
    body: string[]
  } {
    const meta = req.metadata ?? {}
    if (req.permission.startsWith("linear_")) {
      const action = linearAction(req.permission)
      return { title: `Linear: ${action}`, body: describeInput(req.input) }
    }
    switch (req.permission) {
      case "edit": {
        const file = relPath(this.cwd, meta.filepath ?? req.patterns[0])
        const body = typeof meta.diff === "string" ? renderDiff(meta.diff, 40).lines : []
        return { title: `Edit: ${file}`, body }
      }
      case "bash":
        return { title: "Run command", body: [brand(String(meta.command ?? req.patterns.join(" ")))] }
      case "webfetch":
        return { title: "Fetch URL", body: [String(meta.url ?? req.patterns.join(", "))] }
      case "external_directory":
        return { title: "Access outside the project", body: req.patterns.map((p) => relPath(this.cwd, p)) }
      default:
        return { title: `Allow: ${req.permission}`, body: req.patterns.map((p) => truncate(p, columns() - 6)) }
    }
  }

  private async handleQuestion(req: { id: string; questions: { question: string; header: string; options: { label: string; description: string }[]; multiple?: boolean; custom?: boolean }[] }) {
    if (!process.stdin.isTTY) {
      await this.client.question.reject({ requestID: req.id })
      return
    }
    stopSpinner()
    this.pauseKeys()
    const answers: string[][] = []
    for (const q of req.questions) {
      println(`${brand("╭─")} ${c.bold(q.header || "Question")}`)
      println(`${brand("│")} ${q.question}`)
      q.options.forEach((o, i) => println(`${brand("│")} ${c.bold(String(i + 1))}. ${o.label}${o.description ? c.dim(` — ${o.description}`) : ""}`))
      const hintText = q.multiple ? "comma-separated numbers" : "a number"
      hold()
      const answer = await ask(`${brand("╰─›")} ${c.dim(`(${hintText}${q.custom !== false ? " or your own answer" : ""}) `)}`)
      release()
      if (answer === null) {
        await this.client.question.reject({ requestID: req.id })
        this.resumeKeys()
        return
      }
      const picks = answer
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= q.options.length)
      answers.push(picks.length ? picks.map((n) => q.options[n - 1]!.label) : [answer.trim()])
    }
    await this.client.question.reply({ requestID: req.id, answers })
    if (this.activeTurn) setSpinner("Working…")
    this.resumeKeys()
  }

  private interrupt() {
    if (!this.activeTurn) return
    const now = Date.now()
    if (now - this.interruptedAt < 300) return
    this.interruptedAt = now
    setSpinner(c.yellow("Stopping…"))
    this.client.session.abort({ sessionID: this.sessionID }).catch(() => {})
    const turn = this.activeTurn
    setTimeout(() => turn.finish(), 4000)
  }

  private async runTurn(start: () => Promise<{ error?: unknown } | void>, opts: { quiet?: boolean; blocking?: boolean } = {}): Promise<Turn> {
    const turn = new Turn(this.sessionID, this.cwd, { thinking: this.options.thinking, quiet: opts.quiet, shownDiffs: this.shownDiffs })
    this.activeTurn = turn
    setSpinner("Working…")
    this.stopKeys = watchInterrupt(() => this.interrupt())
    try {
      const res = await start()
      if (res && res.error) {
        const err = res.error as any
        turn.error = explainError(err?.data?.message ?? err?.message ?? JSON.stringify(err))
        println(`${c.red("✘")} ${c.red(String(turn.error))}`)
        turn.finish()
      } else if (opts.blocking) {
        setTimeout(() => turn.finish(), 250)
      }
    } catch (err) {
      turn.error = (err as Error).message
      println(`${c.red("✘")} ${c.red(turn.error)}`)
      turn.finish()
    }
    await turn.done
    await this.permissionQueue
    this.pauseKeys()
    stopSpinner()
    this.activeTurn = undefined
    if (turn.aborted) println(c.yellow("  ⎿ Stopped"))
    return turn
  }

  private async buildParts(text: string) {
    const parts: any[] = [{ type: "text", text }]
    const seen = new Set<string>()
    for (const match of text.matchAll(/(?:^|\s)@([^\s]+)/g)) {
      const ref = match[1]!.replace(/[),.;:!?]+$/, "")
      const abs = path.resolve(this.cwd, ref.replace(/^~(?=\/)/, os.homedir()))
      if (seen.has(abs)) continue
      if (!(await stat(abs).then((s) => s.isFile(), () => false))) continue
      seen.add(abs)
      const ext = path.extname(abs).toLowerCase()
      parts.push({ type: "file", mime: MIME[ext] ?? "text/plain", filename: path.basename(abs), url: `file://${abs}` })
    }
    return parts
  }

  async send(text: string): Promise<Turn> {
    const parts = await this.buildParts(text)
    const attached = parts.length - 1
    if (attached) println(c.dim(`  ⎿ ${attached} file(s) attached`))
    const model = this.explicitModel
    return this.runTurn(() =>
      this.client.session.promptAsync({
        sessionID: this.sessionID,
        agent: this.options.agent,
        ...(model ? { model } : {}),
        parts,
      }),
    )
  }

  async loadHistory() {
    try {
      this.history = (await readFile(HISTORY_FILE, "utf8")).split("\n").filter(Boolean).reverse()
    } catch {}
  }

  private async saveHistory() {
    try {
      await mkdir(STATE_DIR, { recursive: true })
      await writeFile(HISTORY_FILE, this.history.filter((h) => !h.includes("\n")).slice(0, 500).reverse().join("\n") + "\n")
    } catch {}
  }

  async loadFiles() {
    try {
      const { stdout } = await promisify(execFile)("git", ["ls-files", "-co", "--exclude-standard"], {
        cwd: this.cwd,
        maxBuffer: 64 * 1024 * 1024,
      })
      this.files = stdout.split("\n").filter(Boolean).slice(0, 50_000)
      return
    } catch {}
    try {
      const entries = await readdir(this.cwd, { recursive: true, withFileTypes: true })
      const files: string[] = []
      for (const entry of entries) {
        if (!entry.isFile()) continue
        const f = path.relative(this.cwd, path.join(entry.parentPath, entry.name))
        if (/(^|\/)(node_modules|\.git|dist|build)\//.test(f)) continue
        files.push(f)
        if (files.length >= 20_000) break
      }
      this.files = files
    } catch {}
  }

  private completer: Completer = (before) => {
    if (/^\/\S*$/.test(before)) {
      const q = before.toLowerCase()
      const items = COMMANDS.filter(([cmd]) => cmd.startsWith(q)).map(([value, hint]) => ({ value, hint, submit: true }))
      return items.length && !(items.length === 1 && items[0]!.value === before) ? { token: before, items } : null
    }
    const at = before.match(/(?:^|\s)@([^\s]*)$/)
    if (at) {
      const q = at[1]!.toLowerCase()
      const starts = this.files.filter((f) => f.toLowerCase().startsWith(q))
      const contains = starts.length < 30 ? this.files.filter((f) => !f.toLowerCase().startsWith(q) && f.toLowerCase().includes(q)) : []
      const items = [...starts, ...contains].slice(0, 30).map((f) => ({ value: "@" + f }))
      return items.length ? { token: "@" + at[1], items } : null
    }
    return null
  }

  async repl() {
    await this.loadHistory()
    this.loadFiles()
    let lastInterrupt = 0
    while (true) {
      println()
      const exiting = Date.now() - lastInterrupt < 2000
      const res = await readInput({
        history: this.history,
        completer: this.completer,
        placeholder: "Ask anything or give a task…",
        notice: exiting ? "Press ctrl+c again to exit" : undefined,
        footer: {
          left: c.dim("/ commands · @ files · ! shell · \\⏎ newline"),
          right: (this.options.autoApprove ? c.yellow("auto-approve") + c.dim(" · ") : "") + c.dim(this.modelLabel),
        },
      })
      if (res.kind === "eof") break
      if (res.kind === "interrupt") {
        if (exiting) break
        lastInterrupt = Date.now()
        continue
      }
      lastInterrupt = 0
      const text = res.text.trim()
      if (!text) continue
      await this.saveHistory()
      if (text.startsWith("/")) {
        const quit = await this.command(text)
        if (quit) break
        continue
      }
      if (text.startsWith("!") && text.length > 1) {
        await this.shell(text.slice(1).trim())
        continue
      }
      println()
      const turn = await this.send(text)
      println()
      println(c.dim(`  ${turn.summary()}`))
    }
    println(c.dim("Bye!"))
  }

  private async shell(command: string) {
    println()
    await this.runTurn(() =>
      this.client.session.shell({
        sessionID: this.sessionID,
        agent: this.options.agent,
        command,
        ...(this.model ? { model: this.model } : {}),
      }),
      { blocking: true },
    )
  }

  private async command(input: string): Promise<boolean> {
    const [name = "", ...rest] = input.slice(1).split(/\s+/)
    const arg = rest.join(" ").trim()
    switch (name.toLowerCase()) {
      case "exit":
      case "quit":
      case "q":
        return true
      case "help":
      case "?":
        this.printHelp()
        return false
      case "new":
      case "clear":
        await this.newSession()
        if (process.stdout.isTTY) process.stdout.write("\x1b[2J\x1b[3J\x1b[H")
        printBanner(this)
        return false
      case "sessions":
        await this.listSessions()
        return false
      case "resume":
        await this.resumeCommand(arg)
        return false
      case "model":
        await this.modelCommand(arg)
        return false
      case "models":
        await this.listModels(arg)
        return false
      case "diff":
        await this.showDiff()
        return false
      case "compact":
        await this.compact()
        return false
      case "auto":
        this.options.autoApprove = !this.options.autoApprove
        println(this.options.autoApprove ? c.yellow("  Auto-approve on: edits and commands run without asking") : c.dim("  Auto-approve off"))
        return false
      case "thinking":
        this.options.thinking = !this.options.thinking
        println(c.dim(`  Reasoning display ${this.options.thinking ? "on" : "off"}`))
        return false
      case "init":
        return this.runServerCommand("init", arg)
      default:
        return this.runServerCommand(name, arg, true)
    }
  }

  private async runServerCommand(name: string, args: string, checkExists = false): Promise<boolean> {
    if (checkExists) {
      const list = await this.client.command.list().catch(() => undefined)
      const found = (list?.data as { name: string }[] | undefined)?.some((cmd) => cmd.name === name)
      if (!found) {
        println(c.red(`  Unknown command /${name}. Type /help for the list.`))
        return false
      }
    }
    println()
    const turn = await this.runTurn(() =>
      this.client.session.command({
        sessionID: this.sessionID,
        agent: this.options.agent,
        command: name,
        arguments: args,
        ...(this.model ? { model: `${this.model.providerID}/${this.model.modelID}` } : {}),
      }) as Promise<{ error?: unknown }>,
      { blocking: true },
    )
    println()
    println(c.dim(`  ${turn.summary()}`))
    return false
  }

  printHelp() {
    println()
    println(c.bold("Commands"))
    for (const [cmd, desc] of COMMANDS) println(`  ${brand(cmd.padEnd(14))} ${desc}`)
    println()
    println(c.bold("Shortcuts"))
    const rows: [string, string][] = [
      ["@path", "attach a file to the message (Tab completes)"],
      ["!command", "run a shell command and share its output with the agent"],
      ["\\ + enter", "newline (option+enter or ctrl+j also work; pasting keeps lines)"],
      ["tab / enter", "accept the selected suggestion"],
      ["esc / ctrl+c", "stop the running agent"],
      ["2 × ctrl+c", "quit"],
      ["↑ / ↓", "move through history or suggestions"],
      ["ctrl+l", "clear the screen"],
    ]
    for (const [k, d] of rows) println(`  ${brand(k.padEnd(14))} ${d}`)
  }

  private async listSessions() {
    const res = await this.client.session.list({ roots: true, limit: 15 })
    const sessions = res.data ?? []
    this.lastSessions = sessions
    if (!sessions.length) {
      println(c.dim("  No conversations in this directory yet."))
      return
    }
    println()
    sessions.forEach((s, i) => {
      const current = s.id === this.sessionID ? brand(" ●") : ""
      println(`  ${c.bold(String(i + 1).padStart(2))}  ${truncate(s.title, columns() - 34)}${current} ${c.dim(`· ${relTime(s.time.updated)}`)}`)
    })
    println(c.dim("\n  Resume with /resume <number>"))
  }

  private async resumeCommand(arg: string) {
    if (!arg) return this.listSessions()
    if (!this.lastSessions.length) this.lastSessions = (await this.client.session.list({ roots: true, limit: 15 })).data ?? []
    const n = Number(arg)
    const id = Number.isInteger(n) && n >= 1 && n <= this.lastSessions.length ? this.lastSessions[n - 1]!.id : arg
    if (!(await this.resume(id))) {
      println(c.red(`  No conversation "${arg}".`))
      return
    }
    await this.printRecap()
  }

  async printRecap(limit = 6) {
    const res = await this.client.session.messages({ sessionID: this.sessionID })
    const messages = (res.data ?? []) as { info: { role: string }; parts: any[] }[]
    const session = (await this.client.session.get({ sessionID: this.sessionID })).data
    println()
    println(`${brand("↺")} ${c.bold(session?.title ?? "Conversation")} ${c.dim(`· ${messages.length} messages`)}`)
    for (const m of messages.slice(-limit)) {
      const text = m.parts
        .filter((p) => p.type === "text" && !p.synthetic)
        .map((p) => p.text as string)
        .join("\n")
        .trim()
      if (m.info.role === "user") {
        if (text) println(`${c.dim("›")} ${c.dim(truncate(text, columns() - 4))}`)
        continue
      }
      const tools = m.parts.filter((p) => p.type === "tool").length
      if (tools) println(c.dim(`  ⎿ ${tools} tool calls`))
      if (!text) continue
      const md = new MarkdownLines()
      const lines = text.split("\n")
      lines.slice(0, 12).forEach((line, i) => println(`${i === 0 ? brand("●") : " "} ${md.render(line)}`))
      if (lines.length > 12) println(c.dim(`  … ${lines.length - 12} more lines`))
    }
  }

  private async availableModels(): Promise<{ id: string; name: string }[]> {
    const res = await this.client.config.providers()
    const out: { id: string; name: string }[] = []
    for (const provider of res.data?.providers ?? []) {
      for (const [id, model] of Object.entries(provider.models ?? {})) {
        out.push({ id: `${provider.id}/${id}`, name: (model as { name?: string }).name ?? id })
      }
    }
    return out.sort((a, b) => a.id.localeCompare(b.id))
  }

  private async modelCommand(arg: string) {
    if (!arg) {
      println(`  Model: ${brand(this.modelLabel)}`)
      println(c.dim("  Change with /model <provider/model>, list with /models"))
      return
    }
    const ref = parseModel(arg)
    const models = await this.availableModels()
    const exact = models.find((m) => m.id === arg)
    const fuzzy = exact ? undefined : models.filter((m) => m.id.toLowerCase().includes(arg.toLowerCase()))
    const pick = exact ?? (fuzzy?.length === 1 ? fuzzy[0] : undefined)
    if (!pick) {
      if (fuzzy?.length) {
        println(c.yellow(`  "${arg}" matches several models:`))
        for (const m of fuzzy.slice(0, 15)) println(`    ${m.id}`)
      } else println(c.red(`  Unknown model "${arg}". ${ref ? "Is its API key set (OPENCODE_API_KEY or OPENROUTER_API_KEY)?" : "Use /models to list them."}`))
      return
    }
    this.explicitModel = parseModel(pick.id)
    println(`  Model changed: ${brand(pick.id)}`)
  }

  private async listModels(filter: string) {
    const models = (await this.availableModels()).filter((m) => !filter || m.id.toLowerCase().includes(filter.toLowerCase()))
    if (!models.length) {
      println(c.dim("  No models found. Set OPENCODE_API_KEY or OPENROUTER_API_KEY and restart."))
      return
    }
    println()
    let lastProvider = ""
    for (const m of models) {
      const provider = m.id.split("/")[0]!
      if (provider !== lastProvider) {
        println(c.bold(provider))
        lastProvider = provider
      }
      const current = m.id === this.modelLabel ? brand(" ●") : ""
      println(`  ${m.id}${current} ${c.dim(m.name)}`)
    }
  }

  private async showDiff() {
    type FileDiff = { file?: string; patch?: string; additions: number; deletions: number; status?: string }
    const res = await this.client.session.messages({ sessionID: this.sessionID })
    const byFile = new Map<string, { additions: number; deletions: number; status?: string; patches: string[] }>()
    for (const m of (res.data ?? []) as { info: { role: string; summary?: { diffs?: FileDiff[] } } }[]) {
      if (m.info.role !== "user") continue
      for (const d of m.info.summary?.diffs ?? []) {
        const key = d.file ?? "?"
        const entry = byFile.get(key) ?? { additions: 0, deletions: 0, patches: [] }
        entry.additions += d.additions
        entry.deletions += d.deletions
        entry.status ??= d.status
        if (d.patch) entry.patches.push(d.patch)
        byFile.set(key, entry)
      }
    }
    if (!byFile.size) {
      println(c.dim("  No files changed in this conversation yet."))
      return
    }
    const entries = [...byFile].sort(([a], [b]) => Number(a.includes("node_modules/")) - Number(b.includes("node_modules/")))
    const withPatches = entries.length <= 12
    println()
    for (const [file, d] of entries.slice(0, 40)) {
      const status = d.status && d.status !== "modified" ? c.dim(` (${d.status})`) : ""
      println(`${brand("●")} ${c.bold(file)} ${c.green(`+${d.additions}`)} ${c.red(`-${d.deletions}`)}${status}`)
      if (!withPatches) continue
      const lines = d.patches.flatMap((patch) => renderDiff(patch, 30).lines)
      if (lines.length) printBody(lines.slice(0, 40))
    }
    if (entries.length > 40) println(c.dim(`  … ${entries.length - 40} more files`))
    if (!withPatches) println(c.dim(`  ${entries.length} files changed; diffs are shown when at most 12 files changed`))
  }

  private async compact() {
    const model = this.model
    if (!model) {
      println(c.red("  Pick a model with /model first."))
      return
    }
    println()
    const turn = await this.runTurn(
      () => this.client.session.summarize({ sessionID: this.sessionID, providerID: model.providerID, modelID: model.modelID }),
      { quiet: true, blocking: true },
    )
    if (!turn.error && !turn.aborted) println(`${c.green("✔")} Conversation compacted`)
  }
}
