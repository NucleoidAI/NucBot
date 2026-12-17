import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { GitHubAccount } from "../github/account.ts"
import { emojiNames, resolveEmoji, unknownEmoji } from "./emoji.ts"
import { Hooks, type HookBot } from "./service.ts"

const CUSTOM = { shipit: "https://emoji.slack-edge.com/T1/shipit/abc.png", squirrel: "alias:shipit", yes: "alias:white_check_mark" }

test("emoji names come from :name: and skip links", () => {
  expect(emojiNames(":tada: {actor} merged :shipit::shipit: <https://x.dev|x>")).toEqual(["tada", "shipit"])
  expect(emojiNames(":+1::skin-tone-3: see https://github.com")).toEqual(["+1", "skin-tone-3"])
})

test("emoji resolve to custom images, aliases and standard characters", () => {
  expect(resolveEmoji("shipit", CUSTOM)).toEqual({ url: CUSTOM.shipit })
  expect(resolveEmoji("squirrel", CUSTOM)).toEqual({ url: CUSTOM.shipit })
  expect(resolveEmoji("yes", CUSTOM)).toEqual({ char: "✅" })
  expect(resolveEmoji("tada")).toEqual({ char: "🎉" })
  expect(resolveEmoji("shipitt", CUSTOM)).toBeUndefined()
  expect(unknownEmoji(":tada: :shipit: :shipitt:", CUSTOM)).toEqual(["shipitt"])
  expect(unknownEmoji(":shipitt:", undefined)).toEqual([])
})

test("hooks refuse an unknown emoji, check again with a fresh list, and preview emoji", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hooks-emoji-"))
  let list: Record<string, string> | undefined = { ...CUSTOM }
  const fetched: boolean[] = []
  const bot: HookBot = {
    postMessage: async () => "1.1",
    runHookAgent: async () => undefined,
    channelHistory: async () => [],
    customEmoji: async (fresh) => {
      fetched.push(Boolean(fresh))
      return list
    },
  }
  const hooks = new Hooks({ file: path.join(dir, "hooks.json"), bot, github: new GitHubAccount({}), agents: [], env: {} })
  const hook = (text: string) => ({ name: "Merged", event: "pr.merged", filter: {}, target: { kind: "channel", channel: "C0DEV" }, action: { kind: "template", text } })

  await expect(hooks.create(hook(":shipitt: {actor} merged {pr.link}"))).rejects.toThrow("Slack has no :shipitt: emoji")
  expect(fetched).toEqual([false, true])

  list = { ...CUSTOM, partyparrot: "https://emoji.slack-edge.com/T1/partyparrot/def.png" }
  const created = await hooks.create(hook(":partyparrot: {actor} merged {pr.link} :tada:"))
  expect(created.action.text).toStartWith(":partyparrot:")

  const preview = await hooks.preview({ event: "pr.merged", text: ":partyparrot: {actor} merged :tada: :nope:" })
  expect(preview.text).toBe(":partyparrot: ayse merged :tada: :nope:")
  expect(preview.emoji).toEqual({ partyparrot: { url: list.partyparrot! }, tada: { char: "🎉" } })
  expect(preview.unknown).toEqual(["nope"])
  expect(preview.emojiNote).toBeUndefined()

  list = undefined
  const blind = await hooks.preview({ event: "pr.merged", text: ":partyparrot: :tada:" })
  expect(blind.emoji).toEqual({ tada: { char: "🎉" } })
  expect(blind.unknown).toEqual([])
  expect(blind.emojiNote).toContain("emoji:read")
  expect((await hooks.update(created.id, hook(":whatever: {actor}")))?.action.text).toBe(":whatever: {actor}")
})
