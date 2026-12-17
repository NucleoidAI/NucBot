type Child = Node | string | number | null | undefined | false | Child[]
type Props = Record<string, unknown>
type Action = "allow" | "ask" | "deny"
type Rules = [string, Action][]
type Status = "running" | "done" | "error" | "stopped" | "interrupted"

type Running = {
  key: string
  scheduleId?: number
  channel: string
  channelName: string
  threadUrl?: string
  agent: string
  repo?: string
  text: string
  startedAt: number
  current: string
  steps: number
}

type Run = {
  id: number
  startedAt: number
  scheduleId: number | null
  channel: string
  channelName: string
  threadUrl?: string
  agent: string
  repo: string | null
  text: string
  status: Status
  error: string | null
  model: string | null
  inputTokens: number
  outputTokens: number
  cost: number
  seconds: number
  steps: number
}

type DailyCost = { day: string; agent: string; runs: number; cost: number; inputTokens: number; outputTokens: number }

type Schedule = {
  id: number
  channel: string
  channelName: string
  when: string
  cron: string
  label: string
  text: string
  agent: string
  repo?: string
  targets: string[]
  targetNames: string[]
  createdBy: string
  createdByName: string
  images?: Record<string, string>
  lastRunAt?: number
  nextRunAt?: number
  paused?: boolean
}

type AgentInfo = {
  id: string
  slackName?: string
  description: string
  mode: string
  model?: string
  temperature?: number
  prompt: string
  tools: Rules
  bash: Rules
  linear: { rest: Action; rules: Rules }
  granola: { rest: Action; rules: Rules }
  slack: { rest: Action; rules: Rules }
  skills: Rules
  commands: { name: string; description: string }[]
}

type CommandInfo = { name: string; description: string; agent?: string; template: string }
type LinearTool = { name: string; title: string; description: string; access: "read" | "write" | "destructive" }
type McpServer = "linear" | "granola" | "slack"
type EditState = { edited: boolean; repoChanged: boolean }
type ModelInfo = { id: string; provider: string; name: string; input?: number; output?: number; context?: number }

type Definitions = {
  agents: AgentInfo[]
  commands: CommandInfo[]
  skills: { name: string; description: string; body: string }[]
  usage: Record<string, { runs: number; cost: number }>
  edits: Record<string, EditState>
  builtinTools: string[]
  linearTools: LinearTool[]
  granolaTools: LinearTool[]
  granolaEnabled: boolean
  slackTools: LinearTool[]
  slackEnabled: boolean
  models: ModelInfo[]
  defaultModel: string
  pendingApply: boolean
}

type SlackPerson = { id: string; name: string; realName: string; email?: string; image?: string }
type LinearUser = { id: string; name: string; displayName: string; email: string; active: boolean; guest: boolean }
type Link = { id: string; name: string; email: string }
type Access = { everyone: boolean; users: string[] }
type TeamData = {
  people: SlackPerson[]
  linearUsers: LinearUser[]
  linearError?: string
  links: Record<string, Link>
  suggestions: Record<string, string>
  emails: boolean
  agents: { id: string; name: string }[]
  access: Record<string, Access>
}

type Draft = Omit<AgentInfo, "id" | "slackName" | "mode" | "commands" | "temperature" | "model"> & { model: string | null; temperature: number | null }

const AGENT_ORDER = ["nucbot-manager", "nucbot-coder", "nucbot-docs", "nucbot"]
const AGENT_LABEL: Record<string, string> = {
  "nucbot-manager": "manager",
  "nucbot-coder": "coder",
  "nucbot-docs": "docs",
  nucbot: "nucbot",
}
const TOOL_NOTE: Record<string, string> = {
  read: "Read files in the repository",
  grep: "Search file contents",
  glob: "Find files by name",
  list: "List folders",
  lsp: "Code intelligence (definitions, references)",
  edit: "Change files",
  webfetch: "Open web pages",
  websearch: "Search the web",
  task: "Start sub-agents",
  todowrite: "Keep a to-do list while working",
  question: "Ask the person a question mid-run",
  external_directory: "Touch files outside the repository",
  doom_loop: "Keep going when it repeats the same step",
}

const state = {
  timezone: "Europe/Istanbul",
  pendingApply: false,
  days: 30,
  historyAgent: "",
  historyStatus: "",
  runs: [] as Run[],
  moreRuns: false,
}

let dirty: (() => boolean) | null = null
let timer: ReturnType<typeof setInterval> | undefined
let skipHash = false

function h(tag: string, props: Props = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value as EventListener)
    else if (key === "class") el.className = String(value)
    else if (key === "style" && typeof value === "object") Object.assign(el.style, value)
    else if (key in el && typeof value !== "string") (el as any)[key] = value
    else el.setAttribute(key, value === true ? "" : String(value))
  }
  append(el, children)
  return el
}

function append(el: Element, children: Child[]) {
  for (const child of children.flat(Infinity as 1) as Child[]) {
    if (child === null || child === undefined || child === false) continue
    el.append(child instanceof Node ? child : String(child))
  }
}

function svg(tag: string, attrs: Record<string, string | number> = {}, ...children: Child[]): SVGElement {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
  append(el, children)
  return el
}

const ICONS: Record<string, string> = {
  overview: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z",
  runs: "M3 12h4l3-8 4 16 3-8h4",
  schedules: "M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4",
  agents: "M5 9h14v10H5z M12 5v4 M9 5h6 M9 13v2 M15 13v2",
  team: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6 M16 4.5a3.5 3.5 0 0 1 0 6.5 M18 14c2 .7 3 2.8 3 6",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  logout: "M15 4h4v16h-4 M10 8l-4 4 4 4 M6 12h10",
  plus: "M12 5v14 M5 12h14",
  play: "M8 5l11 7-11 7z",
  pause: "M8 5v14 M16 5v14",
  stop: "M7 7h10v10H7z",
  trash: "M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13",
  undo: "M9 14L4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3",
  diff: "M6 3v12 M18 9v12 M3 6l3-3 3 3 M15 18l3 3 3-3",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4",
  external: "M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  close: "M6 6l12 12 M18 6L6 18",
  back: "M15 6l-6 6 6 6",
  edit: "M4 20h4L19 9l-4-4L4 16z M13 7l4 4",
  check: "M5 12.5l4.5 4.5L19 7.5",
  hooks: "M13 3L5 13.5h6L10 21l8-10.5h-6z",
  pr: "M6 3.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M6 7.5v9 M6 16.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M18 16.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M18 16.5V9a3 3 0 0 0-3-3h-4.5 M12.5 3.5L10 6l2.5 2.5",
  prClosed: "M6 3.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M6 7.5v9 M6 16.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M18 16.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M18 16.5V12 M15.5 4l5 5 M20.5 4l-5 5",
  merge: "M6 3.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M6 7.5v13 M18 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M6 8.5c0 4 3.5 7.5 10 7.5",
  eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  checkCircle: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M8 12.3l2.7 2.7L16 9.8",
  xCircle: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M9 9l6 6 M15 9l-6 6",
  comment: "M4 5h16v11H10l-4 3.5V16H4z M8 9.5h8 M8 12.5h5",
  issue: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 8v8 M8 12h8",
  status: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M8 12h7.5 M12.5 9l3 3-3 3",
  userPlus: "M10 11a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5z M3 20.5c0-3.9 3.1-6.5 7-6.5 1.2 0 2.3.2 3.2.7 M18.5 14v6 M15.5 17h6",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7.5V12l3 2",
  hourglass: "M6.5 3h11 M6.5 21h11 M7.5 3v2.5c0 2.5 4.5 4 4.5 6.5s-4.5 4-4.5 6.5V21 M16.5 3v2.5c0 2.5-4.5 4-4.5 6.5s4.5 4 4.5 6.5V21",
  threadClock: "M3.5 4.5h14V10 M3.5 4.5v12l3.5-3h4 M17 13a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M17 15.2V17l1.3 1",
  thread: "M3.5 4.5h12v8.5h-7l-5 4z M18.5 9h2v11l-3.5-3h-6.5v-2",
  hash: "M9.5 4L7.5 20 M16.5 4l-2 16 M4.5 9h15.5 M4 15h15.5",
  sparkle: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z M19 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z",
  text: "M4.5 6h15 M4.5 11h15 M4.5 16h9",
  arrow: "M4.5 12h15 M13.5 6l6 6-6 6",
  filter: "M4 5h16l-6.2 7.5V19l-3.6-1.8v-4.7z",
  send: "M21 3L10.5 13.5 M21 3l-6.5 18-4-7.5-7.5-4z",
  minus: "M7 12h10",
  download: "M12 4v11 M7 10l5 5 5-5 M5 20h14",
  upload: "M12 20V9 M7 14l5-5 5 5 M5 4h14",
  repeat: "M17 2l3 3-3 3 M4 11V9a4 4 0 0 1 4-4h12 M7 22l-3-3 3-3 M20 13v2a4 4 0 0 1-4 4H4",
  briefcase: "M4 8h16v11H4z M9 8V5h6v3 M4 13h16",
  sun: "M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4",
  calendarCheck: "M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4 M9 15l2 2 4-4",
  code: "M8 7l-5 5 5 5 M16 7l5 5-5 5",
}

function icon(name: string, size = 16): SVGElement {
  return svg(
    "svg",
    { class: "icon", width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
    svg("path", { d: ICONS[name] ?? "" }),
  )
}

type ButtonKind = "primary" | "secondary" | "ghost" | "danger"

function button(label: Child, opts: { kind?: ButtonKind; small?: boolean; icon?: string; onClick?: (e: MouseEvent) => void; type?: string; title?: string; disabled?: boolean } = {}): HTMLButtonElement {
  return h(
    "button",
    {
      type: opts.type ?? "button",
      class: `btn btn--${opts.kind ?? "secondary"}${opts.small ? " btn--sm" : ""}`,
      onclick: opts.onClick,
      title: opts.title,
      disabled: opts.disabled,
    },
    opts.icon ? icon(opts.icon, opts.small ? 14 : 16) : null,
    label,
  ) as HTMLButtonElement
}

function iconButton(name: string, label: string, onClick: () => void, kind: ButtonKind = "ghost"): HTMLButtonElement {
  return h("button", { type: "button", class: `btn btn--${kind} btn--icon`, "aria-label": label, title: label, onclick: onClick }, icon(name, 15)) as HTMLButtonElement
}

async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init
  const res = await fetch(path, {
    ...rest,
    headers: json !== undefined ? { "content-type": "application/json" } : undefined,
    body: json !== undefined ? JSON.stringify(json) : undefined,
  })
  if (res.status === 401 && path !== "/api/login") {
    renderLogin()
    throw new SignedOut()
  }
  const data = res.status === 204 ? undefined : await res.json().catch(() => undefined)
  if (!res.ok) throw new Error((data as { error?: string })?.error ?? `The server answered ${res.status}`)
  return data as T
}

class SignedOut extends Error {}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function toast(text: string, tone: "good" | "bad" = "good") {
  const host = document.querySelector(".toasts") ?? document.body.appendChild(h("div", { class: "toasts", role: "status" }))
  const el = h("div", { class: `toast toast--${tone}` }, text)
  host.append(el)
  setTimeout(() => el.classList.add("is-leaving"), 3200)
  setTimeout(() => el.remove(), 3600)
}

function money(value: number): string {
  if (!value) return "$0.00"
  if (value < 0.01) return `$${value.toFixed(4)}`
  return `$${value.toFixed(2)}`
}

function tokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${Math.round(value / 1000)}k`
  return String(value)
}

function duration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  if (m < 60) return `${m}m ${seconds % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

function plural(count: number, word: string): string {
  if (word === "person") return `${count} ${count === 1 ? "person" : "people"}`
  return `${count} ${word}${count === 1 ? "" : "s"}`
}

function dateTime(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: state.timezone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(ms)
}

function relative(ms: number): string {
  const diff = ms - Date.now()
  const abs = Math.abs(diff)
  const fmt = new Intl.RelativeTimeFormat("en", { numeric: "auto" })
  if (abs < 60_000) return diff >= 0 ? "in under a minute" : "just now"
  if (abs < 3_600_000) return fmt.format(Math.round(diff / 60_000), "minute")
  if (abs < 86_400_000) return fmt.format(Math.round(diff / 3_600_000), "hour")
  return fmt.format(Math.round(diff / 86_400_000), "day")
}

function dayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number)
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(Date.UTC(y!, m! - 1, d!))
}

function agentColor(agent: string): string {
  const i = AGENT_ORDER.indexOf(agent)
  return `var(--series-${i >= 0 ? i + 1 : 4})`
}

function agentTag(agent: string): HTMLElement {
  return h("span", { class: "agent" }, h("span", { class: "swatch", style: { background: agentColor(agent) } }), AGENT_LABEL[agent] ?? agent)
}

function where(item: { channelName: string; threadUrl?: string }): HTMLElement {
  return item.threadUrl
    ? h("a", { class: "link", href: item.threadUrl, target: "_blank", rel: "noreferrer" }, item.channelName)
    : h("span", {}, item.channelName)
}

function statusTag(status: Status): HTMLElement {
  const label: Record<Status, string> = { running: "Running", done: "Done", error: "Failed", stopped: "Stopped", interrupted: "Interrupted" }
  return h("span", { class: `status status--${status}` }, h("span", { class: "status__dot" }), label[status])
}

function badge(text: string, tone: "accent" | "warn" | "neutral" = "neutral"): HTMLElement {
  return h("span", { class: `badge badge--${tone}` }, text)
}

function empty(title: string, note: string): HTMLElement {
  return h("div", { class: "empty" }, h("p", { class: "empty__title" }, title), h("p", { class: "empty__note" }, note))
}

function panel(title: Child, opts: { actions?: Child; note?: Child; flush?: boolean; id?: string } = {}, ...body: Child[]): HTMLElement {
  return h(
    "section",
    { class: `panel${opts.flush ? " panel--flush" : ""}`, id: opts.id },
    title || opts.actions
      ? h("header", { class: "panel__head" }, h("div", {}, title ? h("h2", { class: "panel__title" }, title) : null, opts.note ? h("p", { class: "panel__note" }, opts.note) : null), opts.actions ? h("div", { class: "panel__actions" }, opts.actions) : null)
      : null,
    h("div", { class: "panel__body" }, body),
  )
}

function pageHead(title: Child, sub: Child, actions?: Child): HTMLElement {
  return h("header", { class: "page-head" }, h("div", {}, h("h1", {}, title), sub ? h("p", { class: "page-head__sub" }, sub) : null), actions ? h("div", { class: "page-head__actions" }, actions) : null)
}

function table(head: (string | [string, string])[], rows: HTMLElement[]): HTMLElement {
  return h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      { class: "table" },
      h("thead", {}, h("tr", {}, head.map((c) => (Array.isArray(c) ? h("th", { class: c[1] }, c[0]) : h("th", {}, c))))),
      h("tbody", {}, rows),
    ),
  )
}

function segmented<T extends string>(options: [T, string][], value: T, onChange: (v: T) => void, label: string, small = false): HTMLElement {
  const group = h("div", { class: `segmented${small ? " segmented--sm" : ""}`, role: "radiogroup", "aria-label": label })
  const buttons = options.map(([v, text]) =>
    h(
      "button",
      {
        type: "button",
        role: "radio",
        "aria-checked": String(v === value),
        class: `segmented__opt segmented__opt--${v}`,
        onclick: () => {
          for (const b of buttons) b.setAttribute("aria-checked", String(b === buttons[options.findIndex(([o]) => o === v)]))
          onChange(v)
        },
      },
      text,
    ),
  )
  append(group, buttons)
  return group
}

function confirmDialog(title: string, text: string, confirmLabel: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = h("dialog", { class: "dialog" }) as HTMLDialogElement
    const close = (value: boolean) => {
      dialog.close()
      dialog.remove()
      resolve(value)
    }
    append(dialog, [
      h("h2", { class: "dialog__title" }, title),
      h("p", { class: "dialog__text" }, text),
      h("div", { class: "dialog__actions" }, button("Cancel", { onClick: () => close(false) }), button(confirmLabel, { kind: danger ? "danger" : "primary", onClick: () => close(true) })),
    ])
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault()
      close(false)
    })
    document.body.append(dialog)
    dialog.showModal()
  })
}

type ImportResult = { added: number; skipped: number; errors: string[] }

async function exportFile(path: string, name: string) {
  try {
    const data = await api<unknown>(path)
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }))
    const link = h("a", { href: url, download: `nucbot-${name}-${new Date().toISOString().slice(0, 10)}.json` })
    document.body.append(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  } catch (err) {
    if (!(err instanceof SignedOut)) toast(message(err), "bad")
  }
}

function importFile(path: string, noun: string) {
  const input = h("input", { type: "file", accept: "application/json,.json", hidden: true }) as HTMLInputElement
  input.addEventListener("change", async () => {
    const file = input.files?.[0]
    input.remove()
    if (!file) return
    let data: unknown
    try {
      data = JSON.parse(await file.text())
    } catch {
      return toast(`${file.name} is not JSON`, "bad")
    }
    try {
      const result = await api<ImportResult>(path, { method: "POST", json: data })
      await show()
      const summary = [`${plural(result.added, noun)} added`, result.skipped ? `${result.skipped} already here` : ""].filter(Boolean).join(", ")
      if (!result.errors.length) return toast(summary)
      importReport(summary, result.errors)
    } catch (err) {
      if (!(err instanceof SignedOut)) toast(message(err), "bad")
    }
  })
  document.body.append(input)
  input.click()
}

