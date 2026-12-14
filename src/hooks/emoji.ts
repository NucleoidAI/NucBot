import STANDARD from "./emoji.json"

export type CustomEmoji = Record<string, string>

export type EmojiView = { url?: string; char?: string }

const standard = STANDARD as Record<string, string>

export function emojiNames(text: string): string[] {
  return [...new Set([...text.matchAll(/:([a-z0-9_+'-]+):/g)].map((m) => m[1]!))]
}

export function resolveEmoji(name: string, custom: CustomEmoji = {}): EmojiView | undefined {
  let current = name
  for (let hop = 0; hop < 5; hop++) {
    const value = custom[current]
    if (!value) break
    if (!value.startsWith("alias:")) return { url: value }
    current = value.slice("alias:".length)
  }
  const char = standard[current]
  return char ? { char } : undefined
}

export function unknownEmoji(text: string, custom: CustomEmoji | undefined): string[] {
  if (!custom) return []
  return emojiNames(text).filter((n) => !resolveEmoji(n, custom))
}

export function emojiViews(text: string, custom: CustomEmoji | undefined): Record<string, EmojiView> {
  const out: Record<string, EmojiView> = {}
  for (const name of emojiNames(text)) {
    const view = resolveEmoji(name, custom)
    if (view) out[name] = view
  }
  return out
}

export function unknownEmojiMessage(names: string[]): string {
  const list = names.map((n) => `:${n}:`).join(", ")
  return names.length === 1
    ? `Slack has no ${list} emoji: check the name in Slack's emoji picker`
    : `Slack has no ${list} emoji: check the names in Slack's emoji picker`
}
