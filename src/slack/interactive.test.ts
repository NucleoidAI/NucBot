import { expect, test } from "bun:test"
import {
  bugText,
  cardBlocks,
  cardIdentifiers,
  decodeOrigin,
  encodeOrigin,
  featureText,
  parseCardChoice,
  parsePermissionChoice,
  readSchedule,
  scheduleCron,
  summaryBlock,
} from "./interactive.ts"

test("finds card identifiers once, in order, without matching inside words", () => {
  const text = "<https://linear.app/x/issue/GRE-12|GRE-12> is stuck, GRE-7 too. GRE-12 again. a-GRE-3 nope, UTF-8 maybe"
  expect(cardIdentifiers(text)).toEqual(["GRE-12", "GRE-7", "UTF-8"])
  expect(cardIdentifiers("GRE-1 GRE-2 GRE-3", 2)).toEqual(["GRE-1", "GRE-2"])
})

test("builds cron from days and a time", () => {
  expect(scheduleCron(["1", "2", "3", "4", "5"], "09:00")).toBe("0 9 * * 1,2,3,4,5")
  expect(scheduleCron(["0", "1", "2", "3", "4", "5", "6"], "18:30")).toBe("30 18 * * *")
  expect(scheduleCron(["5", "1", "5"], "7:05")).toBe("5 7 * * 1,5")
  expect(scheduleCron([], "09:00")).toBeUndefined()
  expect(scheduleCron(["1"], "")).toBeUndefined()
})

test("reads the schedule form", () => {
  const values = {
    channel: { value: { selected_conversation: "C1" } },
    days: { value: { selected_options: [{ value: "1" }, { value: "3" }] } },
    time: { value: { selected_time: "10:15" } },
    text: { value: { value: " /standup " } },
    targets: { value: { selected_users: ["U1"] } },
  }
  expect(readSchedule(values)).toEqual({ channel: "C1", days: ["1", "3"], time: "10:15", text: "/standup", targets: ["U1"] })
})

test("writes the bug and feature commands", () => {
  expect(bugText({ title: "Login breaks", details: "Safari only", priority: "High", link: "https://s/l" })).toBe(
    "/bug Login breaks\n\nSafari only\n\nPriority: High\nReported from Slack: https://s/l",
  )
  expect(bugText({ title: "", details: "It crashes" })).toBe("/bug It crashes")
  expect(featureText({ what: "Dark mode", why: "Night shifts" })).toBe("/feature Dark mode\n\nWhy: Night shifts")
})

test("parses button and menu values", () => {
  expect(parseCardChoice("nucbot|GRE-4")).toEqual({ verb: "nucbot", id: "GRE-4" })
  expect(parseCardChoice("drop|GRE-4")).toBeUndefined()
  expect(parsePermissionChoice("per_a|b|always")).toEqual({ id: "per_a|b", reply: "always" })
  expect(parsePermissionChoice("per_1|maybe")).toBeUndefined()
})

test("keeps the origin of a form through its metadata", () => {
  const origin = { channel: "C1", ts: "1.2", threadTs: "1.0", quote: "x".repeat(4000) }
  const back = decodeOrigin(encodeOrigin(origin))
  expect(back.channel).toBe("C1")
  expect(back.quote!.length).toBe(1500)
  expect(decodeOrigin("not json")).toEqual({})
})

test("shows only the summary buttons that apply", () => {
  expect(summaryBlock({})).toBeUndefined()
  const block = summaryBlock({ retry: "C1:1.0", cardUrl: "https://linear.app/x" }) as { elements: { action_id: string }[] }
  expect(block.elements.map((e) => e.action_id)).toEqual(["nucbot_retry", "nucbot_link"])
})

test("offers giving a card to NucBot only when the coder can take it", () => {
  const card = { identifier: "GRE-1", title: "A <b>", url: "https://l/GRE-1" }
  const menu = (canGive: boolean) => (cardBlocks([card], canGive).blocks[1] as { accessory: { options: { value: string }[] } }).accessory.options.map((o) => o.value)
  expect(menu(true)).toEqual(["assign|GRE-1", "start|GRE-1", "nucbot|GRE-1"])
  expect(menu(false)).toEqual(["assign|GRE-1", "start|GRE-1"])
})
