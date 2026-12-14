import { eventInfo, templateVars, type EventType, type HookEvent } from "./catalog.ts"

export type Hook = {
  id: number
  name: string
  enabled: boolean
  event: EventType
  filter: { repos: string[]; drafts: boolean; status: string; team: string; hours: number; days: number }
  target: { kind: "issue-thread" | "channel"; channel: string }
  action: { kind: "template" | "agent"; text: string; agent: string }
  createdAt: number
  lastFiredAt?: number
  fired: number
}

export type HookInput = Pick<Hook, "name" | "enabled" | "event" | "filter" | "target" | "action">

const REPO = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)?$/
const CHANNEL = /^[CGD][A-Z0-9]{2,20}$/

export function checkHook(input: unknown, agents: string[]): HookInput {
  const u = (input ?? {}) as Record<string, any>
  const name = typeof u.name === "string" ? u.name.trim() : ""
  if (!name) throw new Error("Give the hook a name")
  if (name.length > 80) throw new Error("Keep the name under 80 characters")
  const info = eventInfo(String(u.event ?? ""))
  if (!info) throw new Error("Pick what the hook waits for")

  const f = (u.filter ?? {}) as Record<string, any>
  const repos = (Array.isArray(f.repos) ? f.repos : String(f.repos ?? "").split(/[\s,]+/))
    .map((r: unknown) => String(r).trim().replace(/^https?:\/\/github\.com\//, "").replace(/\/$/, ""))
    .filter(Boolean)
  for (const r of repos) if (!REPO.test(r)) throw new Error(`"${r}" is not a repository: write owner/repo or owner`)
  const status = typeof f.status === "string" ? f.status.trim() : ""
  const team = typeof f.team === "string" ? f.team.trim().toUpperCase() : ""
  if (team && !/^[A-Z][A-Z0-9]{0,9}$/.test(team)) throw new Error(`"${team}" is not a Linear team key`)
  const hours = Number(f.hours ?? 24)
  const days = Number(f.days ?? 3)
  if (info.filters.includes("hours") && (!Number.isFinite(hours) || hours < 1 || hours > 24 * 30)) throw new Error("Wait between 1 hour and 30 days")
  if (info.filters.includes("days") && (!Number.isFinite(days) || days < 1 || days > 90)) throw new Error("Wait between 1 and 90 days")
  if (info.type === "issue.idle" && !status) throw new Error("Name the status to watch, such as In Review")

  const t = (u.target ?? {}) as Record<string, any>
  const kind = t.kind === "channel" ? "channel" : "issue-thread"
  const channel = typeof t.channel === "string" ? t.channel : ""
  if (channel && !CHANNEL.test(channel)) throw new Error("Pick a channel from the list")
  if (kind === "channel" && !channel) throw new Error("Pick the channel to post in")

  const a = (u.action ?? {}) as Record<string, any>
  const actionKind = a.kind === "agent" ? "agent" : "template"
  const text = typeof a.text === "string" ? a.text.replace(/\r\n/g, "\n").trim() : ""
  if (!text) throw new Error(actionKind === "agent" ? "Tell the agent what to write" : "Write the message")
  if (text.length > 4000) throw new Error("Keep the message under 4,000 characters")
  const agent = actionKind === "agent" ? String(a.agent ?? "") : ""
  if (actionKind === "agent" && !agents.includes(agent)) throw new Error("Pick the agent that writes the message")
  if (actionKind === "template") {
    const unknown = templateVars(text).filter((v) => !info.vars.includes(v))
    if (unknown.length) throw new Error(`${info.label} has no ${unknown.map((v) => `{${v}}`).join(", ")}`)
  }

  return {
    name,
    enabled: u.enabled !== false,
    event: info.type,
    filter: { repos, drafts: Boolean(f.drafts), status, team, hours: Math.round(hours), days: Math.round(days) },
    target: { kind, channel },
    action: { kind: actionKind, text, agent },
  }
}

export function matches(hook: Hook, event: HookEvent): boolean {
  if (!hook.enabled || hook.event !== event.type) return false
  if (event.at < hook.createdAt - 60_000) return false
  const info = eventInfo(hook.event)!
  if (info.filters.includes("repos") && hook.filter.repos.length) {
    const repo = (event.repo ?? "").toLowerCase()
    if (!hook.filter.repos.some((r) => (r.includes("/") ? r.toLowerCase() === repo : repo.startsWith(`${r.toLowerCase()}/`)))) return false
  }
  if (info.filters.includes("drafts") && event.draft && !hook.filter.drafts) return false
  if (info.filters.includes("team") && hook.filter.team && (event.team ?? "").toUpperCase() !== hook.filter.team) return false
  if (hook.event === "issue.status" && hook.filter.status && (event.status ?? "").toLowerCase() !== hook.filter.status.toLowerCase()) return false
  return true
}