function importReport(summary: string, errors: string[]) {
  const dialog = h("dialog", { class: "dialog" }) as HTMLDialogElement
  const close = () => {
    dialog.close()
    dialog.remove()
  }
  append(dialog, [
    h("h2", { class: "dialog__title" }, `${summary}; ${plural(errors.length, "item")} not imported`),
    h("ul", { class: "dialog__list" }, errors.map((e) => h("li", {}, e))),
    h("div", { class: "dialog__actions" }, button("OK", { kind: "primary", onClick: close })),
  ])
  dialog.addEventListener("close", () => dialog.remove())
  document.body.append(dialog)
  dialog.showModal()
}

function transferButtons(kind: "schedules" | "hooks", noun: string): HTMLElement[] {
  return [
    button("Export", { icon: "download", title: `Download every ${noun} as JSON`, onClick: () => void exportFile(`/api/${kind}/export`, kind) }),
    button("Import", { icon: "upload", title: `Add ${noun}s from an export, or from another NucBot's ${kind === "hooks" ? "hooks.json" : "state.json"}`, onClick: () => importFile(`/api/${kind}/import`, noun) }),
  ]
}

function drawer(title: string, sub: Child, body: HTMLElement, footer?: HTMLElement): { el: HTMLElement; close: () => void } {
  const overlay = h("div", { class: "drawer-overlay" })
  const close = () => {
    overlay.classList.add("is-leaving")
    document.removeEventListener("keydown", onKey)
    setTimeout(() => overlay.remove(), 160)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close()
  }
  const el = h(
    "aside",
    { class: "drawer", role: "dialog", "aria-modal": "true", "aria-label": title },
    h("header", { class: "drawer__head" }, h("div", {}, h("h2", { class: "drawer__title" }, title), sub ? h("p", { class: "drawer__sub" }, sub) : null), iconButton("close", "Close", close)),
    h("div", { class: "drawer__body" }, body),
    footer ? h("footer", { class: "drawer__foot" }, footer) : null,
  )
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close()
  })
  overlay.append(el)
  document.body.append(overlay)
  document.addEventListener("keydown", onKey)
  requestAnimationFrame(() => (el.querySelector("input, textarea, select") as HTMLElement | null)?.focus())
  return { el, close }
}

function field(label: string, control: HTMLElement, hint?: Child, id?: string): HTMLElement {
  const controlId = id ?? `f-${Math.random().toString(36).slice(2, 9)}`
  control.id = controlId
  return h("div", { class: "field" }, h("label", { class: "field__label", for: controlId }, label), control, hint ? h("p", { class: "field__hint" }, hint) : null)
}

const root = document.getElementById("app")!

function renderLogin(error?: string) {
  clearInterval(timer)
  dirty = null
  const input = h("input", { class: "input", type: "password", autocomplete: "current-password", required: true }) as HTMLInputElement
  const submit = async (e: Event) => {
    e.preventDefault()
    try {
      await api("/api/login", { method: "POST", json: { token: input.value } })
      await boot()
    } catch (err) {
      renderLogin(message(err))
    }
  }
  root.replaceChildren(
    h(
      "div",
      { class: "login" },
      h(
        "form",
        { class: "login__card", onsubmit: submit },
        h("div", { class: "brand" }, h("span", { class: "brand__mark" }), h("span", { class: "brand__name" }, "NucBot")),
        h("h1", { class: "login__title" }, "Sign in to the admin"),
        h("p", { class: "login__text" }, "Use NUCBOT_ADMIN_TOKEN from the server's .env file."),
        field("Admin token", input),
        error ? h("p", { class: "form-error", role: "alert" }, error) : null,
        button("Sign in", { kind: "primary", type: "submit" }),
      ),
    ),
  )
  input.focus()
}

const NAV: [string, string, string][] = [
  ["overview", "Overview", "overview"],
  ["runs", "Runs and cost", "runs"],
  ["schedules", "Schedules", "schedules"],
  ["hooks", "Hooks", "hooks"],
  ["agents", "Agents", "agents"],
  ["team", "Team", "team"],
]

