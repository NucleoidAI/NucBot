export type FeedbackMessage = { ts: string; thread_ts?: string; user?: string; bot_id?: string; subtype?: string; text?: string }

export type DraftReply =
  | { message: string; status: "questions" }
  | { message: string; status: "draft"; title: string; description: string }
  | { message: string; status: "confirmed" }
  | { message: string; status?: undefined }

const FEATURE = /^\s*(?:#feature\b|<#[A-Z0-9]+\|feature>)\s*/i

export function feedbackKind(message: FeedbackMessage, botUser?: string): "feature" | "suggestion" | undefined {
  if (message.bot_id || message.subtype || !message.user) return undefined
  if (message.thread_ts && message.thread_ts !== message.ts) return undefined
  const text = (message.text ?? "").trim()
  if (!text) return undefined
  if (botUser && text.includes(`<@${botUser}>`)) return undefined
  return FEATURE.test(text) ? "feature" : "suggestion"
}

export function isReplyTo(message: FeedbackMessage): string | undefined {
  if (message.bot_id || message.subtype || !message.user || !(message.text ?? "").trim()) return undefined
  return message.thread_ts && message.thread_ts !== message.ts ? message.thread_ts : undefined
}

export function featureRequest(text: string): string {
  return text.replace(FEATURE, "").trim()
}

export function isApproval(reaction: string): boolean {
  const name = reaction.toLowerCase().replace(/::skin-tone-[2-6]$/, "")
  if (name === "+1" || name === "thumbsup") return true
  if (name.includes("nice")) return true
  return name.split(/[_\-+]/).some((part) => /^(?:ok|okay|okey)$/.test(part))
}

function quote(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((l) => (l.trim() ? `> ${l}` : ">"))
    .join("\n")
}

export function mentionedUsers(text: string): string[] {
  return [...new Set([...text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]!))]
}

export function slackToMarkdown(text: string, names: Record<string, string> = {}): string {
  return text
    .replace(/<@([A-Z0-9]+)(?:\|([^>]*))?>/g, (_, id: string, label?: string) => `@${names[id] ?? label ?? id}`)
    .replace(/<#[A-Z0-9]+\|([^>]*)>/g, (_, name: string) => `#${name}`)
    .replace(/<#([A-Z0-9]+)>/g, (_, id: string) => `#${id}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, (_, who: string) => `@${who}`)
    .replace(/<!subteam\^[A-Z0-9]+\|([^>]*)>/g, (_, name: string) => name)
    .replace(/<((?:https?|mailto):[^>|]+)\|([^>]*)>/g, (_, url: string, label: string) => `[${label}](${url})`)
    .replace(/<((?:https?|mailto):[^>]+)>/g, (_, url: string) => url)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
}

export function draftPrompt(input: { text: string; author: string; repo: string }): string {
  return [
    `Someone suggested a change to NucBot itself (this Slack bot and its agents, repository ${input.repo}) in the #nucbot-feedback channel, and the team approved it with a reaction. Turn it into a Linear card for NucBot's coder, together with the person who suggested it, <@${input.author}>. This thread is the suggestion's thread.`,
    `The suggestion:\n${quote(input.text)}`,
    [
      "How to work:",
      `- Talk to <@${input.author}> in the language they wrote in, and start your message with their mention. Write the card's title and description in English.`,
      "- When something is unclear enough that the coder could build the wrong thing, ask at most three short questions, using bullets for more than one, then stop.",
      "- Otherwise write a draft: a title of at most 70 characters, and a description that says what should change, why, and how to tell it is done, in short markdown. Do not plan the code. You may read NucBot's Slack channels if it helps; do not write to Linear: the service opens the card.",
      "- Every later message in this thread is the person's answer or a change they want: write a new draft that takes it in.",
      "- When the person clearly says the last draft is fine, confirm it.",
      "- Keep your message to one or two short sentences and add a fitting emoji, including an available NucBot custom emoji. Do not repeat the draft in it: the service shows the draft under your message with a button to open the card.",
      '- End your reply with exactly one fenced `json` block and nothing after it, one of: `{"status":"questions"}`, `{"status":"draft","title":"…","description":"…"}`, `{"status":"confirmed"}`.',
    ].join("\n"),
  ].join("\n\n")
}

export function livePrompt(input: { author: string; pr: string; card: string }): string {
  return [
    `The pull request for this suggestion was merged and NucBot now runs it: ${input.pr} (card ${input.card}).`,
    `Write one short, playful sentence for this thread in its language: start with <@${input.author}>'s mention, say the feature is live and you can already feel the difference, thank them for the idea, and add a fitting NucBot custom emoji from the available list. Your whole reply is posted as the message: no json block, nothing before or after it.`,
  ].join("\n\n")
}

export function liveFallback(author: string, pr: string): string {
  return `<@${author}> ${pr} is live: I've changed a little :smile: I can already feel the difference, thanks for the idea! :sparkles:`
}

function lenientJson(raw: string): unknown {
  let out = ""
  let inString = false
  let escaped = false
  for (const ch of raw) {
    if (inString && !escaped && (ch === "\n" || ch === "\r" || ch === "\t")) {
      out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : "\\t"
      continue
    }
    if (ch === '"' && !escaped) inString = !inString
    escaped = inString && ch === "\\" && !escaped
    out += ch
  }
  return JSON.parse(out)
}

export function parseDraftReply(text: string): DraftReply {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)]
  const last = blocks.at(-1)
  if (!last) return { message: text.trim() }
  const message = (text.slice(0, last.index) + text.slice(last.index! + last[0].length)).trim()
  let value: { status?: string; title?: unknown; description?: unknown }
  try {
    value = lenientJson(last[1]!) as typeof value
  } catch {
    return { message }
  }
  if (value.status === "questions" || value.status === "confirmed") return { message, status: value.status }
  if (value.status === "draft" && typeof value.title === "string" && typeof value.description === "string" && value.title.trim() && value.description.trim())
    return { message, status: "draft", title: value.title.trim(), description: value.description.trim() }
  return { message }
}

export function cardTitle(title: string): string {
  const plain = title.replace(/\s+/g, " ").trim()
  const named = /^nucbot\b/i.test(plain) ? plain : `NucBot: ${plain}`
  return named.length > 90 ? `${named.slice(0, 89)}…` : named
}

export function cardDescription(input: { description: string; text: string; author: string; approver: string; link?: string; repo: string }): string {
  return [
    input.description.trim(),
    "---",
    `From the #nucbot-feedback channel in Slack: suggested by ${input.author}${input.link ? ` ([thread](${input.link}))` : ""}, approved by ${input.approver}.`,
    quote(input.text),
    "Keep NucBot's permission rules, deploy scripts and safety checks as they are unless the card is about them.",
    `Repository: ${input.repo}`,
  ].join("\n\n")
}
