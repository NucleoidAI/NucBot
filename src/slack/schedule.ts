import { Cron } from "croner"
import type { Schedule } from "../server/store.ts"

export const TIMEZONE = process.env.NUCBOT_TZ || "Europe/Istanbul"
const MIN_INTERVAL_MS = 15 * 60 * 1000

export type When = { cron: string; label: string; rest: string }

const DAYS: Record<string, number> = {
  pazar: 0,
  pazartesi: 1,
  sali: 2,
  carsamba: 3,
  persembe: 4,
  cuma: 5,
  cumartesi: 6,
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
}

const GROUPS: Record<string, string> = {
  "her gun": "*",
  hergun: "*",
  daily: "*",
  "every day": "*",
  "hafta ici": "1-5",
  haftaici: "1-5",
  weekdays: "1-5",
  "hafta sonu": "0,6",
  haftasonu: "0,6",
  weekends: "0,6",
}

function fold(text: string): string {
  return text
    .toLocaleLowerCase("tr")
    .replace(/ı/g, "i")
    .replace(/ş/g, "s")
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ö/g, "o")
    .replace(/\s+/g, " ")
    .trim()
}

function daysOfWeek(phrase: string): string | undefined {
  const folded = fold(phrase)
  if (GROUPS[folded]) return GROUPS[folded]
  const parts = folded.split(/\s*,\s*|\s+ve\s+|\s+and\s+|\s+/).filter(Boolean)
  if (!parts.length) return undefined
  const numbers: number[] = []
  for (const part of parts) {
    const day = DAYS[part]
    if (day === undefined) return undefined
    if (!numbers.includes(day)) numbers.push(day)
  }
  return numbers.sort((a, b) => a - b).join(",")
}

export function checkCron(cron: string): string | undefined {
  if (cron.split(" ").length !== 5) return "A cron expression has five fields: minute, hour, day of month, month, day of week."
  let job: Cron
  try {
    job = new Cron(cron, { timezone: TIMEZONE, paused: true })
  } catch (err) {
    return `Invalid cron expression: ${err instanceof Error ? err.message : String(err)}`
  }
  const runs = job.nextRuns(4)
  job.stop()
  if (!runs.length) return "This schedule never runs."
  for (let i = 1; i < runs.length; i++) {
    if (runs[i]!.getTime() - runs[i - 1]!.getTime() < MIN_INTERVAL_MS) return "Schedules may run at most every 15 minutes."
  }
  return undefined
}

export type ScheduleInput = Omit<Schedule, "id" | "createdAt" | "lastRunAt">

export function checkSchedule(input: unknown, agents: string[]): ScheduleInput {
  const u = (input ?? {}) as Record<string, unknown>
  const channel = typeof u.channel === "string" ? u.channel : ""
  if (!/^[CGDUW][A-Z0-9]{2,20}$/.test(channel)) throw new Error("No Slack channel")
  const cron = typeof u.cron === "string" ? u.cron.trim() : ""
  const error = checkCron(cron)
  if (error) throw new Error(error)
  const text = typeof u.text === "string" ? u.text.trim() : ""
  if (!text) throw new Error("No message to run")
  if (text.length > 4000) throw new Error("The message is over 4,000 characters")
  const agent = typeof u.agent === "string" ? u.agent : ""
  if (!agents.includes(agent)) throw new Error(`The agent \`${agent}\` cannot be scheduled`)
  const targets = Array.isArray(u.targets) ? u.targets : []
  if (!targets.every((t) => typeof t === "string" && /^[UW][A-Z0-9]{2,20}$/.test(t))) throw new Error("The people to send it to are not Slack users")
  const repo = typeof u.repo === "string" && u.repo ? u.repo : undefined
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`"${repo}" is not a repository`)
  return {
    channel,
    team: typeof u.team === "string" && u.team ? u.team : undefined,
    cron,
    label: typeof u.label === "string" && u.label.trim() ? u.label.trim() : cron,
    text,
    agent,
    repo,
    targets: [...new Set(targets as string[])],
    createdBy: typeof u.createdBy === "string" && u.createdBy ? u.createdBy : "admin",
    paused: u.paused === true ? true : undefined,
  }
}

