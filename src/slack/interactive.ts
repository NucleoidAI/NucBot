import type { types } from "@slack/bolt"

export const ACTION = {
  stop: "nucbot_stop",
  retry: "nucbot_retry",
  land: "nucbot_land",
  link: "nucbot_link",
  card: "nucbot_card",
  permission: "nucbot_permission",
  suggestion: "nucbot_suggestion_card",
} as const

export const SHORTCUT = {
  bugMessage: "nucbot_bug_message",
  featureMessage: "nucbot_feature_message",
  summarize: "nucbot_summarize_thread",
  ask: "nucbot_ask_message",
  bug: "nucbot_bug",
  schedule: "nucbot_schedule",
  land: "nucbot_land",
} as const

export const VIEW = {
  bug: "nucbot_bug_view",
  feature: "nucbot_feature_view",
  ask: "nucbot_ask_view",
  schedule: "nucbot_schedule_view",
  land: "nucbot_land_view",
} as const

export type Origin = { channel?: string; ts?: string; threadTs?: string; quote?: string }

export type CardRow = { identifier: string; title: string; url: string; state?: string; assignee?: string }

export type CardVerb = "assign" | "start" | "nucbot"

type Values = Record<string, Record<string, { value?: string | null; selected_option?: { value: string } | null; selected_options?: { value: string }[]; selected_time?: string | null; selected_conversation?: string | null; selected_users?: string[] }>>

const plain = (text: string) => ({ type: "plain_text" as const, text, emoji: true })

const MAX_INPUT = 2900

const DAYS: [string, string][] = [
  ["1", "Monday"],
  ["2", "Tuesday"],
  ["3", "Wednesday"],
  ["4", "Thursday"],
  ["5", "Friday"],
  ["6", "Saturday"],
  ["0", "Sunday"],
]

const PRIORITIES = ["Urgent", "High", "Medium", "Low"]

function clip(text: string, size = MAX_INPUT): string {
  return text.length > size ? `${text.slice(0, size - 1)}…` : text
}

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

export function stopBlock(key: string): types.KnownBlock {
  return { type: "actions", elements: [{ type: "button", action_id: ACTION.stop, text: plain("Stop"), style: "danger", value: key }] }
}

export function summaryBlock(options: { retry?: string; cardUrl?: string; land?: string; branch?: string }): types.KnownBlock | undefined {
  const elements: types.Button[] = []
  if (options.retry) elements.push({ type: "button", action_id: ACTION.retry, text: plain("Retry"), value: options.retry })
  if (options.cardUrl) elements.push({ type: "button", action_id: ACTION.link, text: plain("Open in Linear"), url: options.cardUrl })
  if (options.land)
    elements.push({
      type: "button",
      action_id: ACTION.land,
      text: plain("Deploy to land"),
      value: options.land,
      confirm: {
        title: plain("Deploy to land?"),
        text: { type: "mrkdwn", text: "This deploys the card's branch to land with the repository's workflow." },
        confirm: plain("Deploy"),
        deny: plain("Cancel"),
      },
    })
  return elements.length ? { type: "actions", elements } : undefined
}

export function cardIdentifiers(text: string, limit = 15): string[] {
  const found: string[] = []
  for (const m of text.matchAll(/(?<![A-Za-z0-9-])([A-Z][A-Z0-9]{1,6}-\d{1,6})(?![A-Za-z0-9])/g)) {
    if (!found.includes(m[1]!)) found.push(m[1]!)
    if (found.length >= limit) break
  }
  return found
}

export function cardBlocks(cards: CardRow[], canGive: boolean): { text: string; blocks: types.KnownBlock[] } {
  const options = (id: string): types.PlainTextOption[] => [
    { text: plain("Assign to me"), value: `assign|${id}` },
    { text: plain("Move to In Progress"), value: `start|${id}` },
    ...(canGive ? [{ text: plain("Give to NucBot"), value: `nucbot|${id}` }] : []),
  ]
  const blocks: types.KnownBlock[] = [{ type: "context", elements: [{ type: "mrkdwn", text: "Act on these cards from here:" }] }]
  for (const card of cards.slice(0, 20)) {
    const details = [card.state, card.assignee ?? "nobody"].filter(Boolean).join(" · ")
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `<${card.url}|${card.identifier}> ${escape(clip(card.title, 120))}\n${escape(details)}` },
      accessory: { type: "overflow", action_id: ACTION.card, options: options(card.identifier) },
    })
  }
  return { text: "Act on these cards", blocks }
}

export function parseCardChoice(value: string): { verb: CardVerb; id: string } | undefined {
  const [verb, id] = value.split("|")
  if (!id || !["assign", "start", "nucbot"].includes(verb!)) return undefined
  return { verb: verb as CardVerb, id }
}

function describePermission(agent: string, permission: string, patterns: string[]): string {
  const what = patterns.filter(Boolean).slice(0, 5).map((p) => `\`${clip(p, 200).replace(/`/g, "'")}\``)
  return `*${agent}* wants to use *${escape(permission)}*${what.length ? `: ${what.join(", ")}` : ""}`
}

