import { describe, expect, test } from "bun:test"
import { checkCron, parseWhen } from "./schedule.ts"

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
