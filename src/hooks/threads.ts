import { waited, type HookEvent } from "./catalog.ts"

export type ThreadRef = { channel: string; ts: string; source: "nucbot" | "linear" | "mention"; at: number }

export type Said = { channel: string; threadTs: string; ts: string; at: number; user: string; text: string }

export type SlackMessage = {
  channel?: string
  ts: string
  thread_ts?: string
  text?: string
  user?: string
  bot_id?: string
  subtype?: string
  bot_profile?: { name?: string } | null
  attachments?: unknown
  blocks?: unknown
}

const URL_ID = /linear\.app\/[\w-]+\/issue\/([A-Za-z][A-Za-z0-9]{0,9}-\d{1,7})/g
const BARE_ID = /(?:^|[^A-Za-z0-9/])([A-Z][A-Z0-9]{0,9})-(\d{1,7})(?![0-9])/g

export function issueIds(message: SlackMessage, teamKeys: Set<string>): { ids: string[]; linear: boolean } {
  const blob = JSON.stringify([message.text ?? "", message.attachments ?? null, message.blocks ?? null])
  const ids = new Set<string>()
  for (const m of blob.matchAll(URL_ID)) ids.add(m[1]!.toUpperCase())
  for (const m of (message.text ?? "").matchAll(BARE_ID)) if (teamKeys.has(m[1]!)) ids.add(`${m[1]}-${Number(m[2])}`)
  const linear = Boolean(message.bot_id) && (/linear/i.test(message.bot_profile?.name ?? "") || [...blob.matchAll(URL_ID)].length > 0)
  return { ids: [...ids], linear }
}

export function observe(
  threads: Record<string, ThreadRef>,
  channel: string,
  message: SlackMessage,
  teamKeys: Set<string>,
  now = Date.now(),
): string[] {
  const { ids, linear } = issueIds(message, teamKeys)
  if (!ids.length) return []
  const root = !message.thread_ts || message.thread_ts === message.ts
  const ts = message.thread_ts ?? message.ts
  const changed: string[] = []
  for (const id of ids) {
    const current = threads[id]
    if (linear && root) {
      if (current?.source === "nucbot" && current.channel === channel) continue
      threads[id] = { channel, ts, source: "linear", at: now }
      changed.push(id)
    } else if (!current || (current.source === "mention" && current.ts !== ts)) {
      threads[id] = { channel, ts, source: "mention", at: now }
      changed.push(id)
    }
  }
  return changed
}

export function prune(threads: Record<string, ThreadRef>, max = 5000) {
  const keys = Object.keys(threads)
  if (keys.length <= max) return
  keys
    .sort((a, b) => threads[a]!.at - threads[b]!.at)
    .slice(0, keys.length - max)
    .forEach((k) => delete threads[k])
}

function human(message: SlackMessage): boolean {
  return Boolean(message.user) && !message.bot_id && (!message.subtype || message.subtype === "thread_broadcast")
}

export function noteSaid(threads: Record<string, ThreadRef>, said: Record<string, Said>, channel: string, message: SlackMessage): string[] {
  if (!human(message)) return []
  const at = Math.round(Number(message.ts) * 1000)
  if (!Number.isFinite(at)) return []
  const threadTs = message.thread_ts ?? message.ts
  const text = (message.text ?? "").replace(/\s+/g, " ").trim()
  const changed: string[] = []
  for (const [id, ref] of Object.entries(threads)) {
    if (ref.channel !== channel || ref.ts !== threadTs || (said[id]?.at ?? 0) > at) continue
    said[id] = { channel, threadTs, ts: message.ts, at, user: message.user!, text: text.length > 200 ? `${text.slice(0, 197)}…` : text }
    changed.push(id)
  }
  return changed
}

export function pruneSaid(said: Record<string, Said>, now: number, maxAgeMs: number) {
  for (const [id, s] of Object.entries(said)) if (now - s.at > maxAgeMs) delete said[id]
}

export function stalledKey(id: string, said: Said): string {
  return `thread.stalled:${id}:${said.ts}`
}

export function stalledEvent(id: string, said: Said, now: number): HookEvent {
  const waiting = waited(now - said.at)
  return {
    type: "thread.stalled",
    key: stalledKey(id, said),
    at: now,
    summary: `Nothing moved on GitHub for ${id} in the ${waiting} since the last message in its thread`,
    issueId: id,
    team: id.split("-")[0],
    vars: { author: `<@${said.user}>`, message: said.text, waiting },
  }
}
