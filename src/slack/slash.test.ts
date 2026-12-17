import { expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import path from "node:path"
import { SLASH_COMMANDS, slackReplyContext } from "./bot.ts"

const root = path.join(import.meta.dir, "..", "..")

test("every slash command NucBot answers is in the Slack manifest, and the other way round", async () => {
  const manifest = Bun.YAML.parse(await Bun.file(path.join(root, "deploy", "slack-manifest.yml")).text()) as { features: { slash_commands: { command: string }[] } }
  const declared = manifest.features.slash_commands.map((c) => c.command).sort()
  expect(declared).toEqual(["nucbot", ...SLASH_COMMANDS].map((n) => `/${n}`).sort())
})

test("each slash command is a NucBot command or schedule", () => {
  const commands = readdirSync(path.join(root, "engine", "command")).map((f) => f.replace(/\.md$/, ""))
  for (const name of SLASH_COMMANDS) expect(name === "schedule" || name === "land" || commands.includes(name)).toBe(true)
})

test("Slack replies use bullets and only the workspace's current NucBot emojis", () => {
  const context = slackReplyContext({ "nucbot-heart-merge": "https://emoji/merge", "nucbot-walk-in": "https://emoji/walk", party: "https://emoji/party" })
  expect(context).toContain("Use `•` bullets")
  expect(context).toContain(":nucbot-heart-merge: :nucbot-walk-in:")
  expect(context).not.toContain(":party:")
})

test("Slack replies fall back to standard emojis when the custom list is unavailable", () => {
  const context = slackReplyContext()
  expect(context).toContain("never invent custom emoji names")
  expect(context).toContain("use standard Slack emojis")
  expect(context).not.toContain("Available NucBot custom emojis:")
})