export function permissionPrompt(id: string, agent: string, permission: string, patterns: string[], owner?: string): { text: string; blocks: types.KnownBlock[] } {
  const who = owner ? `<@${owner}>, approve it?` : "Anyone who can use this agent can approve it."
  return {
    text: `${agent} is waiting for approval`,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `:lock: ${describePermission(agent, permission, patterns)}\n${who}` } },
      {
        type: "actions",
        elements: [
          { type: "button", action_id: ACTION.permission, text: plain("Allow once"), style: "primary", value: `${id}|once` },
          { type: "button", action_id: ACTION.permission, text: plain("Always allow here"), value: `${id}|always` },
          { type: "button", action_id: ACTION.permission, text: plain("Deny"), style: "danger", value: `${id}|reject` },
        ],
      },
    ],
  }
}

export function permissionAnswered(agent: string, permission: string, patterns: string[], reply: "once" | "always" | "reject", by?: string): { text: string; blocks: types.KnownBlock[] } {
  const verdict =
    reply === "once" ? ":white_check_mark: Allowed once" : reply === "always" ? ":white_check_mark: Allowed for the rest of this thread" : by ? ":no_entry: Denied" : ":no_entry: Not answered in time, denied"
  const text = `${verdict}${by ? ` by <@${by}>` : ""}`
  return {
    text,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `:lock: ${describePermission(agent, permission, patterns)}` } },
      { type: "context", elements: [{ type: "mrkdwn", text }] },
    ],
  }
}

export function parsePermissionChoice(value: string): { id: string; reply: "once" | "always" | "reject" } | undefined {
  const cut = value.lastIndexOf("|")
  const reply = value.slice(cut + 1)
  if (cut <= 0 || !["once", "always", "reject"].includes(reply)) return undefined
  return { id: value.slice(0, cut), reply: reply as "once" | "always" | "reject" }
}

export function draftBlocks(key: string, title: string, description: string, author: string): { text: string; blocks: types.KnownBlock[] } {
  return {
    text: `Draft card: ${title}`,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${escape(clip(title, 200))}*\n${escape(clip(description, 2800))}` } },
      {
        type: "actions",
        elements: [{ type: "button", action_id: ACTION.suggestion, text: plain("Create the card"), style: "primary", value: key }],
      },
      { type: "context", elements: [{ type: "mrkdwn", text: `<@${author}> can open it, or answer here to change it.` }] },
    ],
  }
}

export function draftClosed(title: string, description: string, note: string): { text: string; blocks: types.KnownBlock[] } {
  return {
    text: `Draft card: ${title}`,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${escape(clip(title, 200))}*\n${escape(clip(description, 2800))}` } },
      { type: "context", elements: [{ type: "mrkdwn", text: note }] },
    ],
  }
}

export function encodeOrigin(origin: Origin): string {
  return JSON.stringify({ ...origin, quote: origin.quote ? clip(origin.quote, 1500) : undefined })
}

export function decodeOrigin(text: string | undefined): Origin {
  try {
    const value = JSON.parse(text || "{}") as Origin
    return typeof value === "object" && value ? value : {}
  } catch {
    return {}
  }
}

function textInput(blockId: string, label: string, options: { multiline?: boolean; optional?: boolean; initial?: string; placeholder?: string; hint?: string } = {}): types.InputBlock {
  return {
    type: "input",
    block_id: blockId,
    optional: options.optional,
    label: plain(label),
    ...(options.hint ? { hint: plain(options.hint) } : {}),
    element: {
      type: "plain_text_input",
      action_id: "value",
      multiline: options.multiline,
      max_length: MAX_INPUT,
      ...(options.initial ? { initial_value: clip(options.initial) } : {}),
      ...(options.placeholder ? { placeholder: plain(options.placeholder) } : {}),
    },
  }
}

function modal(callbackId: string, title: string, submit: string, origin: Origin, blocks: types.KnownBlock[]): types.ModalView {
  return { type: "modal", callback_id: callbackId, private_metadata: encodeOrigin(origin), title: plain(title), submit: plain(submit), close: plain("Cancel"), blocks }
}

function quoteBlock(quote?: string): types.KnownBlock[] {
  if (!quote) return []
  return [{ type: "context", elements: [{ type: "mrkdwn", text: `> ${escape(clip(quote, 600)).replace(/\n/g, "\n> ")}` }] }]
}

export function bugView(origin: Origin): types.ModalView {
  return modal(VIEW.bug, "Report a bug", "Report", origin, [
    textInput("title", "Title", { optional: true, placeholder: "A short summary; NucBot writes one if you leave it empty" }),
    textInput("details", "What is broken", { multiline: true, initial: origin.quote, placeholder: "What happens, where, and how to reproduce it" }),
    {
      type: "input",
      block_id: "priority",
      optional: true,
      label: plain("Priority"),
      element: { type: "static_select", action_id: "value", placeholder: plain("Let NucBot decide"), options: PRIORITIES.map((p) => ({ text: plain(p), value: p })) },
    },
  ])
}

