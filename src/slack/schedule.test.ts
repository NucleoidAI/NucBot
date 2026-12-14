import { describe, expect, test } from "bun:test"
import { checkCron, checkSchedule, describeCron, parseWhen } from "./schedule.ts"

describe("parseWhen", () => {
  const cases: [string, string, string][] = [
    ["hafta içi 09:00 /standup", "0 9 * * 1-5", "/standup"],
    ["Hafta İçi 9.30 /standup", "30 9 * * 1-5", "/standup"],
    ["her gün 18:05 docs özetle", "5 18 * * *", "docs özetle"],
    ["hafta sonu 10:00 /stale", "0 10 * * 0,6", "/stale"],
    ["pazartesi 10:00 /stale team", "0 10 * * 1", "/stale team"],
    ["PAZARTESİ, Perşembe 14:00 /idle", "0 14 * * 1,4", "/idle"],
    ["salı ve cuma 08:15 /standup", "15 8 * * 2,5", "/standup"],
    ["cumartesi 11:00 /release-notes", "0 11 * * 6", "/release-notes"],
    ["weekdays 09:00 /standup", "0 9 * * 1-5", "/standup"],
    ["her saat /stale", "0 * * * *", "/stale"],
    ['"0 9 * * 1-5" /standup', "0 9 * * 1-5", "/standup"],
    ["“30 17 * * 5” /release-notes bu hafta", "30 17 * * 5", "/release-notes bu hafta"],
  ]
  for (const [input, cron, rest] of cases) {
    test(input, () => {
      const when = parseWhen(input)
      expect("error" in when).toBe(false)
      if ("error" in when) return
      expect(when.cron).toBe(cron)
      expect(when.rest).toBe(rest)
    })
  }

  test("rejects unknown days and times", () => {
    expect("error" in parseWhen("yarın 09:00 /standup")).toBe(true)
    expect("error" in parseWhen("hafta içi 25:00 /standup")).toBe(true)
    expect("error" in parseWhen("/standup")).toBe(true)
  })

  test("needs a message after the time", () => {
    expect("error" in parseWhen("hafta içi 09:00")).toBe(true)
  })
})

describe("checkCron", () => {
  test("accepts a valid five-field expression", () => {
    expect(checkCron("0 9 * * 1-5")).toBeUndefined()
  })

  test("rejects too frequent schedules", () => {
    expect(checkCron("* * * * *")).toContain("15 minutes")
    expect(checkCron("*/5 * * * *")).toContain("15 minutes")
  })

  test("rejects other field counts and invalid values", () => {
    expect(checkCron("0 0 9 * * 1-5")).toContain("five fields")
    expect(checkCron("0 9 * * 9")).toContain("Invalid")
  })
})

describe("checkSchedule", () => {
  const agents = ["nucbot-manager", "nucbot-docs"]
  const raw = { id: 4, channel: "C0DEV", team: "T1", cron: "0 9 * * 1-5", label: "weekdays 09:00", text: "/standup", agent: "nucbot-manager", targets: ["U0AYSE", "U0AYSE"], createdBy: "U9", createdAt: 1, lastRunAt: 2 }

  test("keeps what a schedule needs and drops its history", () => {
    expect(checkSchedule(raw, agents)).toEqual({ channel: "C0DEV", team: "T1", cron: "0 9 * * 1-5", label: "weekdays 09:00", text: "/standup", agent: "nucbot-manager", repo: undefined, targets: ["U0AYSE"], createdBy: "U9", paused: undefined })
    expect(checkSchedule({ ...raw, label: "", createdBy: undefined, paused: true }, agents)).toMatchObject({ label: "0 9 * * 1-5", createdBy: "admin", paused: true })
  })

  test("refuses what cannot run", () => {
    expect(() => checkSchedule({ ...raw, channel: "general" }, agents)).toThrow("channel")
    expect(() => checkSchedule({ ...raw, cron: "* * * * *" }, agents)).toThrow("15 minutes")
    expect(() => checkSchedule({ ...raw, agent: "nucbot-coder" }, agents)).toThrow("cannot be scheduled")
    expect(() => checkSchedule({ ...raw, text: " " }, agents)).toThrow("message")
    expect(() => checkSchedule({ ...raw, targets: ["ayse"] }, agents)).toThrow("Slack users")
    expect(() => checkSchedule({ ...raw, repo: "not a repo" }, agents)).toThrow("repository")
  })
})

describe("describeCron", () => {
  test("says when a schedule runs in plain words", () => {
    expect(describeCron("0 9 * * 1-5")).toBe("Weekdays at 09:00")
    expect(describeCron("30 18 * * *")).toBe("Every day at 18:30")
    expect(describeCron("0 10 * * 0,6")).toBe("Weekends at 10:00")
    expect(describeCron("0 14 * * 1,4")).toBe("Monday and Thursday at 14:00")
    expect(describeCron("15 8 * * 0,2,5")).toBe("Tue, Fri, Sun at 08:15")
    expect(describeCron("0 * * * *")).toBe("Every hour")
    expect(describeCron("45 * * * *")).toBe("Every hour at :45")
    expect(describeCron("0 9 1 * *")).toBe("0 9 1 * *")
  })
})
