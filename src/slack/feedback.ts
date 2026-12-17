export type FeedbackMessage = { ts: string; thread_ts?: string; user?: string; bot_id?: string; subtype?: string; text?: string }

const FEATURE = /^\s*(?:#feature\b|<#[A-Z0-9]+\|feature>)\s*/i

export function feedbackKind(message: FeedbackMessage, botUser?: string): "feature" | "suggestion" | undefined {
  if (message.bot_id || message.subtype || !message.user) return undefined
  if (message.thread_ts && message.thread_ts !== message.ts) return undefined
  const text = (message.text ?? "").trim()
  if (!text) return undefined
  if (botUser && text.includes(`<@${botUser}>`)) return undefined
  return FEATURE.test(text) ? "feature" : "suggestion"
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

export function suggestionTitle(text: string): string {
  const line =
    text
      .replace(/<@[A-Z0-9]+(?:\|([^>]+))?>/g, (_, name: string | undefined) => (name ? `@${name}` : ""))
      .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
      .replace(/<([^|>]+)\|([^>]+)>/g, "$2")
      .replace(/<([^>]+)>/g, "$1")
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? ""
  const plain = line.replace(/\s+/g, " ")
  const title = plain.length > 80 ? `${plain.slice(0, 79)}…` : plain
  return `NucBot: ${title || "suggestion from Slack"}`
}

export function suggestionDescription(input: { text: string; author: string; approver: string; link?: string; repo: string }): string {
  const quoted = input.text
    .trim()
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n")
  return [
    `A suggestion for NucBot itself, from the #nucbot-feedback channel in Slack.`,
    quoted,
    `Suggested by ${input.author}${input.link ? ` ([Slack](${input.link}))` : ""}, approved with 👍 by ${input.approver}.`,
    `Change NucBot to do this, and keep its permission rules, deploy scripts and safety checks as they are unless the suggestion is about them.`,
    `Repository: ${input.repo}`,
  ].join("\n\n")
}
