import os from "node:os"
import path from "node:path"
import { MarkdownLines } from "./markdown.ts"
import type { EngineEvent } from "../engine.ts"
import { brand, c, columns, formatTokens, println, setSpinner, truncate } from "./term.ts"

type TextState = { received: string; buffer: string; lines: number; blanks: number; md: MarkdownLines; kind: "text" | "reasoning" }

type MessageInfo = {
  id: string
  role: string
  modelID?: string
  providerID?: string
  cost?: number
  tokens?: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
  time?: { created: number; completed?: number }
}

const TOOL_NAMES: Record<string, string> = {
  read: "Read",
  edit: "Edit",
  multiedit: "Edit",
  write: "Write",
  apply_patch: "Patch",
  patch: "Patch",
  bash: "Run",
  grep: "Search",
  glob: "Find",
  list: "List",
  webfetch: "Fetch",
  websearch: "Web search",
  codesearch: "Code search",
  task: "Subagent",
  skill: "Skill",
  lsp: "LSP",
}

const HIDDEN_TOOLS = new Set(["todowrite", "todoread", "question", "invalid"])

export function relPath(cwd: string, p: unknown): string {
  if (typeof p !== "string" || !p) return ""
  const abs = path.resolve(cwd, p)
  const rel = path.relative(cwd, abs)
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel
  if (!rel) return "."
  const home = os.homedir()
  return abs.startsWith(home) ? "~" + abs.slice(home.length) : abs
}

