import { afterEach, expect, test } from "bun:test"
import { moveToState } from "./linear.ts"
import { isWeekend, latest, quietEvent, workingMs } from "./quiet.ts"

const TZ = "Europe/Istanbul"
const at = (s: string) => Date.parse(s)
const H = 3_600_000

test("working time skips Saturday and Sunday", () => {
  expect(workingMs(at("2026-12-17T10:00:00+03:00"), at("2026-12-18T10:00:00+03:00"), TZ)).toBe(24 * H)
  expect(workingMs(at("2026-12-18T10:00:00+03:00"), at("2026-12-21T10:00:00+03:00"), TZ)).toBe(24 * H)
  expect(workingMs(at("2026-12-19T09:00:00+03:00"), at("2026-12-20T18:00:00+03:00"), TZ)).toBe(0)
  expect(workingMs(at("2026-12-18T22:00:00+03:00"), at("2026-12-21T02:00:00+03:00"), TZ)).toBe(4 * H)
})

test("weekends are read in the team's time zone", () => {
  expect(isWeekend(at("2026-12-19T12:00:00+03:00"), TZ)).toBe(true)
  expect(isWeekend(at("2026-12-18T23:30:00Z"), TZ)).toBe(true)
  expect(isWeekend(at("2026-12-18T20:00:00Z"), TZ)).toBe(false)
})

test("the newest activity wins", () => {
  expect(latest([{ at: 5, what: "a" }, undefined, { at: 9, what: "b" }, { at: NaN, what: "c" }])?.what).toBe("b")
  expect(latest([undefined])).toBeUndefined()
})

test("a quiet card event tags the assignee and keys on the last activity", () => {
  const issue = {
    id: "uuid-1",
    identifier: "GRE-170",
    title: "Agents list",
    url: "https://linear.app/x/issue/GRE-170",
    createdAt: "",
    updatedAt: "",
    state: { name: "In Progress" },
    assignee: { id: "lin-ayse", name: "Ayşe" },
    team: { key: "GRE" },
  }
  const e = quietEvent(issue, { at: at("2026-12-17T10:00:00+03:00"), what: "a commit" }, at("2026-12-18T11:00:00+03:00"), TZ, "https://slack.com/archives/C1/p1")
  expect(e.key).toBe(`card.quiet:uuid-1:${at("2026-12-17T10:00:00+03:00")}`)
  expect(e.people).toEqual({ "issue.assignee": "lin-ayse" })
  expect(e.vars.waiting).toBe("25 hours")
  expect(e.vars.thread).toBe("https://slack.com/archives/C1/p1")
  expect(e.vars.last).toStartWith("a commit (")
})

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function linear(state: { id: string; name: string; type: string; position: number }) {
  const calls: string[] = []
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push(body.query.trim().split(/[\s(]/)[0])
    if (body.query.includes("mutation")) return Response.json({ data: { issueUpdate: { success: true } }, variables: body.variables })
    return Response.json({
      data: {
        issue: {
          id: "uuid-1",
          state,
          team: {
            states: {
              nodes: [
                { id: "s1", name: "Todo", type: "unstarted", position: 1 },
                { id: "s2", name: "In Progress", type: "started", position: 2 },
                { id: "s3", name: "In Review", type: "started", position: 3 },
                { id: "s4", name: "QA", type: "started", position: 4 },
                { id: "s5", name: "Done", type: "completed", position: 5 },
              ],
            },
          },
        },
      },
    })
  }) as unknown as typeof fetch
  return calls
}

test("an opened pull request moves its card forward to In Review", async () => {
  const calls = linear({ id: "s2", name: "In Progress", type: "started", position: 2 })
  expect(await moveToState("k", "GRE-1", "In Review")).toBe("In Review")
  expect(calls).toEqual(["query", "mutation"])
})

test("a card already past In Review or done stays where it is", async () => {
  for (const state of [
    { id: "s3", name: "In Review", type: "started", position: 3 },
    { id: "s4", name: "QA", type: "started", position: 4 },
    { id: "s5", name: "Done", type: "completed", position: 5 },
  ]) {
    const calls = linear(state)
    expect(await moveToState("k", "GRE-1", "In Review")).toBeUndefined()
    expect(calls).toEqual(["query"])
  }
})