function route(): { page: string; arg?: string } {
  const [page = "overview", arg] = location.hash.replace(/^#\/?/, "").split("/")
  return { page: NAV.some(([id]) => id === page) ? page : "overview", arg: arg ? decodeURIComponent(arg) : undefined }
}

function shell(content: HTMLElement, running = 0) {
  const { page } = route()
  const logout = async () => {
    if (dirty?.() && !(await confirmDialog("Leave without saving?", "Your changes to this agent are not saved.", "Leave", true))) return
    await api("/api/logout", { method: "POST", json: {} }).catch(() => {})
    renderLogin()
  }
  root.replaceChildren(
    h(
      "div",
      { class: "app" },
      h(
        "aside",
        { class: "side" },
        h("a", { class: "brand", href: "#overview" }, h("span", { class: "brand__mark" }), h("span", { class: "brand__name" }, "NucBot"), h("span", { class: "brand__tag" }, "Admin")),
        h(
          "nav",
          { class: "side__nav", "aria-label": "Sections" },
          NAV.map(([id, label, ic]) =>
            h(
              "a",
              { class: "side__link", href: `#${id}`, "aria-current": page === id ? "page" : undefined },
              icon(ic, 18),
              h("span", {}, label),
              id === "overview" && running ? h("span", { class: "side__count", "aria-label": `${running} running` }, running) : null,
            ),
          ),
        ),
        h(
          "div",
          { class: "side__foot" },
          state.pendingApply ? h("p", { class: "side__note" }, h("span", { class: "status__dot status__dot--warn" }), "Agent changes wait for runs to finish") : null,
          h("p", { class: "side__meta" }, state.timezone),
          h("button", { type: "button", class: "side__link side__logout", onclick: logout }, icon("logout", 18), h("span", {}, "Sign out")),
        ),
      ),
      h("main", { class: "main", id: "main" }, h("div", { class: "page" }, content)),
    ),
  )
}

async function show() {
  clearInterval(timer)
  dirty = null
  const { page, arg } = route()
  const slow = setTimeout(() => {
    const current = document.querySelector(".page")
    if (current) current.classList.add("is-loading")
    else shell(h("p", { class: "loading", role: "status" }, "Loading…"))
  }, 200)
  try {
    if (page === "overview") await overview()
    else if (page === "runs") shell(await runsPage())
    else if (page === "schedules") shell(await schedulesPage())
    else if (page === "hooks") shell(await hooksPage())
    else if (page === "team") shell(await teamPage())
    else if (page === "agents" && arg) await agentPage(arg)
    else shell(await agentsPage())
  } catch (err) {
    if (err instanceof SignedOut) return
    shell(h("div", {}, pageHead("Something went wrong", null), h("p", { class: "form-error" }, message(err))))
  } finally {
    clearTimeout(slow)
  }
  window.scrollTo({ top: 0 })
}

async function refreshMeta() {
  const meta = await api<{ timezone: string; pendingApply: boolean }>("/api/meta")
  state.timezone = meta.timezone
  state.pendingApply = meta.pendingApply
}

async function overview() {
  const [running, schedules, costs, failed, interrupted] = await Promise.all([
    api<Running[]>("/api/running"),
    api<Schedule[]>("/api/schedules"),
    api<{ rows: DailyCost[] }>("/api/costs?days=7"),
    api<Run[]>("/api/history?days=7&status=error&limit=8"),
    api<Run[]>("/api/history?days=7&status=interrupted&limit=8"),
  ])
  const days = lastDays(7)
  const today = costs.rows.filter((r) => r.day === days[days.length - 1])
  const sum = (rows: DailyCost[], k: "cost" | "runs") => rows.reduce((a, r) => a + r[k], 0)
  const problems = [...failed, ...interrupted].sort((a, b) => b.startedAt - a.startedAt).slice(0, 6)
  const next = schedules
    .filter((s) => !s.paused && s.nextRunAt)
    .sort((a, b) => a.nextRunAt! - b.nextRunAt!)
    .slice(0, 5)

  const runningHost = h("div", {}, runningTable(running))
  shell(
    h(
      "div",
      {},
      pageHead("Overview", "What NucBot is doing now, what it spent and what needs a look."),
      h(
        "div",
        { class: "stats" },
        stat("Running now", String(running.length), running.length ? plural(running.length, "agent") + " at work" : "All quiet"),
        stat("Spent today", money(sum(today, "cost")), plural(sum(today, "runs"), "run")),
        stat("Last 7 days", money(sum(costs.rows, "cost")), plural(sum(costs.rows, "runs"), "run")),
        stat("Problems this week", String(failed.length + interrupted.length), failed.length + interrupted.length ? "Failed or interrupted runs" : "No failed runs", failed.length + interrupted.length > 0),
      ),
      panel("Running now", { note: "Refreshes every 3 seconds." }, runningHost),
      h(
        "div",
        { class: "grid-2" },
        panel(
          "Up next",
          { actions: h("a", { class: "link", href: "#schedules" }, "All schedules") },
          next.length
            ? h(
                "ul",
                { class: "list" },
                next.map((s) =>
                  h(
                    "li",
                    { class: "list__item" },
                    h("div", { class: "list__time" }, h("strong", {}, dateTime(s.nextRunAt!)), h("span", {}, relative(s.nextRunAt!))),
                    h("div", { class: "list__main" }, h("p", { class: "mono" }, s.text), h("p", { class: "list__meta" }, agentTag(s.agent), " · ", s.targets.length ? s.targetNames.join(", ") : s.channelName)),
                  ),
                ),
              )
            : empty("Nothing scheduled", "Add a schedule to run a command at set times."),
        ),
        panel(
          "Needs a look",
          { actions: h("a", { class: "link", href: "#runs" }, "All runs") },
          problems.length
            ? h(
                "ul",
                { class: "list" },
                problems.map((r) =>
                  h(
                    "li",
                    { class: "list__item" },
                    h("div", { class: "list__time" }, statusTag(r.status), h("span", {}, relative(r.startedAt))),
                    h("div", { class: "list__main" }, h("p", {}, r.text), h("p", { class: "list__meta" }, agentTag(r.agent), " · ", where(r)), r.error ? h("p", { class: "list__error" }, r.error) : null),
                  ),
                ),
              )
            : empty("Nothing failed this week", "Failed and interrupted runs show up here."),
        ),
      ),
    ),
    running.length,
  )
  timer = setInterval(async () => {
    try {
      const fresh = await api<Running[]>("/api/running")
      runningHost.replaceChildren(runningTable(fresh))
      const count = document.querySelector(".side__count")
      if (count) count.textContent = String(fresh.length)
    } catch {}
  }, 3000)
}

function stat(label: string, value: string, note: string, alert = false): HTMLElement {
  return h("div", { class: `stat${alert ? " stat--alert" : ""}` }, h("p", { class: "stat__label" }, label), h("p", { class: "stat__value" }, value), h("p", { class: "stat__note" }, note))
}

function runningTable(running: Running[]): HTMLElement {
  if (!running.length) return empty("Nothing is running", "Runs appear here as soon as a Slack message or a schedule starts one.")
  const stop = async (r: Running) => {
    if (!(await confirmDialog("Stop this run?", `${AGENT_LABEL[r.agent] ?? r.agent} stops where it is and says so in the thread.`, "Stop run", true))) return
    try {
      await api("/api/running/stop", { method: "POST", json: { key: r.key } })
      toast("Stop requested")
    } catch (err) {
      toast(message(err), "bad")
    }
  }
  return table(
    ["Agent", "Where", "Request", "Doing now", ["Elapsed", "num"], ""],
    running.map((r) =>
      h(
        "tr",
        {},
        h("td", {}, agentTag(r.agent)),
        h("td", {}, where(r), r.repo ? h("div", { class: "sub mono" }, r.repo) : null),
        h("td", {}, h("div", { class: "cell-text", title: r.text }, r.text)),
        h("td", {}, h("div", { class: "doing" }, h("span", { class: "status__dot status__dot--live" }), h("span", { class: "cell-text" }, r.current.replace(/`/g, "") || "Thinking")), h("div", { class: "sub" }, plural(r.steps, "step"))),
        h("td", { class: "num" }, duration(Math.max(0, Math.round((Date.now() - r.startedAt) / 1000)))),
        h("td", { class: "cell-actions" }, button("Stop", { kind: "danger", small: true, icon: "stop", onClick: () => stop(r) })),
      ),
    ),
  )
}

function todayKey(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: state.timezone }).format(new Date())
}

function lastDays(count: number): string[] {
  const [y, m, d] = todayKey().split("-").map(Number)
  const out: string[] = []
  for (let i = count - 1; i >= 0; i--) out.push(new Date(Date.UTC(y!, m! - 1, d! - i)).toISOString().slice(0, 10))
  return out
}

async function loadRuns(reset: boolean) {
  const params = new URLSearchParams({ days: String(state.days), limit: "50" })
  if (state.historyAgent) params.set("agent", state.historyAgent)
  if (state.historyStatus) params.set("status", state.historyStatus)
  if (!reset && state.runs.length) params.set("before", String(state.runs[state.runs.length - 1]!.id))
  const page = await api<Run[]>(`/api/history?${params}`)
  state.runs = reset ? page : [...state.runs, ...page]
  state.moreRuns = page.length === 50
}

async function runsPage(): Promise<HTMLElement> {
  const [costs] = await Promise.all([api<{ rows: DailyCost[] }>(`/api/costs?days=${state.days}`), loadRuns(true)])
  const rows = costs.rows
  const days = lastDays(state.days)
  const agents = AGENT_ORDER.filter((a) => rows.some((r) => r.agent === a))
  for (const r of rows) if (!agents.includes(r.agent)) agents.push(r.agent)
  const total = rows.reduce((a, r) => a + r.cost, 0)
  const runCount = rows.reduce((a, r) => a + r.runs, 0)

  const tableHost = h("div", {})
  const renderRuns = () => tableHost.replaceChildren(runsTable(async () => {
    await loadRuns(false)
    renderRuns()
  }))
  renderRuns()

  const select = (label: string, options: [string, string][], value: string, onChange: (v: string) => void) =>
    h(
      "select",
      { class: "input input--sm", "aria-label": label, onchange: (e: Event) => onChange((e.target as HTMLSelectElement).value) },
      options.map(([v, l]) => h("option", { value: v, selected: v === value }, l)),
    )
  const refilter = async () => {
    await loadRuns(true)
    renderRuns()
  }

  return h(
    "div",
    {},
    pageHead(
      "Runs and cost",
      `Every run of the last ${state.days} days. Times in ${state.timezone}.`,
      segmented(
        [
          ["7", "7 days"],
          ["30", "30 days"],
          ["90", "90 days"],
        ],
        String(state.days) as "7" | "30" | "90",
        async (v) => {
          state.days = Number(v)
          await show()
        },
        "Range",
      ),
    ),
    panel(
      h("span", { class: "headline" }, h("span", {}, "Spend"), h("span", { class: "headline__value" }, money(total)), h("span", { class: "headline__note" }, `${plural(runCount, "run")} · ${runCount ? money(total / runCount) : "$0.00"} a run`)),
      { actions: agents.length > 1 ? h("div", { class: "legend" }, agents.map((a) => agentTag(a))) : null },
      runCount ? costChart(days, rows, agents) : empty("No runs in this range", "Costs add up here as the agents work."),
      agents.length
        ? table(
            ["Agent", ["Runs", "num"], ["Input tokens", "num"], ["Output tokens", "num"], ["Share", "num"], ["Cost", "num"]],
            agents.map((agent) => {
              const r = rows.filter((x) => x.agent === agent)
              const cost = r.reduce((a, x) => a + x.cost, 0)
              return h(
                "tr",
                {},
                h("td", {}, agentTag(agent)),
                h("td", { class: "num" }, r.reduce((a, x) => a + x.runs, 0)),
                h("td", { class: "num mono" }, tokens(r.reduce((a, x) => a + x.inputTokens, 0))),
                h("td", { class: "num mono" }, tokens(r.reduce((a, x) => a + x.outputTokens, 0))),
                h("td", { class: "num" }, h("span", { class: "share" }, h("span", { class: "share__bar", style: { width: `${total ? (cost / total) * 100 : 0}%`, background: agentColor(agent) } })), `${total ? Math.round((cost / total) * 100) : 0}%`),
                h("td", { class: "num mono" }, money(cost)),
              )
            }),
          )
        : null,
    ),
    panel(
      "Runs",
      {
        actions: h(
          "div",
          { class: "filters" },
          select("Agent", [["", "All agents"], ...AGENT_ORDER.map((a) => [a, AGENT_LABEL[a]!] as [string, string])], state.historyAgent, (v) => {
            state.historyAgent = v
            void refilter()
          }),
          select(
            "Status",
            [
              ["", "All statuses"],
              ["done", "Done"],
              ["error", "Failed"],
              ["stopped", "Stopped"],
              ["interrupted", "Interrupted"],
            ],
            state.historyStatus,
            (v) => {
              state.historyStatus = v
              void refilter()
            },
          ),
        ),
      },
      tableHost,
    ),
  )
}

function runsTable(more: () => Promise<void>): HTMLElement {
  if (!state.runs.length) return empty("No runs match", "Change the filters or pick a longer range.")
  return h(
    "div",
    {},
    table(
      ["Started", "Agent", "Where", "Request", "Status", ["Duration", "num"], ["Tokens in / out", "num"], ["Cost", "num"]],
      state.runs.map((r) =>
        h(
          "tr",
          {},
          h("td", { class: "nowrap muted" }, dateTime(r.startedAt)),
          h("td", {}, agentTag(r.agent)),
          h("td", {}, where(r), r.repo ? h("div", { class: "sub mono" }, r.repo) : null),
          h("td", { class: "cell-wide" }, h("div", { class: "cell-text", title: r.text }, r.scheduleId ? h("span", { class: "sub-inline" }, `#${r.scheduleId} `) : null, r.text), r.error ? h("div", { class: "cell-error", title: r.error }, r.error) : null),
          h("td", {}, statusTag(r.status)),
          h("td", { class: "num" }, duration(r.seconds), h("div", { class: "sub" }, plural(r.steps, "step"))),
          h("td", { class: "num mono" }, `${tokens(r.inputTokens)} / ${tokens(r.outputTokens)}`),
          h("td", { class: "num mono" }, money(r.cost)),
        ),
      ),
    ),
    state.moreRuns ? h("div", { class: "more" }, button("Load more runs", { onClick: () => void more() })) : null,
  )
}

function niceMax(value: number): number {
  if (value <= 0) return 1
  const exp = Math.pow(10, Math.floor(Math.log10(value)))
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (step * exp >= value) return step * exp
  return 10 * exp
}

function costChart(days: string[], rows: DailyCost[], agents: string[]): HTMLElement {
  const W = 1000
  const H = 240
  const pad = { top: 12, right: 4, bottom: 28, left: 52 }
  const plotW = W - pad.left - pad.right
  const plotH = H - pad.top - pad.bottom
  const byDay = new Map<string, Map<string, DailyCost>>()
  for (const r of rows) {
    if (!byDay.has(r.day)) byDay.set(r.day, new Map())
    byDay.get(r.day)!.set(r.agent, r)
  }
  const totalOf = (day: string) => [...(byDay.get(day)?.values() ?? [])].reduce((a, r) => a + r.cost, 0)
  const max = niceMax(Math.max(...days.map(totalOf)))
  const y = (v: number) => pad.top + plotH - (v / max) * plotH
  const slot = plotW / days.length
  const barW = Math.max(3, Math.min(26, slot * 0.6))
  const gap = 2

  const host = h("div", { class: "chart" })
  const tip = h("div", { class: "chart__tip", hidden: true })
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Daily cost per agent. The table below lists the totals." })

  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i
    chart.append(
      svg("line", { class: i === 0 ? "chart__base" : "chart__grid", x1: pad.left, x2: W - pad.right, y1: y(v), y2: y(v) }),
      svg("text", { class: "chart__axis", x: pad.left - 10, y: y(v) + 4, "text-anchor": "end" }, v ? `$${v % 1 ? v.toFixed(2) : v}` : "$0"),
    )
  }

  const labelEvery = Math.ceil(days.length / 8)
  days.forEach((day, i) => {
    const cx = pad.left + slot * i + slot / 2
    const x = cx - barW / 2
    let base = pad.top + plotH
    const present = agents.filter((a) => (byDay.get(day)?.get(a)?.cost ?? 0) > 0)
    present.forEach((agent, j) => {
      const cost = byDay.get(day)!.get(agent)!.cost
      const height = (cost / max) * plotH
      const top = base - height
      const drawn = Math.max(1.5, height - (j > 0 ? gap : 0))
      const r = j === present.length - 1 ? Math.min(3, barW / 2, drawn) : 0
      const bottom = top + drawn
      const d = r
        ? `M${x},${bottom} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${bottom} Z`
        : `M${x},${bottom} V${top} H${x + barW} V${bottom} Z`
      chart.append(svg("path", { class: "chart__bar", d, fill: agentColor(agent) }))
      base = top
    })
    if (i % labelEvery === (days.length - 1) % labelEvery) chart.append(svg("text", { class: "chart__axis", x: cx, y: H - 8, "text-anchor": "middle" }, dayLabel(day)))
    const hit = svg("rect", { class: "chart__hit", x: pad.left + slot * i, y: pad.top, width: slot, height: plotH })
    hit.addEventListener("mouseenter", () => {
      const items = agents.map((a) => byDay.get(day)?.get(a)).filter((r): r is DailyCost => Boolean(r))
      tip.replaceChildren()
      append(tip, [
        h("p", { class: "chart__tip-title" }, dayLabel(day)),
        items.length
          ? items.map((r) => h("p", { class: "chart__tip-row" }, agentTag(r.agent), h("span", { class: "mono" }, `${money(r.cost)} · ${plural(r.runs, "run")}`)))
          : h("p", { class: "muted" }, "No runs"),
        items.length > 1 ? h("p", { class: "chart__tip-row chart__tip-total" }, h("span", {}, "Total"), h("span", { class: "mono" }, money(totalOf(day)))) : null,
      ])
      tip.hidden = false
      const rect = host.getBoundingClientRect()
      const px = (cx / W) * rect.width
      tip.style.left = `${Math.max(0, px > rect.width - 220 ? px - tip.offsetWidth - 14 : px + 14)}px`
    })
    hit.addEventListener("mouseleave", () => (tip.hidden = true))
    chart.append(hit)
  })
  host.append(chart, tip)
  return host
}

type Repeat = "daily" | "weekdays" | "weekends" | "days" | "hourly" | "cron"
type ScheduleTime = { repeat: Repeat; days: number[]; time: string; minute: number; cron: string }
type ScheduleOptions = { channels: { id: string; name: string }[]; people: SlackPerson[]; commands: { name: string; description?: string; agent?: string }[]; timezone: string }
type SchedulePreview = { when?: string; next: number[]; cronError?: string; agent?: string; repo?: string; textError?: string }

const REPEATS: { value: Repeat; icon: string; tone: string; title: string; sub: string }[] = [
  { value: "daily", icon: "repeat", tone: "blue", title: "Every day", sub: "Seven days a week" },
  { value: "weekdays", icon: "briefcase", tone: "indigo", title: "Weekdays", sub: "Monday to Friday" },
  { value: "weekends", icon: "sun", tone: "amber", title: "Weekends", sub: "Saturday and Sunday" },
  { value: "days", icon: "calendarCheck", tone: "green", title: "Some days", sub: "Pick the days" },
  { value: "hourly", icon: "clock", tone: "purple", title: "Every hour", sub: "Around the clock" },
  { value: "cron", icon: "code", tone: "muted", title: "Cron", sub: "Write it yourself" },
]

const WEEK: [number, string, string][] = [
  [1, "Mon", "Monday"],
  [2, "Tue", "Tuesday"],
  [3, "Wed", "Wednesday"],
  [4, "Thu", "Thursday"],
  [5, "Fri", "Friday"],
  [6, "Sat", "Saturday"],
  [0, "Sun", "Sunday"],
]

const QUICK_TIMES = ["09:00", "10:00", "13:00", "17:30"]

function cronDayList(field: string): number[] | undefined {
  if (field === "*") return [0, 1, 2, 3, 4, 5, 6]
  const days = new Set<number>()
  for (const part of field.split(",")) {
    const range = part.match(/^(\d)(?:-(\d))?$/)
    if (!range) return undefined
    for (let d = Number(range[1]); d <= Number(range[2] ?? range[1]); d++) days.add(d % 7)
  }
  return [...days].sort((a, b) => a - b)
}

function readCron(cron: string): ScheduleTime {
  const base: ScheduleTime = { repeat: "weekdays", days: [1, 2, 3, 4, 5], time: "09:00", minute: 0, cron }
  const hourly = cron.match(/^(\d{1,2}) \* \* \* \*$/)
  if (hourly) return { ...base, repeat: "hourly", minute: Number(hourly[1]) }
  const timed = cron.match(/^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/)
  const days = timed ? cronDayList(timed[3]!) : undefined
  if (!timed || !days?.length) return { ...base, repeat: "cron" }
  const time = `${timed[2]!.padStart(2, "0")}:${timed[1]!.padStart(2, "0")}`
  const key = days.join(",")
  const repeat: Repeat = key === "0,1,2,3,4,5,6" ? "daily" : key === "1,2,3,4,5" ? "weekdays" : key === "0,6" ? "weekends" : "days"
  return { ...base, repeat, days, time }
}

function writeCron(t: ScheduleTime): string {
  if (t.repeat === "cron") return t.cron.trim()
  if (t.repeat === "hourly") return `${t.minute} * * * *`
  const [hour = "9", minute = "0"] = t.time.split(":")
  const days = t.repeat === "daily" ? "*" : t.repeat === "weekdays" ? "1-5" : t.repeat === "weekends" ? "0,6" : [...t.days].sort((a, b) => a - b).join(",")
  return days ? `${Number(minute)} ${Number(hour)} * * ${days}` : ""
}

function scheduleTarget(s: Schedule): { icon: string; title: Child; detail: string } {
  if (!s.targets.length) return { icon: "hash", title: s.channelName, detail: "Answers in a thread" }
  const people = s.targets.map((id, i) => ({ name: s.targetNames[i] ?? id, image: s.images?.[id] }))
  return {
    icon: "team",
    title: h("span", { class: "schedule-people" }, avatarStack(people), h("span", {}, s.targetNames.join(", "))),
    detail: s.targets.length === 1 ? "In their DM" : "Each in their own DM",
  }
}

async function schedulesPage(): Promise<HTMLElement> {
  const schedules = await api<Schedule[]>("/api/schedules")
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn()
      toast(done)
      await show()
    } catch (err) {
      if (!(err instanceof SignedOut)) toast(message(err), "bad")
    }
  }
  const remove = async (s: Schedule) => {
    if (await confirmDialog(`Delete “${s.when}”?`, `“${s.text}” stops running. This cannot be undone.`, "Delete schedule", true))
      await act(() => api(`/api/schedules/${s.id}`, { method: "DELETE" }), "Schedule deleted")
  }
  const arrow = () => h("span", { class: "flow-arrow", "aria-hidden": "true" }, icon("arrow", 16))

  const cards = schedules
    .sort((a, b) => (a.paused ? 1 : 0) - (b.paused ? 1 : 0) || (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0))
    .map((s) => {
      const target = scheduleTarget(s)
      const sw = h("input", {
        type: "checkbox",
        role: "switch",
        checked: !s.paused,
        "aria-label": `${s.when} on`,
        onchange: () => void act(() => api(`/api/schedules/${s.id}/pause`, { method: "POST", json: { paused: !s.paused } }), s.paused ? "Schedule resumed" : "Schedule paused"),
      })
      const repeat = REPEATS.find((r) => r.value === readCron(s.cron).repeat)!
      return h(
        "article",
        { class: `hook-card${s.paused ? " is-paused" : ""}` },
        h(
          "header",
          { class: "hook-card__head" },
          h("label", { class: "switch", title: s.paused ? "Paused: turn on to resume" : "On: turn off to pause" }, sw, h("span", { class: "switch__track" })),
          h("h3", { class: "hook-card__name" }, s.when),
          s.paused ? h("span", { class: "pill" }, "Paused") : null,
          h(
            "p",
            { class: "hook-card__stats" },
            icon("play", 13),
            s.lastRunAt ? h("span", {}, `Ran ${relative(s.lastRunAt)}`) : h("span", { class: "muted" }, "Not run yet"),
          ),
          h(
            "div",
            { class: "hook-card__actions" },
            button("Run now", { small: true, icon: "play", title: "Run it once now, without changing the schedule", onClick: () => void act(() => api(`/api/schedules/${s.id}/run`, { method: "POST", json: {} }), "Started: watch the thread in Slack") }),
            button("Edit", { small: true, icon: "edit", onClick: () => void scheduleDrawer(s) }),
            iconButton("trash", `Delete ${s.when}`, () => void remove(s)),
          ),
        ),
        h(
          "div",
          { class: "hook-flow" },
          flowStep(iconBadge(repeat.icon, repeat.tone, 18), "When", s.when, s.paused ? "Paused" : s.nextRunAt ? `Next ${dateTime(s.nextRunAt)} · ${relative(s.nextRunAt)}` : null),
          arrow(),
          flowStep(marked(iconBadge(target.icon, "slack", 18), brand("slack", 11)), "Posts to", target.title, target.detail),
          arrow(),
          flowStep(
            iconBadge("sparkle", "accent", 18),
            "Runs",
            h("span", { class: "mono clamp", title: s.text }, s.text),
            h("span", { class: "schedule-run" }, agentTag(s.agent), s.repo ? h("span", { class: "mono" }, s.repo) : null, h("span", { class: "schedule-by" }, "by", s.createdBy === "admin" ? h("span", {}, "admin") : [avatar(s.createdByName, s.images?.[s.createdBy], "xs"), h("span", {}, s.createdByName)])),
          ),
        ),
      )
    })

  return h(
    "div",
    {},
    pageHead("Schedules", `Messages NucBot runs at set times, as if someone sent them. Times in ${state.timezone}.`, [
      ...transferButtons("schedules", "schedule"),
      button("New schedule", { kind: "primary", icon: "plus", onClick: () => void scheduleDrawer() }),
    ]),
    cards.length
      ? h("div", { class: "hook-cards" }, cards)
      : panel(
          null,
          {},
          h(
            "div",
            { class: "empty" },
            h("p", { class: "empty__title" }, "No schedules yet"),
            h("p", { class: "empty__note" }, "Run /standup every weekday morning, release notes on Fridays, anything you would ask NucBot for."),
            button("New schedule", { kind: "primary", icon: "plus", onClick: () => void scheduleDrawer() }),
          ),
        ),
  )
}

async function scheduleDrawer(existing?: Schedule) {
  let options: ScheduleOptions
  try {
    options = await api<ScheduleOptions>("/api/schedules/options")
  } catch (err) {
    if (!(err instanceof SignedOut)) toast(message(err), "bad")
    return
  }
  const time = readCron(existing?.cron ?? "0 9 * * 1-5")
  let mode: "channel" | "people" = existing?.targets.length ? "people" : "channel"
  let channelId = existing && !existing.targets.length ? existing.channel : (options.channels[0]?.id ?? "")
  if (channelId && !options.channels.some((c) => c.id === channelId)) options.channels.unshift({ id: channelId, name: existing?.channelName ?? channelId })
  const picked = new Set(existing?.targets ?? [])

  const repeatButtons = REPEATS.map((r) =>
    h(
      "button",
      { type: "button", role: "radio", class: "event-opt", "aria-checked": String(r.value === time.repeat), onclick: () => pickRepeat(r.value) },
      iconBadge(r.icon, r.tone, 15),
      h("span", { class: "event-opt__text" }, h("span", {}, r.title), h("span", { class: "event-opt__sub" }, r.sub)),
    ),
  )
  const dayButtons = WEEK.map(([day, short, long]) =>
    h(
      "button",
      {
        type: "button",
        class: "day-toggle",
        "aria-pressed": String(time.days.includes(day)),
        "aria-label": long,
        title: long,
        onclick: (e: MouseEvent) => {
          time.days = time.days.includes(day) ? time.days.filter((d) => d !== day) : [...time.days, day]
          ;(e.currentTarget as HTMLElement).setAttribute("aria-pressed", String(time.days.includes(day)))
          update()
        },
      },
      short,
    ),
  )
  const clock = h("input", { class: "input input--time", type: "time", value: time.time, required: true }) as HTMLInputElement
  clock.addEventListener("input", () => {
    if (!clock.value) return
    time.time = clock.value
    renderQuick()
    update()
  })
  const quick = h("div", { class: "chips" })
  const renderQuick = () =>
    quick.replaceChildren(
      ...QUICK_TIMES.map((t) =>
        h(
          "button",
          {
            type: "button",
            class: `chip chip--var${t === time.time ? " is-on" : ""}`,
            onclick: () => {
              time.time = t
              clock.value = t
              renderQuick()
              update()
            },
          },
          t,
        ),
      ),
    )
  const minute = h(
    "select",
    { class: "input input--short", onchange: (e: Event) => ((time.minute = Number((e.target as HTMLSelectElement).value)), update()) },
    [0, 15, 30, 45].concat([0, 15, 30, 45].includes(time.minute) ? [] : [time.minute]).map((m) => h("option", { value: m, selected: m === time.minute }, `:${String(m).padStart(2, "0")}`)),
  ) as HTMLSelectElement
  const cron = h("input", { class: "input mono", type: "text", value: time.repeat === "cron" ? time.cron : writeCron(time), placeholder: "0 9 * * 1-5", autocomplete: "off", spellcheck: false }) as HTMLInputElement
  cron.addEventListener("input", () => {
    time.cron = cron.value
    update()
  })

  const daysField = h("div", { class: "field" }, h("p", { class: "field__label" }, "Days"), h("div", { class: "day-toggles", role: "group", "aria-label": "Days" }, dayButtons))
  const timeField = h("div", { class: "field" }, h("label", { class: "field__label", for: "schedule-time" }, "Time"), h("div", { class: "time-row" }, (clock.id = "schedule-time", clock), quick))
  const minuteField = field("At minute", minute, "Runs once an hour, at this minute past the hour.")
  const cronField = field("Cron expression", cron, h("span", {}, "minute · hour · day of month · month · day of week. ", h("span", { class: "mono" }, "0 9 * * 1-5"), " is weekdays at 09:00. At most every 15 minutes."))

  const whenTitle = h("p", { class: "schedule-preview__title" })
  const whenNext = h("p", { class: "schedule-preview__next" })
  const whenBox = h("div", { class: "schedule-preview" }, iconBadge("clock", "accent", 16), h("div", {}, whenTitle, whenNext))

  const channel = h(
    "select",
    { class: "input", onchange: (e: Event) => ((channelId = (e.target as HTMLSelectElement).value), update()) },
    options.channels.length ? options.channels.map((c) => h("option", { value: c.id, selected: c.id === channelId }, c.name)) : h("option", { value: "" }, "NucBot is in no channel yet"),
  ) as HTMLSelectElement
  const channelField = field("Channel", channel, options.channels.length ? "Only channels NucBot is in. Invite it with /invite @nucbot to add one." : "Invite NucBot to a channel with /invite @nucbot first.")

  const search = h("input", { class: "input", type: "search", placeholder: "Search people", autocomplete: "off" }) as HTMLInputElement
  const peopleBox = h("div", { class: "checks" })
  const pickedNote = h("p", { class: "field__hint" })
  const renderPeople = () => {
    const q = search.value.trim().toLocaleLowerCase("tr")
    const shown = options.people.filter((p) => picked.has(p.id) || !q || `${p.name} ${p.realName} ${p.email ?? ""}`.toLocaleLowerCase("tr").includes(q))
    peopleBox.replaceChildren(
      ...(shown.length
        ? shown.map((p) =>
            h(
              "label",
              { class: "check" },
              h("input", {
                type: "checkbox",
                checked: picked.has(p.id),
                onchange: (e: Event) => {
                  if ((e.target as HTMLInputElement).checked) picked.add(p.id)
                  else picked.delete(p.id)
                  renderPicked()
                },
              }),
              avatar(p.realName || p.name, p.image, "xs"),
              h("span", {}, p.name),
            ),
          )
        : [h("p", { class: "muted" }, options.people.length ? "Nobody matches." : "Could not load people from Slack.")]),
    )
  }
  const renderPicked = () => (pickedNote.textContent = picked.size ? `${plural(picked.size, "person")} picked: each gets the answer in their own DM.` : "Pick at least one person.")
  search.addEventListener("input", renderPeople)
  const peopleField = h("div", { class: "field" }, h("p", { class: "field__label" }, "People"), search, peopleBox, pickedNote)

  const text = h("input", { class: "input mono", type: "text", value: existing?.text ?? "", placeholder: "/standup", autocomplete: "off", spellcheck: false }) as HTMLInputElement
  text.addEventListener("input", () => update())
  const commandChips = h(
    "div",
    { class: "chips" },
    options.commands.map((c) =>
      h(
        "button",
        {
          type: "button",
          class: "chip chip--var",
          title: c.description ?? "",
          onclick: () => {
            text.value = `/${c.name} `
            text.focus()
            update()
          },
        },
        `/${c.name}`,
      ),
    ),
  )
  const runLine = h("div", { class: "schedule-agent" })

  const step = (n: number, title: string, sub: string, ...content: Child[]) =>
    h(
      "section",
      { class: "hook-step" },
      h("header", { class: "hook-step__head" }, h("span", { class: "hook-step__num" }, String(n)), h("div", {}, h("h3", { class: "hook-step__title" }, title), h("p", { class: "hook-step__sub" }, sub))),
      h("div", { class: "hook-step__body" }, content),
    )

  const error = h("p", { class: "form-error", role: "alert", hidden: true })
  const body = h(
    "div",
    { class: "hook-form" },
    step(1, "When", `How often it runs. Times are in ${options.timezone}.`, h("div", { class: "picker__grid picker__grid--3", role: "radiogroup", "aria-label": "How often" }, repeatButtons), daysField, timeField, minuteField, cronField, whenBox),
    step(
      2,
      "Where",
      "Who sees the answer.",
      choiceCards<"channel" | "people">(
        [
          { value: "channel", mark: marked(iconBadge("hash", "slack", 18), brand("slack", 11)), title: "A channel", sub: "Everyone in it sees the answer" },
          { value: "people", mark: marked(iconBadge("team", "slack", 18), brand("slack", 11)), title: "People’s DMs", sub: "Each person gets their own copy" },
        ],
        mode,
        (v) => {
          mode = v
          renderMode()
          update()
        },
        "Post to",
      ),
      channelField,
      peopleField,
    ),
    step(
      3,
      "What",
      "The message NucBot runs, as if someone sent it.",
      h("div", { class: "field" }, h("label", { class: "field__label", for: "schedule-text" }, "Message"), (text.id = "schedule-text", text), h("p", { class: "field__hint" }, "A command, or a message to an agent such as docs sum up this week’s changes. Add owner/repo to work in a repository. The coder cannot be scheduled."), commandChips),
      runLine,
    ),
    error,
  )

  const renderMode = () => {
    channelField.hidden = mode !== "channel"
    peopleField.hidden = mode !== "people"
  }
  const renderTime = () => {
    repeatButtons.forEach((b, i) => b.setAttribute("aria-checked", String(REPEATS[i]!.value === time.repeat)))
    daysField.hidden = time.repeat !== "days"
    timeField.hidden = time.repeat === "hourly" || time.repeat === "cron"
    minuteField.hidden = time.repeat !== "hourly"
    cronField.hidden = time.repeat !== "cron"
  }
  const pickRepeat = (repeat: Repeat) => {
    if (repeat === "cron" && time.repeat !== "cron") cron.value = time.cron = writeCron(time) || time.cron
    if (repeat === "days" && !time.days.length) time.days = [1]
    time.repeat = repeat
    renderTime()
    update()
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let seq = 0
  const update = () => {
    clearTimeout(timer)
    timer = setTimeout(async () => {
      const mine = ++seq
      const cronValue = writeCron(time)
      const res = await api<SchedulePreview>("/api/schedules/preview", { method: "POST", json: { cron: cronValue, text: text.value, channel: mode === "channel" ? channelId : "" } }).catch(() => undefined)
      if (!res || mine !== seq) return
      const noDays = time.repeat === "days" && !time.days.length
      whenBox.classList.toggle("is-bad", Boolean(res.cronError) || noDays)
      whenTitle.textContent = noDays ? "Pick at least one day" : (res.cronError ?? res.when ?? "")
      whenNext.textContent = res.next.length ? `Next: ${res.next.map((t) => dateTime(t)).join("  ·  ")}` : ""
      whenNext.hidden = !res.next.length
      runLine.replaceChildren()
      if (!text.value.trim()) runLine.append(h("span", { class: "muted" }, "Write a message, or pick a command above."))
      else if (res.textError) runLine.append(h("span", { class: "schedule-agent__bad" }, icon("close", 14), res.textError))
      else if (res.agent) append(runLine, [h("span", { class: "muted" }, "Runs with"), agentTag(res.agent), res.repo ? [h("span", { class: "muted" }, "in"), h("span", { class: "mono" }, res.repo)] : null])
    }, 180)
  }

  const submit = async () => {
    const payload = { cron: writeCron(time), text: text.value, channel: mode === "channel" ? channelId : "", targets: mode === "people" ? [...picked] : [] }
    try {
      if (existing) await api(`/api/schedules/${existing.id}`, { method: "PUT", json: payload })
      else await api("/api/schedules", { method: "POST", json: payload })
      d.close()
      toast(existing ? "Schedule saved" : "Schedule added")
      await show()
    } catch (err) {
      if (err instanceof SignedOut) return
      error.textContent = message(err)
      error.hidden = false
      error.scrollIntoView({ behavior: "smooth", block: "center" })
    }
  }

  renderQuick()
  renderPeople()
  renderPicked()
  renderMode()
  renderTime()
  update()
  const d = drawer(
    existing ? "Edit schedule" : "New schedule",
    existing ? `Changes apply from the next run. It keeps its history${existing.paused ? " and stays paused" : ""}.` : "NucBot runs the message at the times you pick and answers in a thread.",
    body,
    h("div", { class: "drawer__actions" }, button("Cancel", { onClick: () => d.close() }), button(existing ? "Save changes" : "Add schedule", { kind: "primary", onClick: () => void submit() })),
  )
  d.el.classList.add("drawer--hook")
}

function initials(name: string): string {
  const parts = name.replace(/^@/, "").split(/[\s._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toLocaleUpperCase("tr")
}

function avatar(name: string, image?: string, size?: "xs" | "sm"): HTMLElement {
  const el = h("span", { class: `avatar${size ? ` avatar--${size}` : ""}`, "aria-hidden": "true" })
  const letters = () => el.replaceChildren(initials(name))
  if (!image) {
    letters()
    return el
  }
  const img = h("img", { src: image, alt: "", loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" }) as HTMLImageElement
  img.addEventListener("error", letters, { once: true })
  el.classList.add("avatar--photo")
  el.append(img)
  return el
}

function avatarStack(people: { name: string; image?: string }[], max = 4): HTMLElement {
  const shown = people.slice(0, max)
  return h(
    "span",
    { class: "avatar-stack" },
    shown.map((p) => avatar(p.name, p.image, "sm")),
    people.length > max ? h("span", { class: "avatar avatar--sm avatar--more" }, `+${people.length - max}`) : null,
  )
}

function person(p: SlackPerson): HTMLElement {
  return h(
    "div",
    { class: "person" },
    avatar(p.realName || p.name, p.image),
    h("div", { class: "person__text" }, h("p", { class: "strong" }, p.name), h("p", { class: "sub" }, [p.realName, p.email].filter(Boolean).join(" · ") || "No name or email in Slack")),
  )
}

async function teamPage(): Promise<HTMLElement> {
  let data = await api<TeamData>("/api/team")
  let query = ""
  let onlyOpen = false
  const linksHost = h("div", {})
  const accessHost = h("div", {})
  const userById = (id: string) => data.linearUsers.find((u) => u.id === id)
  const matches = (p: SlackPerson) => !query || `${p.name} ${p.realName} ${p.email ?? ""} ${data.links[p.id]?.name ?? ""}`.toLocaleLowerCase("tr").includes(query)

  const saveLinks = async (links: Record<string, string | null>, done: string) => {
    try {
      const res = await api<{ links: Record<string, Link> }>("/api/team/links", { method: "PUT", json: { links } })
      data.links = res.links
      for (const id of Object.keys(links)) delete data.suggestions[id]
      toast(done)
    } catch (err) {
      if (!(err instanceof SignedOut)) toast(message(err), "bad")
    }
    renderLinks()
  }

  const saveAccess = async (agent: string, access: Access) => {
    try {
      const res = await api<{ access: Access }>(`/api/team/access/${encodeURIComponent(agent)}`, { method: "PUT", json: access })
      data.access[agent] = res.access
    } catch (err) {
      if (!(err instanceof SignedOut)) toast(message(err), "bad")
    }
    renderAccess()
  }

  const renderLinks = () => {
    const linkedTo = new Map(Object.entries(data.links).map(([slack, l]) => [l.id, slack]))
    const nameOf = (slack: string) => data.people.find((p) => p.id === slack)?.name ?? slack
    const rows = data.people.filter((p) => matches(p) && (!onlyOpen || !data.links[p.id])).map((p) => {
      const link = data.links[p.id]
      const suggested = !link && data.suggestions[p.id] ? userById(data.suggestions[p.id]!) : undefined
      const select = h(
        "select",
        {
          class: "input input--sm",
          "aria-label": `Linear user for ${p.name}`,
          onchange: (e: Event) => {
            const value = (e.target as HTMLSelectElement).value
            const user = userById(value)
            void saveLinks({ [p.id]: value || null }, user ? `${p.name} is now ${user.name} in Linear` : `${p.name} is no longer linked`)
          },
        },
        h("option", { value: "" }, "Not linked"),
        data.linearUsers
          .filter((u) => u.active || u.id === link?.id)
          .map((u) => {
            const owner = linkedTo.get(u.id)
            const taken = owner && owner !== p.id
            return h("option", { value: u.id, selected: u.id === link?.id, disabled: taken }, `${u.name}${u.guest ? " (guest)" : ""}${taken ? ` · ${nameOf(owner!)}` : ""}`)
          }),
      )
      return h(
        "tr",
        {},
        h("td", {}, person(p)),
        h("td", { class: "cell-select" }, select, link ? h("div", { class: "sub" }, link.email) : null),
        h(
          "td",
          { class: "cell-actions" },
          link
            ? badge("Linked", "accent")
            : suggested
              ? button(`Link to ${suggested.name}`, { small: true, icon: "link", onClick: () => void saveLinks({ [p.id]: suggested.id }, `${p.name} is now ${suggested.name} in Linear`) })
              : h("span", { class: "muted" }, "Not linked"),
        ),
      )
    })
    const unlinkedLinear = data.linearUsers.filter((u) => u.active && !u.guest && !linkedTo.has(u.id))
    const linked = Object.keys(data.links).length
    linksHost.replaceChildren(
      ...[
        h(
          "div",
          { class: "panel-bar" },
          h("p", { class: "muted" }, `${linked} of ${data.people.length} linked`),
          segmented(
            [
              ["all", "Everyone"],
              ["open", "Not linked"],
            ],
            onlyOpen ? "open" : "all",
            (v) => {
              onlyOpen = v === "open"
              renderLinks()
            },
            "Show",
            true,
          ),
        ),
        rows.length ? table(["Slack", "Linear", ""], rows) : empty("Nobody matches", query ? "Try another name." : "Everyone is linked."),
        unlinkedLinear.length
          ? h("p", { class: "panel-foot" }, h("span", { class: "muted" }, "In Linear but not linked: "), unlinkedLinear.map((u) => u.name).join(", "))
          : null,
      ].filter(Boolean) as HTMLElement[],
    )
    const count = Object.keys(data.suggestions).length
    linkAll.hidden = !count
    linkAll.lastChild!.textContent = `Link ${count} suggested`
  }

  const renderAccess = () => {
    const people = data.people.filter(matches)
    const head = h(
      "tr",
      {},
      h("th", {}, "Person"),
      data.agents.map((a) => {
        const access = data.access[a.id]!
        const count = access.everyone ? data.people.length : access.users.filter((u) => data.people.some((p) => p.id === u)).length
        return h(
          "th",
          { class: "col-agent" },
          h("div", { class: "col-agent__head" }, agentTag(a.id), h("span", { class: `col-agent__count${!access.everyone && !count ? " is-warn" : ""}` }, access.everyone ? "Everyone" : count ? plural(count, "person") : "Nobody")),
          segmented(
            [
              ["everyone", "Everyone"],
              ["chosen", "Chosen"],
            ],
            access.everyone ? "everyone" : "chosen",
            (v) =>
              void saveAccess(a.id, {
                everyone: v === "everyone",
                users: v === "chosen" && !access.users.length ? data.people.map((p) => p.id) : access.users,
              }),
            `Who may use ${a.name}`,
            true,
          ),
        )
      }),
    )
    const rows = people.map((p) =>
      h(
        "tr",
        {},
        h("td", {}, person(p)),
        data.agents.map((a) => {
          const access = data.access[a.id]!
          const on = access.everyone || access.users.includes(p.id)
          return h(
            "td",
            { class: "col-agent" },
            h(
              "label",
              { class: `toggle${access.everyone ? " is-locked" : ""}`, title: access.everyone ? `Everyone may use ${a.name}` : undefined },
              h("input", {
                type: "checkbox",
                checked: on,
                disabled: access.everyone,
                "aria-label": `${p.name} may use ${a.name}`,
                onchange: (e: Event) => {
                  const checked = (e.target as HTMLInputElement).checked
                  const users = checked ? [...access.users, p.id] : access.users.filter((u) => u !== p.id)
                  void saveAccess(a.id, { everyone: false, users })
                },
              }),
              h("span", { class: "toggle__box" }, icon("check", 12)),
            ),
          )
        }),
      ),
    )
    accessHost.replaceChildren(
      h("div", { class: "table-wrap" }, h("table", { class: "table table--access" }, h("thead", {}, head), h("tbody", {}, rows))),
      people.length ? h("span") : empty("Nobody matches", "Try another name."),
    )
  }

  const linkAll = button("Link suggested", {
    kind: "primary",
    small: true,
    icon: "link",
    onClick: () => void saveLinks(Object.fromEntries(Object.entries(data.suggestions)), `Linked ${plural(Object.keys(data.suggestions).length, "person")}`),
  })
  const search = h(
    "label",
    { class: "search" },
    icon("search", 15),
    h("input", {
      class: "search__input",
      type: "search",
      placeholder: "Find a person",
      "aria-label": "Find a person",
      oninput: (e: Event) => {
        query = (e.target as HTMLInputElement).value.toLocaleLowerCase("tr").trim()
        renderLinks()
        renderAccess()
      },
    }),
  )

  renderLinks()
  renderAccess()
  return h(
    "div",
    {},
    pageHead("Team", "Who is who in Slack and Linear, and who may use which agent.", search),
    data.linearError ? h("div", { class: "notice notice--warn" }, h("span", { class: "status__dot status__dot--warn" }), h("p", {}, `Could not load Linear users: ${data.linearError}`)) : null,
    !data.linearUsers.length && !data.linearError ? h("div", { class: "notice" }, h("p", {}, "Set LINEAR_API_KEY on the server to list Linear users here.")) : null,
    panel(
      "Slack and Linear",
      {
        note: data.emails
          ? "Agents use this to know who “me” is and to mention the right person in Slack. Suggestions match by email, then by name."
          : "Agents use this to know who “me” is and to mention the right person in Slack. Slack does not share emails with NucBot yet (add the users:read.email scope), so suggestions match by name only.",
        actions: linkAll,
      },
      linksHost,
    ),
    panel("Who can use which agent", { note: "Takes effect in Slack at once. Someone who may not use an agent gets a reply that says so and lists the agents they can use. Schedules added here in the admin are not limited." }, accessHost),
  )
}

type HookEventInfo = { type: string; label: string; group: string; source: "github" | "linear"; timed?: boolean; filters: string[]; vars: string[]; template: string }
type Hook = {
  id: number
  name: string
  enabled: boolean
  event: string
  filter: { repos: string[]; drafts: boolean; status: string; team: string; hours: number; days: number }
  target: { kind: "issue-thread" | "channel"; channel: string }
  action: { kind: "template" | "agent"; text: string; agent: string }
  createdAt: number
  lastFiredAt?: number
  fired: number
}
type SourceStatus = { enabled: boolean; at?: number; error?: string; note?: string }
type HookLog = { at: number; hookId: number; hook: string; summary: string; result: "posted" | "skipped" | "failed"; detail?: string; channel?: string; channelName?: string; threadUrl?: string }
type IssueThread = { issue: string; channel: string; ts: string; source: "nucbot" | "linear" | "mention"; at: number; channelName?: string; threadUrl?: string }
type HooksData = {
  hooks: Hook[]
  events: HookEventInfo[]
  agents: { id: string; name: string }[]
  channels: { id: string; name: string }[]
  status: { github: SourceStatus; linear: SourceStatus }
  log: HookLog[]
  threads: IssueThread[]
  threadCount: number
}

const VAR_NOTE: Record<string, string> = {
  "pr.link": "PR number and title, linked",
  "pr.title": "PR title",
  "pr.url": "PR address",
  "pr.number": "PR number",
  "pr.repo": "owner/repo",
  "pr.author": "Who opened it (GitHub)",
  "pr.branch": "Branch name",
  "issue.link": "Issue code and title, linked",
  "issue.id": "Issue code, e.g. GRE-123",
  "issue.title": "Issue title",
  "issue.url": "Issue address",
  "issue.status": "Issue status",
  "issue.assignee": "Assignee, mentioned in Slack when linked on the Team page",
  "issue.team": "Linear team key",
  reviewer: "Reviewer",
  actor: "Who did it",
  from: "Previous status",
  to: "New status",
  comment: "Comment text",
  waiting: "How long it has waited",
  author: "Who wrote last in the thread, mentioned in Slack",
  message: "The last message in the thread",
}

const BRANDS: Record<HookEventInfo["source"] | "slack", { viewBox: string; paths: [string, string][] }> = {
  github: {
    viewBox: "0 0 16 16",
    paths: [
      [
        "currentColor",
        "M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z",
      ],
    ],
  },
  linear: {
    viewBox: "0 0 100 100",
    paths: [
      [
        "currentColor",
        "M1.225 61.523c-.222-.949.908-1.546 1.597-.857l36.512 36.512c.689.689.092 1.819-.857 1.597-18.425-4.323-32.93-18.827-37.252-37.252ZM.002 46.889a.99.99 0 0 0 .29.76L52.35 99.709a.99.99 0 0 0 .761.29c2.37-.148 4.694-.46 6.963-.926.764-.157 1.03-1.096.478-1.648L2.576 39.449c-.552-.552-1.491-.286-1.648.478a50.067 50.067 0 0 0-.926 6.962ZM4.211 29.705a.988.988 0 0 0 .208 1.1l64.776 64.776c.29.29.726.374 1.1.208a49.94 49.94 0 0 0 5.185-2.684c.552-.328.637-1.087.183-1.541L8.436 24.337c-.454-.454-1.213-.369-1.541.183a49.94 49.94 0 0 0-2.684 5.185ZM12.659 18.074c-.37-.37-.393-.964-.044-1.354C21.779 6.459 35.111 0 49.952 0 77.593 0 100 22.407 100 50.048c0 14.841-6.459 28.172-16.72 37.338-.39.348-.984.326-1.354-.045L12.659 18.074Z",
      ],
    ],
  },
  slack: {
    viewBox: "0 0 24 24",
    paths: [
      ["#e01e5a", "M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z"],
      ["#36c5f0", "M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z"],
      ["#2eb67d", "M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z"],
      ["#ecb22e", "M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z"],
    ],
  },
}

function brand(name: HookEventInfo["source"] | "slack", size = 16): SVGElement {
  const b = BRANDS[name]
  return svg("svg", { class: `logo logo--${name}`, width: size, height: size, viewBox: b.viewBox, "aria-hidden": "true" }, b.paths.map(([fill, d]) => svg("path", { fill, d })))
}

const EVENT_LOOK: Record<string, [string, string]> = {
  "pr.opened": ["pr", "green"],
  "pr.review_requested": ["eye", "blue"],
  "pr.approved": ["checkCircle", "green"],
  "pr.changes_requested": ["comment", "amber"],
  "pr.merged": ["merge", "purple"],
  "pr.closed": ["prClosed", "red"],
  "ci.failed": ["xCircle", "red"],
  "ci.passed": ["checkCircle", "green"],
  "issue.created": ["issue", "indigo"],
  "issue.status": ["status", "indigo"],
  "issue.assigned": ["userPlus", "indigo"],
  "issue.commented": ["comment", "indigo"],
  "pr.waiting": ["clock", "amber"],
  "issue.idle": ["hourglass", "amber"],
  "thread.stalled": ["threadClock", "amber"],
  "card.quiet": ["hourglass", "amber"],
}

function iconBadge(name: string, tone: string, size = 16): HTMLElement {
  return h("span", { class: `ev-icon ev-icon--${tone}` }, icon(name, size))
}

function eventIcon(type: string, size = 16): HTMLElement {
  const [name, tone] = EVENT_LOOK[type] ?? ["hooks", "muted"]
  return iconBadge(name, tone, size)
}

function marked(main: HTMLElement, corner: SVGElement): HTMLElement {
  return h("span", { class: "mark" }, main, h("span", { class: "mark__corner" }, corner))
}

function hookTrigger(data: HooksData, hook: Hook): { title: string; detail: string } {
  const info = data.events.find((e) => e.type === hook.event)
  let title = info?.label ?? hook.event
  if (hook.event === "issue.status" && hook.filter.status) title = `Issue moves to ${hook.filter.status}`
  if (hook.event === "issue.idle") title = `Issue sits in ${hook.filter.status} for ${plural(hook.filter.days, "day")}`
  if (hook.event === "pr.waiting") title = `Pull request waits ${plural(hook.filter.hours, "hour")} for a review`
  if (hook.event === "card.quiet") title = `Card sits in ${hook.filter.status || "In Progress"} with no activity for ${plural(hook.filter.hours, "working hour")}`
  if (hook.event === "thread.stalled") title = `No branch or PR activity ${plural(hook.filter.hours, "hour")} after a thread message`
  const detail: string[] = []
  if (info?.filters.includes("repos")) detail.push(hook.filter.repos.length ? hook.filter.repos.join(", ") : "Every repository")
  if (info?.filters.includes("team")) detail.push(hook.filter.team ? `Team ${hook.filter.team}` : "Every team")
  if (info?.filters.includes("drafts") && hook.filter.drafts) detail.push("drafts too")
  return { title, detail: detail.join(" · ") }
}

function hookTarget(data: HooksData, hook: Hook): { icon: string; title: string; detail: string } {
  const channel = data.channels.find((c) => c.id === hook.target.channel)?.name ?? hook.target.channel
  if (hook.target.kind === "channel") return { icon: "hash", title: channel, detail: "A new message in the channel" }
  return { icon: "thread", title: "The issue’s thread", detail: hook.target.channel ? `No thread yet: ${channel}` : "No thread yet: skipped" }
}

function flowStep(mark: Child, label: string, title: Child, detail?: Child): HTMLElement {
  return h(
    "div",
    { class: "flow-step" },
    h("div", { class: "flow-step__mark" }, mark),
    h("div", { class: "flow-step__body" }, h("p", { class: "flow-step__label" }, label), h("div", { class: "flow-step__title" }, title), detail ? h("p", { class: "flow-step__detail" }, detail) : null),
  )
}

function sourceLine(name: string, mark: SVGElement, status: SourceStatus): HTMLElement {
  const tone = !status.enabled ? "off" : status.error ? "bad" : "good"
  const text = !status.enabled
    ? status.note ?? "Not set up"
    : status.error
      ? status.error
      : `${status.note ? `Watching ${status.note}` : "Watching"}${status.at ? ` · checked ${relative(status.at)}` : " · starting"}`
  return sourceCard(name, mark, tone, text)
}

function sourceCard(name: string, mark: SVGElement, tone: "good" | "bad" | "off", text: string): HTMLElement {
  return h(
    "div",
    { class: `source source--${tone}` },
    h("span", { class: "source__mark" }, mark),
    h("div", {}, h("p", { class: "source__name" }, name, h("span", { class: "source__dot", title: tone === "good" ? "Working" : tone === "bad" ? "Failing" : "Off" })), h("p", { class: "source__text" }, text)),
  )
}

function hookRecipes(data: HooksData): [string, Partial<Hook>][] {
  return [
    ["Pull request opened → issue thread", { event: "pr.opened", action: { kind: "template", text: ":nucbot-walk-in: {pr.author} opened {pr.link} in {pr.repo}.", agent: "" } }],
    ["Checks failed → issue thread", { event: "ci.failed", action: { kind: "template", text: ":nucbot-this-is-fine: Checks failed on {pr.link}. {issue.assignee}, can you take a look?", agent: "" } }],
    ["Pull request merged → issue thread", { event: "pr.merged", action: { kind: "template", text: ":nucbot-heart-merge: {actor} merged {pr.link}.", agent: "" } }],
    ["Waiting a day for review → channel", { event: "pr.waiting", target: { kind: "channel", channel: data.channels[0]?.id ?? "" }, action: { kind: "template", text: ":nucbot-loading-think: {pr.link} has waited {waiting} for a review.", agent: "" } }],
    ["Thread quiet on GitHub → nudge", { event: "thread.stalled", action: { kind: "template", text: ":nucbot-attention-alert: Nothing has moved on {issue.id}'s branch or pull request in the {waiting} since the last message here. {issue.assignee}, is this still on your list?", agent: "" } }],
  ]
}

function recipeList(data: HooksData, pick: (name: string, preset: Partial<Hook>) => void): HTMLElement {
  return h(
    "div",
    { class: "recipes" },
    hookRecipes(data).map(([name, preset]) => h("button", { type: "button", class: "recipe", onclick: () => pick(name, preset) }, eventIcon(preset.event ?? "", 15), h("span", {}, name))),
  )
}

type EmojiView = { url?: string; char?: string }

type EmojiInfo = { emoji: Record<string, EmojiView>; unknown: string[] }

function emojiText(text: string, info: EmojiInfo): Child[] {
  return text.split(/(:[a-z0-9_+'-]+:)/g).map((part) => {
    const name = /^:([a-z0-9_+'-]+):$/.exec(part)?.[1]
    if (!name) return part
    const view = info.emoji[name]
    if (view?.url) return h("img", { class: "slack-emoji", src: view.url, alt: part, title: part })
    if (view?.char) return h("span", { title: part }, view.char)
    if (info.unknown.includes(name)) return h("span", { class: "slack-emoji--unknown", title: "Slack has no emoji with this name" }, part)
    return part
  })
}

function slackText(text: string, info: EmojiInfo = { emoji: {}, unknown: [] }): Child[] {
  const out: Child[] = []
  let last = 0
  for (const m of text.matchAll(/<([^>|]+)(?:\|([^>]+))?>/g)) {
    out.push(emojiText(text.slice(last, m.index), info))
    const [, target, label] = m
    if (target!.startsWith("@")) out.push(h("span", { class: "mention" }, `@${target!.slice(1)}`))
    else out.push(h("span", { class: "slack-link" }, emojiText(label ?? target!, info)))
    last = m.index! + m[0].length
  }
  out.push(emojiText(text.slice(last), info))
  return out
}

function templateTokens(text: string): Child[] {
  return text.split(/(\{[a-z.]+\})/g).map((part) => (/^\{[a-z.]+\}$/.test(part) ? h("span", { class: "token" }, part.slice(1, -1)) : part))
}

async function hooksPage(): Promise<HTMLElement> {
  const data = await api<HooksData>("/api/hooks")
  const save = async (hook: Hook, patch: Partial<Hook>, done: string) => {
    try {
      await api(`/api/hooks/${hook.id}`, { method: "PUT", json: { ...hook, ...patch } })
      toast(done)
      await show()
    } catch (err) {
      toast(message(err), "bad")
    }
  }
  const remove = async (hook: Hook) => {
    if (!(await confirmDialog(`Delete “${hook.name}”?`, "NucBot stops posting for it. This cannot be undone.", "Delete hook", true))) return
    try {
      await api(`/api/hooks/${hook.id}`, { method: "DELETE" })
      toast("Hook deleted")
      await show()
    } catch (err) {
      toast(message(err), "bad")
    }
  }
  const arrow = () => h("span", { class: "flow-arrow", "aria-hidden": "true" }, icon("arrow", 16))

  const cards = data.hooks
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.id - b.id)
    .map((hook) => {
      const info = data.events.find((e) => e.type === hook.event)
      const trigger = hookTrigger(data, hook)
      const target = hookTarget(data, hook)
      const sw = h("input", { type: "checkbox", role: "switch", checked: hook.enabled, "aria-label": `${hook.name} on`, onchange: () => void save(hook, { enabled: !hook.enabled }, hook.enabled ? "Hook turned off" : "Hook turned on") })
      const messageStep =
        hook.action.kind === "agent"
          ? flowStep(iconBadge("sparkle", "accent", 18), "An agent writes", h("div", { class: "hook-msg" }, agentTag(hook.action.agent)), h("span", { class: "clamp", title: hook.action.text }, hook.action.text))
          : flowStep(iconBadge("text", "muted", 18), "Message", h("div", { class: "hook-text clamp", title: hook.action.text }, templateTokens(hook.action.text)))
      return h(
        "article",
        { class: `hook-card${hook.enabled ? "" : " is-paused"}` },
        h(
          "header",
          { class: "hook-card__head" },
          h("label", { class: "switch" }, sw, h("span", { class: "switch__track" })),
          h("h3", { class: "hook-card__name" }, hook.name),
          hook.enabled ? null : h("span", { class: "pill" }, "Off"),
          h(
            "p",
            { class: "hook-card__stats" },
            icon("send", 13),
            hook.fired ? h("span", {}, `${plural(hook.fired, "post")}`, hook.lastFiredAt ? h("span", { class: "muted" }, ` · last ${relative(hook.lastFiredAt)}`) : null) : h("span", { class: "muted" }, "Not fired yet"),
          ),
          h("div", { class: "hook-card__actions" }, button("Edit", { small: true, icon: "edit", onClick: () => hookDrawer(data, hook) }), iconButton("trash", `Delete ${hook.name}`, () => void remove(hook))),
        ),
        h(
          "div",
          { class: "hook-flow" },
          flowStep(marked(eventIcon(hook.event, 18), brand(info?.source ?? "github", 11)), "When", trigger.title, trigger.detail || null),
          arrow(),
          flowStep(marked(iconBadge(target.icon, "slack", 18), brand("slack", 11)), "Posts to", target.title, target.detail),
          arrow(),
          messageStep,
        ),
      )
    })

  const resultIcon = (l: HookLog) => (l.result === "posted" ? iconBadge("check", "green", 14) : l.result === "skipped" ? iconBadge("minus", "muted", 14) : iconBadge("close", "red", 14))
  const resultText = { posted: "Posted", skipped: "Skipped", failed: "Failed" }

  return h(
    "div",
    {},
    pageHead("Hooks", "Post to Slack when something happens on GitHub or Linear. NucBot checks both every minute.", [...transferButtons("hooks", "hook"), button("New hook", { kind: "primary", icon: "plus", onClick: () => hookDrawer(data) })]),
    h(
      "div",
      { class: "sources" },
      sourceLine("GitHub", brand("github", 20), data.status.github),
      sourceLine("Linear", brand("linear", 20), data.status.linear),
      sourceCard("Slack threads", brand("slack", 20), data.threadCount ? "good" : "off", data.threadCount ? `${plural(data.threadCount, "issue")} with a known thread` : "None yet: invite NucBot to the channel Linear posts in"),
    ),
    cards.length
      ? h("div", { class: "hook-cards" }, cards)
      : panel(
          null,
          {},
          h(
            "div",
            { class: "empty" },
            h("p", { class: "empty__title" }, "No hooks yet"),
            h("p", { class: "empty__note" }, "Start from a recipe, or make your own."),
            recipeList(data, (name, preset) => hookDrawer(data, undefined, { name, ...preset })),
          ),
        ),
    h(
      "div",
      { class: "grid-2 grid-2--wide" },
      panel(
        "Recent activity",
        { note: "The last 50 times a hook matched something." },
        data.log.length
          ? h(
              "ul",
              { class: "list" },
              data.log.map((l) =>
                h(
                  "li",
                  { class: `list__item activity activity--${l.result}` },
                  resultIcon(l),
                  h(
                    "div",
                    { class: "activity__body" },
                    h("div", { class: "activity__head" }, h("span", { class: "strong" }, l.hook), h("span", { class: "sub" }, relative(l.at))),
                    h("p", {}, l.summary),
                    h(
                      "p",
                      { class: "sub activity__where" },
                      h("span", { class: `activity__result activity__result--${l.result}` }, resultText[l.result]),
                      l.result === "posted" && l.channelName ? [" in ", l.threadUrl ? h("a", { class: "link", href: l.threadUrl, target: "_blank", rel: "noreferrer" }, l.channelName) : l.channelName] : null,
                      l.detail ? `: ${l.detail}` : null,
                    ),
                  ),
                ),
              ),
            )
          : empty("Nothing yet", "Matches show up here with a link to where NucBot posted."),
      ),
      panel(
        "Issue threads",
        { note: data.threadCount ? `${plural(data.threadCount, "issue")} with a known Slack thread. NucBot posts under Linear’s post about the issue, or else where it was last mentioned.` : "NucBot posts under Linear’s post about the issue, or else where it was last mentioned." },
        data.threads.length
          ? h(
              "ul",
              { class: "list" },
              data.threads.map((t) =>
                h(
                  "li",
                  { class: "list__item list__item--row thread-row" },
                  h("span", { class: "thread-row__issue" }, brand("linear", 13), h("span", { class: "mono strong" }, t.issue)),
                  h("span", { class: "thread-row__where" }, icon("thread", 14), t.threadUrl ? h("a", { class: "link", href: t.threadUrl, target: "_blank", rel: "noreferrer" }, t.channelName ?? t.channel) : h("span", {}, t.channelName ?? t.channel)),
                  h("span", { class: "sub" }, t.source === "nucbot" ? "NucBot’s post" : t.source === "linear" ? "Linear’s post" : "Mentioned"),
                  h("span", { class: "sub list__end" }, relative(t.at)),
                ),
              ),
            )
          : empty("None yet", "Invite NucBot to the channel where Linear posts issues (/invite @nucbot). It learns each issue’s thread from then on, and looks back 30 days when a hook needs one."),
      ),
    ),
  )
}

function choiceCards<T extends string>(options: { value: T; mark: Child; title: string; sub: string }[], value: T, onChange: (v: T) => void, label: string): HTMLElement {
  const buttons: HTMLElement[] = []
  for (const o of options)
    buttons.push(
      h(
        "button",
        {
          type: "button",
          role: "radio",
          "aria-checked": String(o.value === value),
          class: "choice",
          onclick: () => {
            buttons.forEach((b, i) => b.setAttribute("aria-checked", String(options[i]!.value === o.value)))
            onChange(o.value)
          },
        },
        h("span", { class: "choice__mark" }, o.mark),
        h("span", { class: "choice__text" }, h("span", { class: "choice__title" }, o.title), h("span", { class: "choice__sub" }, o.sub)),
        h("span", { class: "choice__tick", "aria-hidden": "true" }, icon("check", 12)),
      ),
    )
  return h("div", { class: "choices", role: "radiogroup", "aria-label": label }, buttons)
}

function hookDrawer(data: HooksData, existing?: Hook, preset: Partial<Hook> = {}) {
  const firstEvent = data.events[0]!
  const draft: Hook = structuredClone(
    existing ?? {
      id: 0,
      name: "",
      enabled: true,
      event: firstEvent.type,
      filter: { repos: [], drafts: false, status: "", team: "", hours: 24, days: 3 },
      target: { kind: "issue-thread", channel: data.channels.find((c) => c.name === "#dev")?.id ?? "" },
      action: { kind: "template", text: firstEvent.template, agent: data.agents[0]?.id ?? "" },
      createdAt: 0,
      fired: 0,
      ...preset,
    },
  ) as Hook
  const info = () => data.events.find((e) => e.type === draft.event) ?? firstEvent

  const name = h("input", { class: "input", type: "text", value: draft.name, maxlength: 80, placeholder: "Pull request opened → issue thread", oninput: (e: Event) => (draft.name = (e.target as HTMLInputElement).value) }) as HTMLInputElement

  const repos = h("input", { class: "input mono", type: "text", value: draft.filter.repos.join(", "), placeholder: "NucleoidAI/nuc, NucleoidAI", oninput: (e: Event) => (draft.filter.repos = (e.target as HTMLInputElement).value.split(/[\s,]+/).filter(Boolean)) }) as HTMLInputElement
  const drafts = h("label", { class: "check check--inline" }, h("input", { type: "checkbox", checked: draft.filter.drafts, onchange: (e: Event) => (draft.filter.drafts = (e.target as HTMLInputElement).checked) }), h("span", {}, "Include draft pull requests"))
  const team = h("input", { class: "input input--short mono", type: "text", value: draft.filter.team, placeholder: "GRE", oninput: (e: Event) => (draft.filter.team = (e.target as HTMLInputElement).value) }) as HTMLInputElement
  const status = h("input", { class: "input", type: "text", value: draft.filter.status, placeholder: "In Review", oninput: (e: Event) => (draft.filter.status = (e.target as HTMLInputElement).value) }) as HTMLInputElement
  const hours = h("input", { class: "input input--num", type: "number", min: 1, max: 720, value: draft.filter.hours, oninput: (e: Event) => (draft.filter.hours = Number((e.target as HTMLInputElement).value)) }) as HTMLInputElement
  const days = h("input", { class: "input input--num", type: "number", min: 1, max: 90, value: draft.filter.days, oninput: (e: Event) => (draft.filter.days = Number((e.target as HTMLInputElement).value)) }) as HTMLInputElement

  const statusHint = h("p", { class: "field__hint" })
  const fields: Record<string, HTMLElement> = {
    repos: field("Repositories", repos, "Empty means every repository NucBot watches. owner/repo, or just owner."),
    drafts: h("div", { class: "field" }, drafts),
    team: field("Linear team", team, "A team key such as GRE. Empty means every team."),
    status: h("div", { class: "field" }, h("label", { class: "field__label", for: "hook-status" }, "Status"), (status.id = "hook-status", status), statusHint),
    hours: field("After how many hours", hours),
    days: field("After how many days", days),
  }
  const filterBox = h("div", { class: "hook-filters" }, h("p", { class: "hook-filters__head" }, icon("filter", 13), "Only when"), h("div", { class: "form" }, Object.values(fields)))

  const eventButtons: HTMLElement[] = []
  const groups = [...new Set(data.events.map((e) => e.group))]
  const picker = h(
    "div",
    { class: "picker", role: "radiogroup", "aria-label": "When" },
    groups.map((g) => {
      const events = data.events.filter((e) => e.group === g)
      return h(
        "div",
        { class: "picker__group" },
        h("p", { class: "picker__head" }, g === "Timed" ? icon("clock", 13) : brand(events[0]!.source, 13), g),
        h(
          "div",
          { class: "picker__grid" },
          events.map((e) => {
            const b = h("button", { type: "button", role: "radio", class: "event-opt", "data-type": e.type, "aria-checked": String(e.type === draft.event), onclick: () => pickEvent(e.type) }, eventIcon(e.type, 15), h("span", {}, e.label))
            eventButtons.push(b)
            return b
          }),
        ),
      )
    }),
  )

  const channelOptions = (none?: string) => [
    ...(none ? [h("option", { value: "", selected: !draft.target.channel }, none)] : []),
    ...data.channels.map((c) => h("option", { value: c.id, selected: c.id === draft.target.channel }, c.name)),
  ]
  const channel = h("select", { class: "input", onchange: (e: Event) => (draft.target.channel = (e.target as HTMLSelectElement).value) }) as HTMLSelectElement
  const channelLabel = h("label", { class: "field__label", for: "hook-channel" }, "")
  const channelHint = h("p", { class: "field__hint" })
  channel.id = "hook-channel"
  const renderTarget = () => {
    const thread = draft.target.kind === "issue-thread"
    channelLabel.textContent = thread ? "If the issue has no thread yet" : "Channel"
    channel.replaceChildren(...channelOptions(thread ? "Skip it" : undefined))
    if (!thread && !draft.target.channel && data.channels[0]) {
      draft.target.channel = data.channels[0].id
      channel.value = draft.target.channel
    }
    channelHint.textContent = thread
      ? "Pull requests find their issue from the branch name (gre-123-…), title or description."
      : data.channels.length
        ? ""
        : "NucBot is in no channel yet: invite it with /invite @nucbot."
    channelHint.hidden = !channelHint.textContent
  }

  const text = h("textarea", { class: "input", rows: 4, spellcheck: true }, draft.action.text) as HTMLTextAreaElement
  const chips = h("div", { class: "chips" })
  const preview = h("div", { class: "slack-msg__text" })
  const previewBox = h("div", { class: "slack-msg" }, h("span", { class: "slack-msg__avatar", "aria-hidden": "true" }), h("div", {}, h("p", { class: "slack-msg__name" }, "nucbot ", h("span", { class: "slack-msg__app" }, "APP")), preview))
  const emojiWarning = h("p", { class: "field__hint field__hint--warn", hidden: true })
  const emojiNote = h("p", { class: "field__hint", hidden: true })
  let previewTimer: ReturnType<typeof setTimeout> | undefined
  const renderPreview = () => {
    clearTimeout(previewTimer)
    previewTimer = setTimeout(async () => {
      const res = await api<{ text: string; emoji: Record<string, EmojiView>; unknown: string[]; emojiNote?: string }>("/api/hooks/preview", { method: "POST", json: { event: draft.event, text: draft.action.text } }).catch(() => ({ text: draft.action.text, emoji: {}, unknown: [], emojiNote: undefined }))
      preview.replaceChildren()
      append(preview, slackText(res.text, res))
      const names = res.unknown.map((n) => `:${n}:`).join(", ")
      emojiWarning.textContent = res.unknown.length ? `Slack has no ${names} emoji: check the ${res.unknown.length === 1 ? "name" : "names"} in Slack’s emoji picker.` : ""
      emojiWarning.hidden = !res.unknown.length
      emojiNote.textContent = res.emojiNote ?? ""
      emojiNote.hidden = !res.emojiNote
    }, 150)
  }
  const insert = (v: string) => {
    const start = text.selectionStart ?? text.value.length
    const end = text.selectionEnd ?? start
    const token = `${start > 0 && !/\s/.test(text.value[start - 1]!) ? " " : ""}{${v}}`
    text.setRangeText(token, start, end, "end")
    text.focus()
    draft.action.text = text.value
    renderPreview()
  }
  const renderChips = () => {
    chips.replaceChildren(...info().vars.map((v) => h("button", { type: "button", class: "chip chip--var", title: VAR_NOTE[v] ?? v, onclick: () => insert(v) }, `{${v}}`)))
  }
  text.addEventListener("input", () => {
    draft.action.text = text.value
    renderPreview()
  })

  const agent = h("select", { class: "input", onchange: (e: Event) => (draft.action.agent = (e.target as HTMLSelectElement).value) }, data.agents.map((a) => h("option", { value: a.id, selected: a.id === draft.action.agent }, a.name))) as HTMLSelectElement
  const prompt = h("textarea", { class: "input", rows: 4, placeholder: "Sum up what changed and who should review it. Two or three sentences." }, draft.action.kind === "agent" ? draft.action.text : "") as HTMLTextAreaElement
  prompt.addEventListener("input", () => (draft.action.text = prompt.value))

  const templateBox = h(
    "div",
    { class: "form" },
    h("div", { class: "field" }, h("label", { class: "field__label", for: "hook-text" }, "Message"), (text.id = "hook-text", text), h("p", { class: "field__hint" }, "Click a field to add it. Slack formatting works: *bold*, _italic_, `code`, and emoji such as :tada: or your workspace’s own."), chips),
    h("div", { class: "field" }, h("p", { class: "field__label" }, "Preview with sample data"), previewBox, emojiWarning, emojiNote),
  )
  const agentBox = h(
    "div",
    { class: "form" },
    field("Agent", agent),
    field("What should it write?", prompt, "The agent gets everything about the event, can look things up in Linear and GitHub, and replies in the thread. Every message costs tokens."),
  )

  let templateText = draft.action.kind === "template" ? draft.action.text : info().template
  let agentText = draft.action.kind === "agent" ? draft.action.text : ""
  const renderAction = () => {
    templateBox.hidden = draft.action.kind !== "template"
    agentBox.hidden = draft.action.kind !== "agent"
  }

  const renderEvent = () => {
    const i = info()
    for (const [k, el] of Object.entries(fields)) el.hidden = !i.filters.includes(k)
    filterBox.hidden = !i.filters.length
    statusHint.textContent = draft.event === "issue.idle" || draft.event === "card.quiet" ? "The status to watch, as Linear names it." : "Only when it moves to this status, as Linear names it. Empty means any change."
    renderChips()
    renderPreview()
  }
  const pickEvent = (type: string) => {
    const before = info()
    draft.event = type
    eventButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.type === type)))
    if (draft.action.kind === "template" && (!draft.action.text.trim() || draft.action.text === before.template)) {
      draft.action.text = info().template
      text.value = draft.action.text
    }
    if (!draft.name.trim() || draft.name === before.label) {
      draft.name = info().label
      name.value = draft.name
    }
    renderEvent()
  }

  const enabled = h("label", { class: "switch switch--labelled" }, h("input", { type: "checkbox", role: "switch", checked: draft.enabled, onchange: (e: Event) => (draft.enabled = (e.target as HTMLInputElement).checked) }), h("span", { class: "switch__track" }), h("span", {}, "On"))

  const step = (n: number, title: string, sub: string, ...content: Child[]) =>
    h(
      "section",
      { class: "hook-step" },
      h("header", { class: "hook-step__head" }, h("span", { class: "hook-step__num" }, String(n)), h("div", {}, h("h3", { class: "hook-step__title" }, title), h("p", { class: "hook-step__sub" }, sub))),
      h("div", { class: "hook-step__body" }, content),
    )

  const error = h("p", { class: "form-error", role: "alert", hidden: true })
  const blank = !existing && !preset.event
  const body = h(
    "div",
    { class: "hook-form" },
    blank
      ? h(
          "div",
          { class: "hook-recipes" },
          h("p", { class: "hook-recipes__head" }, "Start from a recipe"),
          recipeList(data, (recipe, values) => {
            d.close()
            hookDrawer(data, undefined, { name: recipe, ...values })
          }),
        )
      : null,
    step(1, "When", "What NucBot waits for on GitHub or Linear.", picker, filterBox),
    step(
      2,
      "Where",
      "Where in Slack the message goes.",
      choiceCards<Hook["target"]["kind"]>(
        [
          { value: "issue-thread", mark: marked(iconBadge("thread", "slack", 18), brand("slack", 11)), title: "The issue’s thread", sub: "Under Linear’s post about the issue" },
          { value: "channel", mark: marked(iconBadge("hash", "slack", 18), brand("slack", 11)), title: "A channel", sub: "A new message in a channel" },
        ],
        draft.target.kind,
        (v) => {
          draft.target.kind = v
          renderTarget()
        },
        "Post to",
      ),
      h("div", { class: "field" }, channelLabel, channel, channelHint),
    ),
    step(
      3,
      "Message",
      "What NucBot posts.",
      choiceCards<Hook["action"]["kind"]>(
        [
          { value: "template", mark: iconBadge("text", "muted", 18), title: "A fixed message", sub: "Fill in the blanks, free" },
          { value: "agent", mark: iconBadge("sparkle", "accent", 18), title: "An agent writes it", sub: "Looks things up, costs tokens" },
        ],
        draft.action.kind,
        (v) => {
          if (draft.action.kind === "template") templateText = draft.action.text
          else agentText = draft.action.text
          draft.action.kind = v
          draft.action.text = v === "template" ? templateText : agentText
          if (v === "template") text.value = draft.action.text
          else prompt.value = draft.action.text
          renderAction()
          renderPreview()
        },
        "Who writes the message",
      ),
      templateBox,
      agentBox,
    ),
    step(4, "Name", "How it shows in the list.", h("div", { class: "hook-name" }, name, enabled)),
    error,
  )
  renderTarget()
  renderAction()
  renderEvent()

  const submit = async () => {
    try {
      if (existing) await api(`/api/hooks/${existing.id}`, { method: "PUT", json: draft })
      else await api("/api/hooks", { method: "POST", json: draft })
      d.close()
      toast(existing ? "Hook saved" : "Hook added")
      await show()
    } catch (err) {
      if (err instanceof SignedOut) return
      error.textContent = message(err)
      error.hidden = false
      error.scrollIntoView({ behavior: "smooth", block: "center" })
      toast(message(err), "bad")
    }
  }
  const d = drawer(existing ? "Edit hook" : "New hook", "When something happens on GitHub or Linear, NucBot posts in Slack.", body, h("div", { class: "drawer__actions" }, button("Cancel", { onClick: () => d.close() }), button(existing ? "Save hook" : "Add hook", { kind: "primary", onClick: () => void submit() })))
  d.el.classList.add("drawer--hook")
}

async function definitions(): Promise<Definitions> {
  const defs = await api<Definitions>("/api/agents")
  state.pendingApply = defs.pendingApply
  return defs
}

function order(id: string | undefined): number {
  const i = AGENT_ORDER.indexOf(id ?? "")
  return i < 0 ? 99 : i
}

function applyNote(): HTMLElement | null {
  return state.pendingApply
    ? h("div", { class: "notice" }, h("span", { class: "status__dot status__dot--warn" }), h("p", {}, "Saved changes take effect when the runs in progress finish. New runs keep the old settings until then."))
    : null
}

async function agentsPage(): Promise<HTMLElement> {
  const defs = await definitions()
  const allowed = (a: AgentInfo, server: McpServer, catalog: LinearTool[]) =>
    catalog.length ? catalog.filter((t) => resolve(a[server].rest, a[server].rules, t.name) === "allow").length : a[server].rules.filter(([, v]) => v === "allow").length
  return h(
    "div",
    {},
    pageHead("Agents", "What each agent may do and how it is told to work. Changes are saved on this server and override the files in engine/."),
    applyNote(),
    h(
      "div",
      { class: "agent-grid" },
      defs.agents
        .sort((a, b) => order(a.id) - order(b.id))
        .map((a) => {
          const usage = defs.usage[a.id] ?? { runs: 0, cost: 0 }
          const edit = defs.edits[`agent:${a.id}`]
          const linear = allowed(a, "linear", defs.linearTools)
          const granola = defs.granolaEnabled ? allowed(a, "granola", defs.granolaTools) : 0
          const slack = defs.slackEnabled ? allowed(a, "slack", defs.slackTools) : 0
          return h(
            "a",
            { class: "agent-card", href: `#agents/${encodeURIComponent(a.id)}` },
            h("div", { class: "agent-card__head" }, h("span", { class: "swatch swatch--lg", style: { background: agentColor(a.id) } }), h("h2", { class: "agent-card__name" }, a.slackName ?? a.id), edit?.edited ? badge("Edited", "accent") : null),
            h("p", { class: "agent-card__desc" }, a.description),
            h(
              "dl",
              { class: "facts" },
              fact("Used in", a.slackName ? `Slack · @nucbot ${a.slackName}` : "Terminal"),
              fact("Model", modelLabel(defs, a.model)),
              fact("Last 30 days", `${plural(usage.runs, "run")} · ${money(usage.cost)}`),
              fact("Can use", [plural(linear, "Linear tool"), granola ? plural(granola, "Granola tool") : "", slack ? plural(slack, "Slack tool") : "", plural(a.commands.length, "command")].filter(Boolean).join(" · ")),
            ),
            h("span", { class: "agent-card__cta" }, "Edit agent", icon("back", 14)),
          )
        }),
    ),
    defs.skills.length
      ? panel(
          "Skills",
          { note: "Instructions an agent can load. Read only here; they live in engine/skill." },
          h(
            "ul",
            { class: "list" },
            defs.skills.map((s) => h("li", { class: "list__item list__item--stack" }, h("p", { class: "mono strong" }, s.name), h("p", { class: "muted" }, s.description))),
          ),
        )
      : null,
  )
}

function fact(label: string, value: Child): HTMLElement {
  return h("div", { class: "fact" }, h("dt", {}, label), h("dd", {}, value))
}

function glob(pattern: string, value: string): boolean {
  const re = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "s")
  return re.test(value)
}

function resolve(rest: Action, rules: Rules, value: string): Action {
  let action = rest
  for (const [p, a] of rules) if (glob(p, value)) action = a
  return action
}

function matchRule(rules: Rules, value: string): number {
  let found = -1
  rules.forEach(([p], i) => {
    if (glob(p, value)) found = i
  })
  return found
}

async function agentPage(id: string) {
  const defs = await definitions()
  const agent = defs.agents.find((a) => a.id === id)
  if (!agent) {
    shell(h("div", {}, pageHead("No such agent", null), h("a", { class: "link", href: "#agents" }, "Back to agents")))
    return
  }
  const edit = defs.edits[`agent:${id}`] ?? { edited: false, repoChanged: false }
  const initial: Draft = {
    description: agent.description,
    model: agent.model ?? null,
    temperature: agent.temperature ?? null,
    prompt: agent.prompt,
    tools: agent.tools.map(([k, v]) => [k, v]),
    bash: agent.bash.map(([k, v]) => [k, v]),
    linear: { rest: agent.linear.rest, rules: agent.linear.rules.map(([k, v]) => [k, v]) },
    granola: { rest: agent.granola.rest, rules: agent.granola.rules.map(([k, v]) => [k, v]) },
    slack: { rest: agent.slack.rest, rules: agent.slack.rules.map(([k, v]) => [k, v]) },
    skills: agent.skills.map(([k, v]) => [k, v]),
  }
  const draft: Draft = structuredClone(initial)
  const isDirty = () => JSON.stringify(draft) !== JSON.stringify(initial)
  dirty = isDirty

  const saveBar = h("div", { class: "savebar", hidden: true })
  const changed = () => {
    saveBar.hidden = !isDirty()
  }

  const save = async () => {
    try {
      const result = await api<{ applied: "now" | "queued" }>(`/api/definitions/agent/${encodeURIComponent(id)}`, { method: "PUT", json: draft })
      dirty = null
      toast(result.applied === "now" ? "Saved. New runs use it now." : "Saved. It takes effect when the runs in progress finish.")
      await refreshMeta()
      await show()
    } catch (err) {
      if (!(err instanceof SignedOut)) toast(message(err), "bad")
    }
  }
  const discard = async () => {
    if (await confirmDialog("Discard your changes?", "Everything you changed on this page since the last save goes back.", "Discard changes", true)) {
      dirty = null
      await show()
    }
  }
  const revert = async () => {
    if (!(await confirmDialog("Go back to the repository version?", `Your saved changes to ${agent.slackName ?? id} are removed and the file in engine/agent is used again.`, "Use repository version", true))) return
    try {
      await api(`/api/definitions/agent/${encodeURIComponent(id)}/revert`, { method: "POST", json: {} })
      dirty = null
      toast("Back to the repository version")
      await refreshMeta()
      await show()
    } catch (err) {
      toast(message(err), "bad")
    }
  }
  append(saveBar, [h("p", { class: "savebar__text" }, h("span", { class: "status__dot status__dot--warn" }), "Unsaved changes"), h("div", { class: "savebar__actions" }, button("Discard", { onClick: () => void discard() }), button("Save changes", { kind: "primary", onClick: () => void save() }))])

  const sections: [string, string][] = [
    ["general", "General"],
    ["prompt", "Prompt"],
    ["tools", "Tools"],
    ["linear", "Linear"],
    ["granola", "Granola"],
    ["slack", "Slack"],
    ["shell", "Shell rules"],
    ["skills", "Skills"],
    ["commands", "Commands"],
  ]

  const usage = defs.usage[id] ?? { runs: 0, cost: 0 }
  const content = h(
    "div",
    {},
    h("a", { class: "crumb", href: "#agents" }, icon("back", 14), "Agents"),
    pageHead(
      h("span", { class: "title-row" }, h("span", { class: "swatch swatch--lg", style: { background: agentColor(id) } }), agent.slackName ?? id, h("span", { class: "title-row__id mono" }, id), edit.edited ? badge("Edited on this server", "accent") : null),
      agent.slackName ? `Talk to it in Slack with @nucbot ${agent.slackName}. ${plural(usage.runs, "run")} and ${money(usage.cost)} in the last 30 days.` : "The terminal agent. Changes here reach this server only, not terminal sessions on laptops.",
      edit.edited
        ? h("div", { class: "btn-row" }, button("Compare with repository", { icon: "diff", onClick: () => void compare("agent", id, agent.slackName ?? id) }), button("Use repository version", { icon: "undo", kind: "ghost", onClick: () => void revert() }))
        : null,
    ),
    edit.repoChanged ? h("div", { class: "notice notice--warn" }, h("span", { class: "status__dot status__dot--warn" }), h("p", {}, "The file in the repository changed after this agent was edited here. Compare them before you save again: this server keeps using your edited version.")) : null,
    applyNote(),
    h(
      "div",
      { class: "editor" },
      h(
        "nav",
        { class: "toc", "aria-label": "Agent settings" },
        sections.map(([sid, label]) => h("a", { class: "toc__link", href: `#agents/${encodeURIComponent(id)}`, onclick: (e: Event) => {
          e.preventDefault()
          document.getElementById(`s-${sid}`)?.scrollIntoView({ behavior: "smooth", block: "start" })
        } }, label)),
      ),
      h(
        "div",
        { class: "editor__body" },
        generalSection(agent, defs, draft, changed),
        promptSection(draft, changed),
        toolsSection(defs.builtinTools, draft, changed),
        mcpSection("linear", defs.linearTools, draft, changed),
        mcpSection("granola", defs.granolaTools, draft, changed, defs.granolaEnabled),
        mcpSection("slack", defs.slackTools, draft, changed, defs.slackEnabled),
        shellSection(draft, changed),
        skillsSection(defs.skills.map((s) => s.name), draft, changed),
        commandsSection(defs, agent),
      ),
    ),
    saveBar,
  )
  shell(content)
}

function modelName(defs: Definitions, id: string): string {
  return defs.models.find((m) => m.id === id)?.name ?? id
}

function modelLabel(defs: Definitions, id: string | undefined): string {
  return id ? modelName(defs, id) : `Default · ${modelName(defs, defs.defaultModel)}`
}

const MAKERS: [RegExp, string][] = [
  [/^kimi/, "Moonshot AI"],
  [/^glm/, "Z.ai"],
  [/^qwen/, "Alibaba"],
  [/^deepseek/, "DeepSeek"],
  [/^minimax/, "MiniMax"],
  [/^claude/, "Anthropic"],
  [/^(gpt|o\d)/, "OpenAI"],
  [/^gemini/, "Google"],
  [/^grok/, "xAI"],
  [/^mimo/, "Xiaomi"],
  [/^hy\d/, "Tencent"],
  [/^longcat/, "Meituan"],
  [/^step/, "StepFun"],
  [/^muse/, "Meta"],
]

function maker(m: ModelInfo): string {
  const id = m.id.slice(m.id.indexOf("/") + 1).replace(/^[a-z-]+\//, "")
  return MAKERS.find(([re]) => re.test(id))?.[1] ?? "Other"
}

function dollars(v: number): string {
  return `$${Number.isInteger(v) ? v : v.toFixed(2)}`
}

function isFree(m: ModelInfo): boolean {
  return m.input === 0 && m.output === 0
}

function price(m: ModelInfo): string {
  if (m.input === undefined || m.output === undefined) return ""
  return isFree(m) ? "Free" : `${dollars(m.input)} / ${dollars(m.output)}`
}

function contextSize(m: ModelInfo): string {
  if (!m.context) return ""
  return m.context >= 1_000_000 ? `${Math.round(m.context / 100_000) / 10}M` : `${Math.round(m.context / 1000)}K`
}

function modelPicker(defs: Definitions, draft: Draft, changed: () => void): HTMLElement {
  type Row = { value: string; model?: ModelInfo; label: string }
  const fallback = defs.models.find((m) => m.id === defs.defaultModel)
  const rows: Row[] = [
    { value: "", model: fallback, label: "Server default" },
    ...defs.models
      .slice()
      .sort((a, b) => maker(a).localeCompare(maker(b)) || a.name.localeCompare(b.name, "en", { numeric: true }))
      .map((m) => ({ value: m.id, model: m, label: m.name })),
  ]
  if (draft.model && !defs.models.some((m) => m.id === draft.model)) rows.splice(1, 0, { value: draft.model, label: draft.model })

  const listId = "model-list"
  const meta = (m: ModelInfo | undefined) =>
    h("span", { class: "combo__meta" }, m && price(m) ? h("span", { class: isFree(m) ? "combo__free" : "" }, price(m)) : null, m && contextSize(m) ? h("span", {}, contextSize(m)) : null)
  const current = h("span", { class: "combo__current" })
  const trigger = h("button", { type: "button", class: "input combo__button", id: "model", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-controls": listId }, current, icon("down", 16)) as HTMLButtonElement
  const search = h("input", { class: "search__input", type: "search", placeholder: "Search by name or maker", "aria-label": "Search models", "aria-controls": listId, autocomplete: "off" }) as HTMLInputElement
  const list = h("ul", { class: "combo__list", id: listId, role: "listbox", "aria-label": "Models" })
  const columns = h("div", { class: "combo__cols", "aria-hidden": "true" }, h("span", {}, "Model"), h("span", { class: "combo__cols-maker" }, "Made by"), h("span", { class: "combo__meta" }, h("span", {}, "$ per 1M tokens in / out"), h("span", {}, "Context")))
  const pop = h("div", { class: "combo__pop", hidden: true }, h("label", { class: "search combo__search" }, icon("search", 15), search), columns, list)
  const hint = h("p", { class: "field__hint" })
  const box = h("div", { class: "combo" }, trigger, pop)

  let visible: Row[] = []
  let active = 0

  const renderCurrent = () => {
    const row = rows.find((r) => r.value === (draft.model ?? "")) ?? rows[0]!
    const name = row.value ? row.label : `Default · ${fallback?.name ?? defs.defaultModel}`
    current.replaceChildren()
    append(current, [h("span", { class: "combo__name" }, name), row.model ? h("span", { class: "combo__maker" }, maker(row.model)) : null, meta(row.model)])
    const missing = Boolean(draft.model && defs.models.length && !defs.models.some((m) => m.id === draft.model))
    hint.className = missing ? "field__hint field__hint--warn" : "field__hint"
    hint.textContent = missing
      ? `${draft.model} is not offered by the model keys on this server. Pick another model or the default.`
      : draft.model
        ? `${draft.model}. Prices are per million tokens, input / output.`
        : `Agents without a model of their own use ${defs.defaultModel}, set with NUCBOT_MODEL on the server.`
  }

  const renderList = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
    visible = rows.filter((r) => {
      const text = `${r.label} ${r.value} ${r.model ? maker(r.model) : ""} ${r.value ? "" : "default"} ${r.model && isFree(r.model) ? "free" : ""}`.toLowerCase()
      return words.every((w) => text.includes(w))
    })
    active = Math.min(active, Math.max(visible.length - 1, 0))
    const items: HTMLElement[] = []
    visible.forEach((r, i) => {
      const selected = r.value === (draft.model ?? "")
      items.push(
        h(
          "li",
          {
            class: `combo__opt${i === active ? " is-active" : ""}${selected ? " is-selected" : ""}`,
            role: "option",
            id: `model-opt-${i}`,
            "aria-selected": String(selected),
            onmousemove: () => setActive(i, false),
            onmousedown: (e: Event) => e.preventDefault(),
            onclick: () => pick(r),
          },
          h("span", { class: "combo__check" }, selected ? icon("check", 15) : null),
          h("span", { class: "combo__name" }, r.value ? r.label : `Server default · ${fallback?.name ?? defs.defaultModel}`),
          h("span", { class: "combo__maker" }, r.model ? (r.value ? maker(r.model) : "") : "Not available"),
          meta(r.model),
        ),
      )
    })
    if (!visible.length) items.push(h("li", { class: "combo__empty", role: "presentation" }, `No model matches "${search.value}"`))
    list.replaceChildren(...items)
    search.setAttribute("aria-activedescendant", visible.length ? `model-opt-${active}` : "")
  }

  const setActive = (i: number, scroll = true) => {
    if (i === active) return
    list.querySelector(".combo__opt.is-active")?.classList.remove("is-active")
    active = i
    const el = list.querySelector(`#model-opt-${i}`)
    el?.classList.add("is-active")
    search.setAttribute("aria-activedescendant", `model-opt-${i}`)
    if (scroll) el?.scrollIntoView({ block: "nearest" })
  }

  const onOutside = (e: MouseEvent) => {
    if (!box.contains(e.target as Node)) close(false)
  }
  const open = () => {
    if (!pop.hidden) return
    pop.hidden = false
    trigger.setAttribute("aria-expanded", "true")
    search.value = ""
    active = Math.max(rows.findIndex((r) => r.value === (draft.model ?? "")), 0)
    renderList()
    list.querySelector(".combo__opt.is-active")?.scrollIntoView({ block: "center" })
    search.focus()
    document.addEventListener("mousedown", onOutside)
  }
  const close = (focus = true) => {
    pop.hidden = true
    trigger.setAttribute("aria-expanded", "false")
    document.removeEventListener("mousedown", onOutside)
    if (focus) trigger.focus()
  }
  const pick = (r: Row) => {
    draft.model = r.value || null
    renderCurrent()
    close()
    changed()
  }

  trigger.addEventListener("click", () => (pop.hidden ? open() : close()))
  trigger.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      open()
    }
  })
  search.addEventListener("input", () => {
    active = 0
    renderList()
    list.scrollTop = 0
  })
  search.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      if (visible.length) setActive((active + (e.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length)
    } else if (e.key === "Enter") {
      e.preventDefault()
      if (visible[active]) pick(visible[active]!)
    } else if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      close()
    } else if (e.key === "Tab") close(false)
  })

  renderCurrent()
  return h("div", { class: "field" }, h("label", { class: "field__label", for: "model" }, "Model"), box, hint)
}

function generalSection(agent: AgentInfo, defs: Definitions, draft: Draft, changed: () => void): HTMLElement {
  const description = h("input", { class: "input", type: "text", value: draft.description, maxlength: 300, oninput: (e: Event) => {
    draft.description = (e.target as HTMLInputElement).value
    changed()
  } }) as HTMLInputElement
  const number = h("input", { class: "input input--num", type: "number", min: 0, max: 1, step: 0.05, value: draft.temperature ?? "" }) as HTMLInputElement
  const range = h("input", { class: "range", type: "range", min: 0, max: 1, step: 0.05, value: draft.temperature ?? 0.2, "aria-label": "Temperature slider" }) as HTMLInputElement
  number.addEventListener("input", () => {
    draft.temperature = number.value === "" ? null : Number(number.value)
    if (number.value !== "") range.value = number.value
    changed()
  })
  range.addEventListener("input", () => {
    number.value = range.value
    draft.temperature = Number(range.value)
    changed()
  })
  return panel(
    "General",
    { id: "s-general" },
    h(
      "div",
      { class: "form" },
      field("Description", description, "One line. Slack shows it in the agent list and the help text."),
      modelPicker(defs, draft, changed),
      h("div", { class: "field" }, h("label", { class: "field__label", for: "temperature" }, "Temperature"), h("div", { class: "range-row" }, range, (number.id = "temperature", number)), h("p", { class: "field__hint" }, "Lower is more predictable. 0.1 to 0.3 suits work in Linear and code.")),
      h("dl", { class: "facts facts--row" }, fact("Mode", agent.mode), fact("File", h("span", { class: "mono" }, `engine/agent/${agent.id}.md`))),
    ),
  )
}

function promptSection(draft: Draft, changed: () => void): HTMLElement {
  const count = h("span", { class: "muted" }, `${draft.prompt.length.toLocaleString("en")} characters`)
  const area = h("textarea", { class: "input code", spellcheck: false, rows: 24, "aria-label": "Prompt" }, draft.prompt) as HTMLTextAreaElement
  area.addEventListener("input", () => {
    draft.prompt = area.value
    count.textContent = `${area.value.length.toLocaleString("en")} characters`
    changed()
  })
  area.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault()
      area.setRangeText("  ", area.selectionStart, area.selectionEnd, "end")
      area.dispatchEvent(new Event("input"))
    }
  })
  return panel("Prompt", { id: "s-prompt", note: "The agent’s standing instructions, in Markdown. Every run starts from this.", actions: count }, area)
}

