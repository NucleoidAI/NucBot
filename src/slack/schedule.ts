import { Cron } from "croner"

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
