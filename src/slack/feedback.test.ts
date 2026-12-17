import { expect, test } from "bun:test"
import { featureRequest, feedbackKind, isApproval, suggestionDescription, suggestionTitle } from "./feedback.ts"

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

test("a suggestion becomes a card title and description", () => {
  expect(suggestionTitle("\n  <@U1|halil> wants the <https://x.dev|docs> link\nsecond line")).toBe("NucBot: @halil wants the docs link")
  expect(suggestionTitle("x".repeat(100))).toBe(`NucBot: ${"x".repeat(79)}…`)
  const description = suggestionDescription({ text: "a\nb", author: "Ayşe", approver: "Can", link: "https://s/l", repo: "NucleoidAI/NucBot" })
  expect(description).toContain("> a\n> b")
  expect(description).toContain("Suggested by Ayşe ([Slack](https://s/l)), approved with 👍 by Can.")
  expect(description.endsWith("Repository: NucleoidAI/NucBot")).toBe(true)
})