const ACTION_OPTS: [Action, string][] = [
  ["allow", "Allow"],
  ["ask", "Ask"],
  ["deny", "Deny"],
]

function toolsSection(catalog: string[], draft: Draft, changed: () => void): HTMLElement {
  const names = [...catalog, ...draft.tools.map(([k]) => k).filter((k) => !catalog.includes(k))]
  const set = (name: string, value: Action | "default") => {
    draft.tools = draft.tools.filter(([k]) => k !== name)
    if (value !== "default") draft.tools.push([name, value])
    changed()
  }
  return panel(
    "Tools",
    { id: "s-tools", note: "Built-in tools. Default leaves it to the server: allowed, except that edits and the shell follow their own rules. Ask stops the run in Slack, so use Allow or Deny there." },
    h(
      "div",
      { class: "rows" },
      names.map((name) => {
        const current = draft.tools.find(([k]) => k === name)?.[1] ?? "default"
        return h(
          "div",
          { class: "row" },
          h("div", { class: "row__main" }, h("p", { class: "mono strong" }, name), h("p", { class: "row__note" }, TOOL_NOTE[name] ?? "")),
          segmented<Action | "default">([["default", "Default"], ...ACTION_OPTS], current, (v) => set(name, v), `${name} permission`, true),
        )
      }),
    ),
  )
}

