import { expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import path from "node:path"
import { SLASH_COMMANDS } from "./bot.ts"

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
