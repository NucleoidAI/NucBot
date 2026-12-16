import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { suggestLinks, Team, type LinearUser, type SlackPerson } from "./team.ts"

const dir = mkdtempSync(path.join(os.tmpdir(), "nucbot-team-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const user = (id: string, name: string, email: string, extra: Partial<LinearUser> = {}): LinearUser => ({
  id,
  name,
  displayName: name.split(" ")[0]!.toLowerCase(),
  email,
  active: true,
  guest: false,
  ...extra,
})

const users = [
  user("L1", "Ayşe Kaya", "ayse@example.com"),
  user("L2", "Mehmet Oz", "mehmet@example.com"),
  user("L3", "Can Yilmaz", "can@example.com"),
  user("L4", "Old Person", "old@example.com", { active: false }),
]

const people: SlackPerson[] = [
  { id: "U0TEAM1", name: "@ayse", realName: "Someone Else", email: "AYSE@example.com" },
  { id: "U0TEAM2", name: "@mehmet", realName: "Mehmet Öz" },
  { id: "U0TEAM3", name: "@can", realName: "Can Yılmaz", email: "other@example.com" },
  { id: "U0TEAM4", name: "@old", realName: "Old Person", email: "old@example.com" },
]

test("suggests by email first, then by name with Turkish letters folded", () => {
  expect(suggestLinks(people, users, {})).toEqual({ U0TEAM1: "L1", U0TEAM2: "L2", U0TEAM3: "L3" })
})

test("does not suggest a Linear user that is already linked", () => {
  expect(suggestLinks(people, users, { U0TEAM9: { id: "L2", name: "Mehmet Oz", email: "mehmet@example.com" } })).toEqual({ U0TEAM1: "L1", U0TEAM3: "L3" })
})

test("links people, refuses one Linear user for two people, and allows a swap", () => {
  const team = new Team(path.join(dir, "links.json"))
  team.setLinks({ U0TEAM1: "L1", U0TEAM2: "L2" }, users)
  expect(() => team.setLinks({ U0TEAM3: "L1" }, users)).toThrow("already linked")
  team.setLinks({ U0TEAM1: "L2", U0TEAM2: "L1" }, users)
  expect(team.links().U0TEAM1?.name).toBe("Mehmet Oz")
  expect(() => team.setLinks({ U0TEAM1: "missing" }, users)).toThrow("does not exist")
  expect(() => team.setLinks({ "../x": null }, users)).toThrow("Slack user ID")
  team.setLinks({ U0TEAM1: null }, users)
  expect(team.links().U0TEAM1).toBeUndefined()
  expect(new Team(path.join(dir, "links.json")).links().U0TEAM2?.id).toBe("L1")
  expect(statSync(path.join(dir, "links.json")).mode & 0o777).toBe(0o600)
})

test("everyone may use an agent until it is limited to chosen people", () => {
  const team = new Team(path.join(dir, "access.json"))
  expect(team.canUse("U0TEAM1", "nucbot-coder")).toBe(true)
  team.setAccess("nucbot-coder", { everyone: false, users: ["U0TEAM1"] })
  expect(team.canUse("U0TEAM1", "nucbot-coder")).toBe(true)
  expect(team.canUse("U0TEAM2", "nucbot-coder")).toBe(false)
  expect(team.allowedAgents("U0TEAM2", ["nucbot-manager", "nucbot-coder"])).toEqual(["nucbot-manager"])
  team.setAccess("nucbot-coder", { everyone: true, users: ["U0TEAM1"] })
  expect(team.canUse("U0TEAM2", "nucbot-coder")).toBe(true)
  expect(() => team.setAccess("nucbot-coder", { everyone: false, users: ["bad id"] })).toThrow()
  expect(() => team.setAccess("nucbot-coder", {})).toThrow()
})

test("tells the agent who is asking and how to mention the team", () => {
  const team = new Team(path.join(dir, "context.json"))
  team.setLinks({ U0TEAM1: "L1", U0TEAM3: "L3" }, users)
  const known = team.context("U0TEAM1", "@ayse")
  expect(known).toContain("Their Linear user is Ayşe Kaya (ayse@example.com, id L1)")
  expect(known).toContain("- Can Yilmaz (can@example.com): <@U0TEAM3>")
  expect(team.context("U0TEAM2", "@mehmet")).toContain("They have no Linear user linked")
  expect(team.mentions()).toContain("- Ayşe Kaya (ayse@example.com): <@U0TEAM1>")
  expect(new Team(path.join(dir, "empty.json")).mentions()).toBe("")
})
