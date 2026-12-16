import { waited, type HookEvent } from "./catalog.ts"
import { issueVars, type IssueNode } from "./linear.ts"

const DAY_MS = 24 * 60 * 60_000
const formats = new Map<string, Intl.DateTimeFormat>()

function local(at: number, timeZone: string): { weekend: boolean; sinceMidnight: number } {
  let fmt = formats.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" })
    formats.set(timeZone, fmt)
  }
  const parts = Object.fromEntries(fmt.formatToParts(at).map((p) => [p.type, p.value]))
  const sinceMidnight = ((Number(parts.hour) * 60 + Number(parts.minute)) * 60 + Number(parts.second)) * 1000 + (((at % 1000) + 1000) % 1000)
  return { weekend: parts.weekday === "Sat" || parts.weekday === "Sun", sinceMidnight }
}

export function isWeekend(at: number, timeZone: string): boolean {
  return local(at, timeZone).weekend
}

export function workingMs(from: number, to: number, timeZone: string): number {
  let total = 0
  let t = from
  for (let i = 0; i < 1000 && t < to; i++) {
    const { weekend, sinceMidnight } = local(t, timeZone)
    const end = Math.min(to, t + Math.max(DAY_MS - sinceMidnight, 1000))
    if (!weekend) total += end - t
    t = end
  }
  return total
}

export type Activity = { at: number; what: string }

export function latest(marks: (Activity | undefined)[]): Activity | undefined {
  return marks.filter((m): m is Activity => Boolean(m && Number.isFinite(m.at) && m.at > 0)).sort((a, b) => b.at - a.at)[0]
}

export function quietEvent(issue: IssueNode, last: Activity, now: number, timeZone: string, thread?: string): HookEvent {
  const waiting = waited(workingMs(last.at, now, timeZone))
  const ago = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(last.at)
  return {
    type: "card.quiet",
    key: `card.quiet:${issue.id}:${last.at}`,
    at: now,
    summary: `${issue.identifier} has had no activity for ${waiting} of working time`,
    issueId: issue.identifier,
    team: issue.team?.key,
    status: issue.state?.name,
    people: issue.assignee ? { "issue.assignee": issue.assignee.id } : issue.creator ? { "issue.assignee": issue.creator.id } : {},
    vars: { ...issueVars(issue), waiting, last: `${last.what} (${ago})`, thread: thread ?? "" },
  }
}