export function parseWhen(input: string): When | { error: string } {
  const text = input.trim()
  const done = (cron: string, label: string, rest: string): When | { error: string } => {
    const error = checkCron(cron)
    return error ? { error } : { cron, label, rest: rest.trim() }
  }

  const quoted = text.match(/^["“”'‘’]([^"“”'‘’]+)["“”'‘’]\s+([\s\S]+)$/)
  if (quoted) {
    const cron = quoted[1]!.trim().replace(/\s+/g, " ")
    return done(cron, cron, quoted[2]!)
  }

  const hourly = text.match(/^(her saat|hourly)\s+([\s\S]+)$/i)
  if (hourly) return done("0 * * * *", hourly[1]!, hourly[2]!)

  const timed = text.match(/^(.+?)\s+(\d{1,2})[:.](\d{2})\s+([\s\S]+)$/)
  if (timed) {
    const days = daysOfWeek(timed[1]!)
    const hour = Number(timed[2])
    const minute = Number(timed[3])
    if (days && hour < 24 && minute < 60) {
      const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
      return done(`${minute} ${hour} * * ${days}`, `${timed[1]!.trim()} ${time}`, timed[4]!)
    }
  }

  return {
    error:
      'Start with when it runs: `weekdays 09:00`, `daily 18:30`, `monday 10:00`, `monday, thursday 14:00`, `hourly` (or in Turkish: `hafta içi 09:00`, `her gün 18:30`, `pazartesi 10:00`, `her saat`), or a cron expression in quotes such as `"0 9 * * 1-5"`.',
  }
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

function cronDays(field: string): number[] | undefined {
  if (field === "*") return [0, 1, 2, 3, 4, 5, 6]
  const days = new Set<number>()
  for (const part of field.split(",")) {
    const range = part.match(/^(\d)(?:-(\d))?$/)
    if (!range) return undefined
    const from = Number(range[1])
    const to = Number(range[2] ?? range[1])
    if (from > 7 || to > 7 || from > to) return undefined
    for (let d = from; d <= to; d++) days.add(d % 7)
  }
  return [...days].sort((a, b) => a - b)
}

export function describeCron(cron: string): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  const hourly = cron.match(/^(\d{1,2}) \* \* \* \*$/)
  if (hourly) return Number(hourly[1]) ? `Every hour at :${pad(Number(hourly[1]))}` : "Every hour"
  const timed = cron.match(/^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/)
  const days = timed ? cronDays(timed[3]!) : undefined
  if (!timed || !days?.length) return cron
  const time = `${pad(Number(timed[2]))}:${pad(Number(timed[1]))}`
  const key = days.join(",")
  if (key === "0,1,2,3,4,5,6") return `Every day at ${time}`
  if (key === "1,2,3,4,5") return `Weekdays at ${time}`
  if (key === "0,6") return `Weekends at ${time}`
  const names = [...days.filter((d) => d > 0), ...days.filter((d) => d === 0)].map((d) => DAY_NAMES[d]!)
  return `${names.length > 2 ? names.map((n) => n.slice(0, 3)).join(", ") : names.join(" and ")} at ${time}`
}

export function upcomingRuns(cron: string, count: number): Date[] {
  const job = new Cron(cron, { timezone: TIMEZONE, paused: true })
  const runs = job.nextRuns(count)
  job.stop()
  return runs
}

export function nextRun(cron: string): Date | undefined {
  const job = new Cron(cron, { timezone: TIMEZONE, paused: true })
  const next = job.nextRun() ?? undefined
  job.stop()
  return next
}

export function formatTime(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: TIMEZONE,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)
}
