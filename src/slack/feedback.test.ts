import { expect, test } from "bun:test"
import { cardDescription, cardTitle, draftPrompt, featureRequest, feedbackKind, isApproval, isReplyTo, liveFallback, livePrompt, mentionedUsers, parseDraftReply, slackToMarkdown } from "./feedback.ts"

test("top-level messages from people are suggestions, #feature ones feature requests", () => {
  expect(feedbackKind({ ts: "1.1", user: "U1", text: "Let the mentor summarize Granola meetings" })).toBe("suggestion")
  expect(feedbackKind({ ts: "1.1", user: "U1", text: "#feature dark mode for the dashboard" })).toBe("feature")
  expect(feedbackKind({ ts: "1.1", user: "U1", text: "<#C123|feature> dark mode" })).toBe("feature")
  expect(feedbackKind({ ts: "1.1", user: "U1", text: "#features are great" })).toBe("suggestion")
})

test("replies, bots, edits, empty messages and messages to NucBot are not feedback", () => {
  expect(feedbackKind({ ts: "2.1", thread_ts: "1.1", user: "U1", text: "agree" })).toBeUndefined()
  expect(feedbackKind({ ts: "1.1", thread_ts: "1.1", user: "U1", text: "root with replies" })).toBe("suggestion")
  expect(feedbackKind({ ts: "1.1", bot_id: "B1", text: "bot" })).toBeUndefined()
  expect(feedbackKind({ ts: "1.1", user: "U1", subtype: "channel_join", text: "joined" })).toBeUndefined()
  expect(feedbackKind({ ts: "1.1", user: "U1", text: "  " })).toBeUndefined()
  expect(feedbackKind({ ts: "1.1", user: "U1", text: "<@UBOT> what is this channel?" }, "UBOT")).toBeUndefined()
})

test("feature requests lose their tag", () => {
  expect(featureRequest("#feature  dark mode")).toBe("dark mode")
  expect(featureRequest("<#C123|feature> dark mode")).toBe("dark mode")
})

test("thumbs up and emoji named ok or nice approve", () => {
  for (const r of ["+1", "thumbsup", "+1::skin-tone-3", "ok", "ok_hand", "ok_hand::skin-tone-4", "ok_woman", "okay", "nice", "nice-job", "very_nice", "NICE"]) expect(isApproval(r)).toBe(true)
  for (const r of ["-1", "heart", "+100", "broken_heart", "book", "cookie", "smoking", "joker", "+1::skin-tone-9"]) expect(isApproval(r)).toBe(false)
})

test("replies from people in a thread point at the suggestion", () => {
  expect(isReplyTo({ ts: "2.1", thread_ts: "1.1", user: "U1", text: "yes" })).toBe("1.1")
  expect(isReplyTo({ ts: "1.1", thread_ts: "1.1", user: "U1", text: "root" })).toBeUndefined()
  expect(isReplyTo({ ts: "2.1", thread_ts: "1.1", bot_id: "B1", text: "bot" })).toBeUndefined()
  expect(isReplyTo({ ts: "2.1", thread_ts: "1.1", user: "U1", subtype: "message_changed", text: "edit" })).toBeUndefined()
})

test("the agent's reply splits into the message and its draft", () => {
  const draft = parseDraftReply('<@U1> Şöyle bir taslak hazırladım, uygun mu?\n\n```json\n{"status":"draft","title":"Show PRs in standups","description":"- list open PRs"}\n```')
  expect(draft).toEqual({ message: "<@U1> Şöyle bir taslak hazırladım, uygun mu?", status: "draft", title: "Show PRs in standups", description: "- list open PRs" })
  expect(parseDraftReply('Sorular:\n1. Hangi kanal?\n```json\n{"status":"questions"}\n```')).toEqual({ message: "Sorular:\n1. Hangi kanal?", status: "questions" })
  expect(parseDraftReply('Tamam!\n```json\n{"status":"confirmed"}\n```')).toEqual({ message: "Tamam!", status: "confirmed" })
  expect(parseDraftReply('x\n```json\n{"status":"draft","title":"","description":"d"}\n```')).toEqual({ message: "x" })
  expect(parseDraftReply("x\n```json\nnot json\n```")).toEqual({ message: "x" })
  expect(parseDraftReply('m\n```json\n{"status":"draft",\n "title":"T",\n "description":"line one\nline \\"two\\"\tend"}\n```')).toEqual({
    message: "m",
    status: "draft",
    title: "T",
    description: 'line one\nline "two"\tend',
  })
  expect(parseDraftReply("just text")).toEqual({ message: "just text" })
  expect(parseDraftReply('```json\n{"a":1}\n```\nmid\n```json\n{"status":"questions"}\n```').status).toBe("questions")
})

test("cards are named for NucBot and carry where they came from", () => {
  expect(cardTitle("Show PRs in standups")).toBe("NucBot: Show PRs in standups")
  expect(cardTitle("NucBot shows PRs")).toBe("NucBot shows PRs")
  expect(cardTitle("x".repeat(100)).length).toBe(90)
  const description = cardDescription({ description: "Do it.", text: "a\nb", author: "Ayşe", approver: "Can", link: "https://s/l", repo: "NucleoidAI/NucBot" })
  expect(description.startsWith("Do it.")).toBe(true)
  expect(description).toContain("suggested by Ayşe ([thread](https://s/l)), approved by Can.")
  expect(description).toContain("> a\n> b")
  expect(description.endsWith("Repository: NucleoidAI/NucBot")).toBe(true)
})

test("prompts ask for English cards in the person's language and a playful merge note", () => {
  const prompt = draftPrompt({ text: "PR'ları da göster", author: "U1", repo: "NucleoidAI/NucBot" })
  expect(prompt).toContain("<@U1>")
  expect(prompt).toContain("in English")
  expect(prompt).toContain("> PR'ları da göster")
  expect(livePrompt({ author: "U1", pr: "<u|#9>", card: "GRE-9" })).toContain("live")
  expect(liveFallback("U1", "<u|#9>")).toStartWith("<@U1> <u|#9> is live")
})

test("a suggestion's Slack text becomes plain markdown for the card", () => {
  const text = "<@U0993H2GXUK> yazıları kısa olsun\n\nsee <#C123|dev>, <https://x.dev/a|the doc> and <https://x.dev/b> &amp; <!here> &lt;3"
  expect(mentionedUsers(text + " <@U0993H2GXUK> <@U2|ali>")).toEqual(["U0993H2GXUK", "U2"])
  expect(slackToMarkdown(text, { U0993H2GXUK: "canmingir" })).toBe(
    "@canmingir yazıları kısa olsun\n\nsee #dev, [the doc](https://x.dev/a) and https://x.dev/b & @here <3",
  )
  expect(slackToMarkdown("<@U9>")).toBe("@U9")
  const description = cardDescription({ description: "d", text: "a\n\nb", author: "x", approver: "y", repo: "o/r" })
  expect(description).toContain("> a\n>\n> b")
})