const MCP_SECTION: Record<McpServer, { label: string; off: string; note: string }> = {
  linear: {
    label: "Linear",
    off: "Set LINEAR_API_KEY on the server to list every Linear tool here. Until then only the tools named in this agent’s rules show.",
    note: "Which Linear tools this agent can call. A tool it may not use is hidden from it.",
  },
  granola: {
    label: "Granola",
    off: "Granola is off on this server: set GRANOLA_FOLDERS and run bun run granola:login. These rules apply once it is on.",
    note: "Which Granola tools this agent can call. They only read meetings in the folders set in GRANOLA_FOLDERS.",
  },
  slack: {
    label: "Slack",
    off: "The Slack tools start with the bot. These rules apply once it is connected.",
    note: "Which Slack tools this agent can call. They read channels and threads NucBot can see, never direct messages. Anyone who talks to the agent can ask it to read them.",
  },
}

function mcpSection(server: McpServer, catalog: LinearTool[], draft: Draft, changed: () => void, enabled = catalog.length > 0): HTMLElement {
  const { label: serverName, off, note } = MCP_SECTION[server]
  const host = h("div", {})
  let query = ""
  let filter: "all" | "allowed" | LinearTool["access"] = "all"
  const exact = (name: string) => draft[server].rules.find(([k]) => k === name)
  const setTool = (name: string, action: Action) => {
    draft[server].rules = draft[server].rules.filter(([k]) => k !== name)
    if (resolve(draft[server].rest, draft[server].rules, name) !== action) draft[server].rules.push([name, action])
    changed()
  }
  const patterns = () => draft[server].rules.filter(([k]) => k.includes("*"))

  const render = () => {
    const tools = catalog.length ? catalog : draft[server].rules.filter(([k]) => !k.includes("*")).map(([k]) => ({ name: k, title: k, description: "", access: "write" as const }))
    const shown = tools.filter((t) => {
      if (query && !`${t.name} ${t.title} ${t.description}`.toLowerCase().includes(query)) return false
      if (filter === "allowed") return resolve(draft[server].rest, draft[server].rules, t.name) === "allow"
      return filter === "all" || t.access === filter
    })
    const groups: [LinearTool["access"], string][] = [
      ["read", "Reads"],
      ["write", "Writes"],
      ["destructive", "Changes or deletes"],
    ]
    const allowedCount = tools.filter((t) => resolve(draft[server].rest, draft[server].rules, t.name) === "allow").length
    host.replaceChildren()
    append(host, [
      h(
        "div",
        { class: "linear-top" },
        h("div", { class: "field field--inline" }, h("p", { class: "field__label" }, "Tools not set below"), segmented(ACTION_OPTS, draft[server].rest, (v) => {
          draft[server].rest = v
          changed()
          render()
        }, `Default for ${serverName} tools`)),
        h("p", { class: "muted" }, `${allowedCount} of ${tools.length} allowed`),
      ),
      patterns().length
        ? h(
            "div",
            { class: "patterns" },
            h("p", { class: "field__label" }, "Pattern rules"),
            h(
              "div",
              { class: "chips" },
              patterns().map(([p, a]) =>
                h("span", { class: `chip chip--${a}` }, h("span", { class: "mono" }, `${p} → ${a}`), h("button", { type: "button", class: "chip__x", "aria-label": `Remove ${p}`, onclick: () => {
                  draft[server].rules = draft[server].rules.filter(([k]) => k !== p)
                  changed()
                  render()
                } }, icon("close", 12))),
              ),
            ),
          )
        : null,
      h(
        "div",
        { class: "toolbar" },
        h("label", { class: "search" }, icon("search", 15), h("input", { class: "search__input", type: "search", placeholder: `Search ${serverName} tools`, value: query, "aria-label": `Search ${serverName} tools`, oninput: (e: Event) => {
          query = (e.target as HTMLInputElement).value.toLowerCase().trim()
          const pos = (e.target as HTMLInputElement).selectionStart
          render()
          const input = host.querySelector<HTMLInputElement>(".search__input")
          input?.focus()
          if (pos !== null) input?.setSelectionRange(pos, pos)
        } })),
        segmented<typeof filter>(
          [
            ["all", "All"],
            ["allowed", "Allowed"],
            ["read", "Reads"],
            ["write", "Writes"],
            ["destructive", "Deletes"],
          ],
          filter,
          (v) => {
            filter = v
            render()
          },
          `Filter ${serverName} tools`,
          true,
        ),
      ),
      !enabled ? h("p", { class: "notice" }, off) : null,
      groups.map(([access, label]) => {
        const list = shown.filter((t) => t.access === access)
        if (!list.length) return null
        return h(
          "div",
          { class: "tool-group" },
          h(
            "div",
            { class: "tool-group__head" },
            h("h3", {}, `${label} `, h("span", { class: "muted" }, list.length)),
            h("div", { class: "btn-row" }, ACTION_OPTS.map(([a, l]) => button(`${l} all`, { kind: "ghost", small: true, onClick: () => {
              for (const t of list) setTool(t.name, a)
              render()
            } }))),
          ),
          h(
            "div",
            { class: "rows" },
            list.map((t) => {
              const value = resolve(draft[server].rest, draft[server].rules, t.name)
              return h(
                "div",
                { class: `row${exact(t.name) ? " row--set" : ""}` },
                h("div", { class: "row__main" }, h("p", {}, h("span", { class: "mono strong" }, t.name), t.title !== t.name ? h("span", { class: "row__title" }, t.title) : null), t.description ? h("p", { class: "row__note" }, t.description) : null),
                segmented(ACTION_OPTS, value, (v) => {
                  setTool(t.name, v)
                  render()
                }, `${t.name} permission`, true),
              )
            }),
          ),
        )
      }),
      shown.length ? null : empty("No tools match", "Try another word or filter."),
    ])
  }
  render()
  return panel(serverName, { id: `s-${server}`, note }, host)
}