export function featureView(origin: Origin): types.ModalView {
  return modal(VIEW.feature, "Request a feature", "Send", origin, [
    textInput("what", "What you want", { multiline: true, initial: origin.quote, placeholder: "What should NucBot's team build?" }),
    textInput("why", "Why", { multiline: true, optional: true, placeholder: "Who needs it and what it solves" }),
  ])
}

export function askView(origin: Origin): types.ModalView {
  return modal(VIEW.ask, "Ask NucBot", "Ask", origin, [
    ...quoteBlock(origin.quote),
    textInput("question", "Your question", { multiline: true, placeholder: "What do you want to know about this message?" }),
  ])
}

export function scheduleView(): types.ModalView {
  return modal(VIEW.schedule, "Schedule a message", "Schedule", {}, [
    {
      type: "input",
      block_id: "channel",
      label: plain("Channel"),
      element: {
        type: "conversations_select",
        action_id: "value",
        default_to_current_conversation: true,
        filter: { include: ["public", "private"], exclude_bot_users: true },
        placeholder: plain("Where it runs"),
      },
    },
    {
      type: "input",
      block_id: "days",
      label: plain("Days"),
      element: {
        type: "checkboxes",
        action_id: "value",
        options: DAYS.map(([value, name]) => ({ text: plain(name), value })),
        initial_options: DAYS.slice(0, 5).map(([value, name]) => ({ text: plain(name), value })),
      },
    },
    { type: "input", block_id: "time", label: plain("Time"), element: { type: "timepicker", action_id: "value", initial_time: "09:00" } },
    textInput("text", "Message", { placeholder: "/standup", hint: "A command such as /standup or /stale, or any message for NucBot" }),
    {
      type: "input",
      block_id: "targets",
      optional: true,
      label: plain("Send to people instead"),
      hint: plain("Leave empty to post in the channel; pick people to send it to their DMs"),
      element: { type: "multi_users_select", action_id: "value", placeholder: plain("Nobody") },
    },
  ])
}

export function landView(origin: Origin, repos: string[]): types.ModalView {
  if (!repos.length)
    return {
      type: "modal",
      title: plain("Deploy to land"),
      close: plain("Close"),
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "Deploying to land is not set up on this server (`NUCBOT_LAND_WORKFLOWS`)." } }],
    }
  const options = repos.map((r) => ({ text: plain(r), value: r }))
  return modal(VIEW.land, "Deploy to land", "Deploy", origin, [
    {
      type: "input",
      block_id: "repo",
      label: plain("Repository"),
      element: { type: "static_select", action_id: "value", options, ...(options.length === 1 ? { initial_option: options[0] } : {}) },
    },
    textInput("branch", "Branch", { placeholder: "main, gre-32-dialog-colors, …" }),
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: "Runs the repository's deploy workflow on the branch with `environment: land`. Land is shared: the branch stays there until the next deploy." }],
    },
  ])
}

export function readLand(values: Values) {
  return { repo: values.repo?.value?.selected_option?.value ?? "", branch: text(values, "branch") }
}

const text = (values: Values, block: string) => (values[block]?.value?.value ?? "").trim()

export function readBug(values: Values) {
  return { title: text(values, "title"), details: text(values, "details"), priority: values.priority?.value?.selected_option?.value }
}

export function bugText(input: { title: string; details: string; priority?: string; link?: string }): string {
  return [
    `/bug ${input.title || input.details}`,
    input.title ? input.details : "",
    [input.priority ? `Priority: ${input.priority}` : "", input.link ? `Reported from Slack: ${input.link}` : ""].filter(Boolean).join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function readFeature(values: Values) {
  return { what: text(values, "what"), why: text(values, "why") }
}

export function featureText(input: { what: string; why: string; link?: string }): string {
  return [`/feature ${input.what}`, input.why ? `Why: ${input.why}` : "", input.link ? `Requested from Slack: ${input.link}` : ""].filter(Boolean).join("\n\n")
}

export function askText(question: string, link?: string, quote?: string): string {
  const about = [link ? `This is about this Slack message: ${link}` : "", quote ? `It says:\n> ${quote.replace(/\n/g, "\n> ")}` : ""].filter(Boolean).join("\n")
  return [question, about].filter(Boolean).join("\n\n")
}

export function summarizeText(link: string): string {
  return `Summarize this Slack thread for me: ${link}\nSay what was decided, what is still open and who owns each open item.`
}

export function readSchedule(values: Values) {
  return {
    channel: values.channel?.value?.selected_conversation ?? "",
    days: (values.days?.value?.selected_options ?? []).map((o) => o.value),
    time: values.time?.value?.selected_time ?? "",
    text: text(values, "text"),
    targets: values.targets?.value?.selected_users ?? [],
  }
}

export function scheduleCron(days: string[], time: string): string | undefined {
  const m = time.match(/^(\d{1,2}):(\d{2})$/)
  const picked = [...new Set(days.filter((d) => /^[0-6]$/.test(d)).map(Number))].sort((a, b) => a - b)
  if (!m || !picked.length) return undefined
  return `${Number(m[2])} ${Number(m[1])} * * ${picked.length === 7 ? "*" : picked.join(",")}`
}