export function renderDiff(diff: string, max: number): { lines: string[]; additions: number; deletions: number } {
  const lines: string[] = []
  let additions = 0
  let deletions = 0
  let hidden = 0
  for (const raw of diff.split("\n")) {
    if (/^(Index:|={5,}|--- |\+\+\+ |diff --git|new file mode|deleted file mode|similarity index|rename (from|to)|\\ No newline)/.test(raw)) continue
    let line: string
    if (raw.startsWith("@@")) line = c.cyan(raw.replace(/^(@@[^@]*@@).*$/, "$1"))
    else if (raw.startsWith("+")) {
      additions++
      line = c.green(raw)
    } else if (raw.startsWith("-")) {
      deletions++
      line = c.red(raw)
    } else line = c.dim(raw)
    if (lines.length < max) lines.push(truncate(line, columns() + 40))
    else hidden++
  }
  while (lines.length && !lines[lines.length - 1]!.replace(/\x1b\[[0-9;]*m/g, "").trim()) lines.pop()
  if (hidden) lines.push(c.dim(`… ${hidden} more lines`))
  return { lines, additions, deletions }
}

export function printBody(lines: string[]) {
  lines.forEach((line, i) => println(`  ${c.dim(i === 0 ? "⎿" : " ")}  ${line}`))
}

export function toolSummary(cwd: string, tool: string, input: Record<string, any>, title?: string): { name: string; arg: string } {
  if (tool.startsWith("linear_")) {
    const action = tool.slice("linear_".length).replace(/_/g, " ")
    const subject = input.id ?? input.issueId ?? input.query ?? input.title ?? ""
    return { name: "Linear", arg: truncate([action, String(subject)].filter(Boolean).join(" · "), columns() - 20) }
  }
  const name = TOOL_NAMES[tool] ?? tool
  switch (tool) {
    case "read":
      return { name, arg: relPath(cwd, input.filePath) + (input.offset ? c.dim(` (from line ${input.offset})`) : "") }
    case "edit":
    case "multiedit":
    case "write":
      return { name, arg: relPath(cwd, input.filePath) }
    case "bash":
      return { name, arg: truncate(String(input.command ?? ""), columns() - 20) }
    case "grep":
      return {
        name,
        arg: `"${input.pattern ?? ""}"` + (input.path ? ` · ${relPath(cwd, input.path)}` : "") + (input.include ? c.dim(` (${input.include})`) : ""),
      }
    case "glob":
      return { name, arg: String(input.pattern ?? "") + (input.path ? ` · ${relPath(cwd, input.path)}` : "") }
    case "list":
      return { name, arg: relPath(cwd, input.path ?? cwd) }
    case "webfetch":
      return { name, arg: String(input.url ?? "") }
    case "websearch":
    case "codesearch":
      return { name, arg: String(input.query ?? "") }
    case "task":
      return { name, arg: String(input.description ?? "") + (input.subagent_type ? c.dim(` (${input.subagent_type})`) : "") }
    case "skill":
      return { name, arg: String(input.name ?? "") }
    default:
      return { name, arg: truncate(title || JSON.stringify(input), columns() - 20) }
  }
}

export function printTodos(todos: { content: string; status: string }[]) {
  println(`${brand("●")} ${c.bold("Plan")}`)
  for (const todo of todos) {
    const mark =
      todo.status === "completed"
        ? c.green("☑")
        : todo.status === "in_progress"
          ? brand("◐")
          : todo.status === "cancelled"
            ? c.dim("☒")
            : c.dim("☐")
    const text = todo.status === "completed" || todo.status === "cancelled" ? c.dim(todo.content) : todo.status === "in_progress" ? c.bold(todo.content) : todo.content
    println(`    ${mark} ${text}`)
  }
}

export type TurnOptions = { thinking: boolean; quiet?: boolean; shownDiffs?: Set<string> }

export class Turn {
  readonly done: Promise<void>
  error?: string
  aborted = false
  private resolveDone!: () => void
  private finished = false
  private messages = new Map<string, MessageInfo>()
  private stash = new Map<string, any[]>()
  private texts = new Map<string, TextState>()
  private toolsDone = new Set<string>()
  private toolsSeen = new Set<string>()
  private lastTodos = ""
  private started = Date.now()

  constructor(
    readonly sessionID: string,
    readonly cwd: string,
    readonly options: TurnOptions,
  ) {
    this.done = new Promise((resolve) => (this.resolveDone = resolve))
  }

  handle(event: EngineEvent) {
    const p = event.properties
    const sid = p.sessionID ?? p.info?.sessionID ?? p.part?.sessionID
    if (sid !== this.sessionID || this.finished) return
    switch (event.type) {
      case "message.updated":
        return this.onMessage(p.info)
      case "message.part.updated":
        return this.onPart(p.part)
      case "message.part.delta":
        return this.onDelta(p as { partID: string; field: string; delta: string })
      case "todo.updated":
        return this.onTodos(p.todos ?? [])
      case "session.status":
        if (p.status?.type === "retry") setSpinner(c.yellow(`Retrying (attempt ${p.status.attempt}): ${truncate(p.status.message ?? "", 80)}`))
        return
      case "session.error":
        return this.onError(p.error)
      case "session.idle":
        return this.finish()
    }
  }

  private onMessage(info: MessageInfo) {
    if (!info?.id) return
    this.messages.set(info.id, { ...this.messages.get(info.id), ...info })
    const stashed = this.stash.get(info.id)
    this.stash.delete(info.id)
    if (info.role === "assistant" && stashed) for (const part of stashed) this.onPart(part)
  }

  private onPart(part: any) {
    if (!part?.id) return
    const msg = this.messages.get(part.messageID)
    if (!msg) {
      const list = this.stash.get(part.messageID) ?? []
      list.push(part)
      this.stash.set(part.messageID, list)
      return
    }
    if (msg.role !== "assistant") return
    switch (part.type) {
      case "text":
        if (part.synthetic || part.ignored) return
        this.feedFull(part.id, "text", part.text ?? "", Boolean(part.time?.end))
        return
      case "reasoning":
        if (!this.options.thinking) {
          if (!part.time?.end) setSpinner("Thinking…")
          return
        }
        this.feedFull(part.id, "reasoning", part.text ?? "", Boolean(part.time?.end))
        return
      case "tool":
        return this.onTool(part)
      case "step-start":
        setSpinner("Working…")
        return
      case "compaction":
        setSpinner("Compacting conversation…")
        return
      case "retry":
        setSpinner(c.yellow(`Retrying (attempt ${part.attempt})…`))
        return
    }
  }

  private onDelta(p: { partID: string; field: string; delta: string }) {
    const state = this.texts.get(p.partID)
    if (!state || p.field !== "text") return
    state.received += p.delta
    this.feed(state, p.delta)
  }

  private feedFull(id: string, kind: "text" | "reasoning", text: string, ended: boolean) {
    let state = this.texts.get(id)
    if (!state) {
      state = { received: "", buffer: "", lines: 0, blanks: 0, md: new MarkdownLines(), kind }
      this.texts.set(id, state)
    }
    if (text.length > state.received.length && text.startsWith(state.received)) {
      const rest = text.slice(state.received.length)
      state.received = text
      this.feed(state, rest)
    }
    if (kind === "text" && !ended) setSpinner("Writing…")
    if (ended) this.flush(state)
  }

  private feed(state: TextState, chunk: string) {
    state.buffer += chunk
    let idx: number
    while ((idx = state.buffer.indexOf("\n")) !== -1) {
      const line = state.buffer.slice(0, idx)
      state.buffer = state.buffer.slice(idx + 1)
      this.emit(state, line)
    }
  }

  private flush(state: TextState) {
    if (state.buffer) {
      this.emit(state, state.buffer)
      state.buffer = ""
    }
    state.blanks = 0
  }

  private emit(state: TextState, line: string) {
    if (this.options.quiet) return
    if (!line.trim()) {
      if (state.lines) state.blanks++
      return
    }
    for (; state.blanks > 0; state.blanks--) println()
    const rendered = state.md.render(line)
    if (state.kind === "reasoning") {
      println(`${state.lines === 0 ? c.dim("✻") : " "} ${c.dim(c.italic(line))}`)
    } else {
      println(`${state.lines === 0 ? brand("●") : " "} ${rendered}`)
    }
    state.lines++
  }

  private onTool(part: any) {
    const state = part.state ?? {}
    const tool: string = part.tool
    if (HIDDEN_TOOLS.has(tool) || this.options.quiet) return
    const { name, arg } = toolSummary(this.cwd, tool, state.input ?? {}, state.title)
    if (state.status === "pending" || state.status === "running") {
      this.toolsSeen.add(part.id)
      setSpinner(`${name} ${arg}`.trim())
      return
    }
    if (this.toolsDone.has(part.id)) return
    this.toolsDone.add(part.id)
    if (state.status === "error") {
      println(`${c.red("✘")} ${c.bold(name)} ${arg}`)
      printBody([c.red(truncate(String(state.error ?? "failed"), columns() * 2))])
      return
    }
    const meta = state.metadata ?? {}
    const body: string[] = []
    let suffix = ""
    if (typeof meta.diff === "string" && meta.diff) {
      const d = renderDiff(meta.diff, 14)
      suffix = ` ${c.green(`+${d.additions}`)} ${c.red(`-${d.deletions}`)}`
      if (!this.options.shownDiffs?.has(part.callID)) body.push(...d.lines)
    } else if (tool === "bash") {
      const output = String(meta.output ?? state.output ?? "").replace(/\s+$/, "")
      const lines = output ? output.split("\n") : []
      const shown = lines.slice(-5).map((l) => c.dim(truncate(l, columns() - 8)))
      if (lines.length > 5) shown.unshift(c.dim(`… ${lines.length - 5} more lines`))
      body.push(...shown)
      if (typeof meta.exit === "number" && meta.exit !== 0) suffix = c.red(` exit code ${meta.exit}`)
    } else if (tool === "write" && typeof state.input?.content === "string") {
      suffix = c.dim(` ${state.input.content.split("\n").length} lines`)
    } else if (tool === "task" && typeof meta.summary === "object" && Array.isArray(meta.summary)) {
      suffix = c.dim(` ${meta.summary.length} steps`)
    }
    const failed = tool === "bash" && typeof meta.exit === "number" && meta.exit !== 0
    println(`${failed ? c.yellow("●") : c.green("✔")} ${c.bold(name)} ${arg}${suffix}`)
    if (body.length) printBody(body)
  }

  private onTodos(todos: { content: string; status: string }[]) {
    if (this.options.quiet || !todos.length) return
    const key = JSON.stringify(todos)
    if (key === this.lastTodos) return
    this.lastTodos = key
    printTodos(todos)
  }

  private onError(error: any) {
    if (!error) return
    if (error.name === "MessageAbortedError") {
      this.aborted = true
      return
    }
    this.error = explainError(error.data?.message ?? error.message ?? error.name ?? "Unknown error")
    println(`${c.red("✘")} ${c.red(String(this.error))}`)
  }

  finish() {
    if (this.finished) return
    for (const state of this.texts.values()) this.flush(state)
    this.finished = true
    this.resolveDone()
  }

  summary(): string {
    let output = 0
    let cost = 0
    let context = 0
    let model = ""
    for (const m of this.messages.values()) {
      if (m.role !== "assistant" || !m.tokens) continue
      output += m.tokens.output + m.tokens.reasoning
      cost += m.cost ?? 0
      const ctx = m.tokens.input + m.tokens.cache.read + m.tokens.cache.write
      if (ctx) context = ctx
      if (m.modelID) model = m.modelID
    }
    const secs = Math.round((Date.now() - this.started) / 1000)
    const parts = [model, context ? `${formatTokens(context)} context` : "", output ? `${formatTokens(output)} output` : "", `${secs}s`]
    if (cost > 0) parts.push(`$${cost.toFixed(4)}`)
    return parts.filter(Boolean).join(" · ")
  }
}

export function explainError(message: string): string {
  if (/Model not found|Provider not found/i.test(message) && !process.env.OPENCODE_API_KEY && !process.env.OPENROUTER_API_KEY) {
    return "No model provider is configured. Set OPENCODE_API_KEY (OpenCode Go, https://opencode.ai/auth) or OPENROUTER_API_KEY and try again."
  }
  return message
}