function ruleEditor(rules: () => Rules, setRules: (r: Rules) => void, changed: () => void, opts: { placeholder: string; label: string; mono: boolean; suggestions?: string[] }): HTMLElement {
  const host = h("div", { class: "rules" })
  const render = () => {
    const list = rules()
    host.replaceChildren(
      list.length
        ? h(
            "ol",
            { class: "rule-list" },
            list.map(([pattern, action], i) =>
              h(
                "li",
                { class: "rule" },
                h("span", { class: "rule__n" }, i + 1),
                h("input", { class: `input input--sm${opts.mono ? " mono" : ""}`, type: "text", value: pattern, placeholder: opts.placeholder, "aria-label": `${opts.label} ${i + 1} pattern`, oninput: (e: Event) => {
                  const next = rules().slice()
                  next[i] = [(e.target as HTMLInputElement).value, next[i]![1]]
                  setRules(next)
                  changed()
                } }),
                segmented(ACTION_OPTS, action, (v) => {
                  const next = rules().slice()
                  next[i] = [next[i]![0], v]
                  setRules(next)
                  changed()
                }, `${opts.label} ${i + 1} action`, true),
                h(
                  "div",
                  { class: "rule__tools" },
                  iconButton("up", "Move up", () => {
                    if (!i) return
                    const next = rules().slice()
                    ;[next[i - 1], next[i]] = [next[i]!, next[i - 1]!]
                    setRules(next)
                    changed()
                    render()
                  }),
                  iconButton("down", "Move down", () => {
                    const next = rules().slice()
                    if (i >= next.length - 1) return
                    ;[next[i + 1], next[i]] = [next[i]!, next[i + 1]!]
                    setRules(next)
                    changed()
                    render()
                  }),
                  iconButton("trash", "Remove rule", () => {
                    setRules(rules().filter((_, j) => j !== i))
                    changed()
                    render()
                  }),
                ),
              ),
            ),
          )
        : h("p", { class: "muted" }, "No rules. The server default applies."),
      h("div", { class: "rules__add" }, button("Add rule", { small: true, icon: "plus", onClick: () => {
        setRules([...rules(), ["", "deny"]])
        changed()
        render()
        host.querySelector<HTMLInputElement>(".rule:last-child input")?.focus()
      } }), opts.suggestions?.length ? h("p", { class: "muted" }, `Known: ${opts.suggestions.join(", ")}`) : null),
    )
  }
  render()
  return host
}

function shellSection(draft: Draft, changed: () => void): HTMLElement {
  const result = h("div", { class: "tester__result" })
  const input = h("input", { class: "input mono", type: "text", placeholder: "git push origin main", "aria-label": "Command to test" }) as HTMLInputElement
  const test = () => {
    const cmd = input.value.trim()
    if (!cmd) return result.replaceChildren()
    const rules = draft.bash.filter(([p]) => p)
    const i = matchRule(rules, cmd)
    const action = i < 0 ? "allow" : rules[i]![1]
    result.replaceChildren(
      h("span", { class: `chip chip--${action}` }, action === "allow" ? "Allowed" : action === "deny" ? "Denied" : "Asks first"),
      h("span", { class: "muted" }, i < 0 ? "No rule matches, so the server default applies." : h("span", {}, "by rule ", h("strong", {}, String(draft.bash.indexOf(rules[i]!) + 1)), " ", h("span", { class: "mono" }, rules[i]![0]))),
    )
  }
  input.addEventListener("input", test)
  const editor = ruleEditor(() => draft.bash, (r) => (draft.bash = r), () => {
    changed()
    test()
  }, { placeholder: "git push*", label: "Shell rule", mono: true })
  return panel(
    "Shell rules",
    { id: "s-shell", note: "Commands the agent may run. Rules are read top to bottom and the last one that matches wins; * matches anything." },
    h("div", { class: "tester" }, h("label", { class: "field__label", for: "shell-test" }, "Test a command"), (input.id = "shell-test", input), result),
    editor,
  )
}

function skillsSection(known: string[], draft: Draft, changed: () => void): HTMLElement {
  return panel(
    "Skills",
    { id: "s-skills", note: "Which skills the agent may load. The last matching rule wins." },
    ruleEditor(() => draft.skills, (r) => (draft.skills = r), changed, { placeholder: "team-git", label: "Skill rule", mono: true, suggestions: known }),
  )
}

function commandsSection(defs: Definitions, agent: AgentInfo): HTMLElement {
  const mine = defs.commands.filter((c) => c.agent === agent.id)
  return panel(
    "Commands",
    { id: "s-commands", note: agent.slackName ? "Slash commands that run on this agent, as @nucbot /name in Slack." : "Slash commands that run on this agent." },
    mine.length
      ? h(
          "ul",
          { class: "list" },
          mine.map((c) => {
            const edit = defs.edits[`command:${c.name}`]
            return h(
              "li",
              { class: "list__item list__item--row" },
              h("div", { class: "list__main" }, h("p", {}, h("span", { class: "mono strong" }, `/${c.name}`), edit?.edited ? [" ", badge("Edited", "accent")] : null), h("p", { class: "muted" }, c.description)),
              button("Edit", { small: true, icon: "edit", onClick: () => void commandDrawer(defs, c) }),
            )
          }),
        )
      : empty("No commands", "Point a command at this agent to list it here."),
  )
}

async function commandDrawer(defs: Definitions, command: CommandInfo) {
  if (dirty?.() && !(await confirmDialog("Save the agent first?", "Saving a command reloads this page, so unsaved agent changes would be lost.", "Continue without them", true))) return
  const edit = defs.edits[`command:${command.name}`]
  const description = h("input", { class: "input", type: "text", value: command.description, maxlength: 300 }) as HTMLInputElement
  const agent = h(
    "select",
    { class: "input" },
    h("option", { value: "" }, "The channel’s default agent"),
    defs.agents.sort((a, b) => order(a.id) - order(b.id)).map((a) => h("option", { value: a.id, selected: a.id === command.agent }, a.slackName ? `${a.slackName} (${a.id})` : a.id)),
  ) as HTMLSelectElement
  const template = h("textarea", { class: "input code", rows: 18, spellcheck: false }, command.template) as HTMLTextAreaElement
  const error = h("p", { class: "form-error", role: "alert", hidden: true })
  const save = async () => {
    try {
      const result = await api<{ applied: "now" | "queued" }>(`/api/definitions/command/${encodeURIComponent(command.name)}`, { method: "PUT", json: { description: description.value, agent: agent.value, template: template.value } })
      d.close()
      dirty = null
      toast(result.applied === "now" ? `/${command.name} saved. New runs use it now.` : `/${command.name} saved. It takes effect when the runs in progress finish.`)
      await refreshMeta()
      await show()
    } catch (err) {
      error.textContent = message(err)
      error.hidden = false
    }
  }
  const revert = async () => {
    if (!(await confirmDialog(`Undo the changes to /${command.name}?`, "The file in engine/command is used again.", "Use repository version", true))) return
    try {
      await api(`/api/definitions/command/${encodeURIComponent(command.name)}/revert`, { method: "POST", json: {} })
      d.close()
      dirty = null
      toast(`/${command.name} is back to the repository version`)
      await refreshMeta()
      await show()
    } catch (err) {
      error.textContent = message(err)
      error.hidden = false
    }
  }
  const d = drawer(
    `/${command.name}`,
    "In the text, $ARGUMENTS is what follows the command in Slack.",
    h("div", { class: "form" }, field("Description", description), field("Runs on", agent), field("Text", template), error),
    h(
      "div",
      { class: "drawer__actions" },
      edit?.edited ? button("Use repository version", { kind: "ghost", icon: "undo", onClick: () => void revert() }) : h("span"),
      h("div", { class: "btn-row" }, button("Cancel", { onClick: () => d.close() }), button("Save command", { kind: "primary", onClick: () => void save() })),
    ),
  )
}

function diffLines(a: string[], b: string[]): [" " | "-" | "+", string][] {
  const n = a.length
  const m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
  const out: [" " | "-" | "+", string][] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push([" ", a[i]!])
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push(["-", a[i++]!])
    else out.push(["+", b[j++]!])
  }
  while (i < n) out.push(["-", a[i++]!])
  while (j < m) out.push(["+", b[j++]!])
  return out
}

async function compare(kind: "agent" | "command", name: string, label: string) {
  const source = await api<{ live: string; repo?: string }>(`/api/definitions/${kind}/${encodeURIComponent(name)}`)
  const lines = diffLines((source.repo ?? "").split("\n"), source.live.split("\n"))
  const added = lines.filter(([t]) => t === "+").length
  const removed = lines.filter(([t]) => t === "-").length
  const body = h(
    "div",
    {},
    h("p", { class: "diff-sum" }, h("span", { class: "diff-sum__add" }, `+${added}`), h("span", { class: "diff-sum__del" }, `−${removed}`), h("span", { class: "muted" }, "Red is the repository, green is this server.")),
    h(
      "pre",
      { class: "diff" },
      lines.map(([t, text]) => h("div", { class: `diff__line diff__line--${t === "+" ? "add" : t === "-" ? "del" : "same"}` }, h("span", { class: "diff__sign" }, t), text || " ")),
    ),
  )
  drawer(`${label}: changes`, `engine/${kind}/${name}.md against the copy saved on this server.`, body).el.classList.add("drawer--wide")
}

async function boot() {
  try {
    await refreshMeta()
  } catch (err) {
    if (!(err instanceof SignedOut)) renderLogin(message(err))
    return
  }
  await show()
}

window.addEventListener("hashchange", async (e) => {
  if (skipHash) {
    skipHash = false
    return
  }
  if (dirty?.()) {
    const leave = await confirmDialog("Leave without saving?", "Your changes to this agent are not saved.", "Leave page", true)
    if (!leave) {
      skipHash = true
      location.hash = new URL(e.oldURL).hash
      return
    }
  }
  void show()
})

window.addEventListener("beforeunload", (e) => {
  if (dirty?.()) e.preventDefault()
})

void boot()
