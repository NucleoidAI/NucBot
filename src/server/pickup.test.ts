import { expect, test } from "bun:test"
import { pickNew, type Card } from "./pickup.ts"

const now = Date.parse("2026-12-16T12:00:00Z")
const card = (id: string, startedAt: string | null = "2026-12-16T11:00:00Z"): Card => ({
  id,
  identifier: `GRE-${id}`,
  title: `Card ${id}`,
  url: `https://linear.app/x/issue/GRE-${id}`,
  description: "",
  links: [],
  startedAt,
})

test("first run starts only cards that went in progress in the last day", () => {
  const { start, state } = pickNew({ seeded: false, active: [] }, [card("1"), card("2", "2026-12-10T00:00:00Z"), card("3", null)], now)
  expect(start.map((c) => c.id)).toEqual(["1"])
  expect(state).toEqual({ seeded: true, active: ["1", "2", "3"] })
})

test("later runs start every card that was not in progress before", () => {
  const { start, state } = pickNew({ seeded: true, active: ["1"] }, [card("1"), card("2", "2026-12-01T00:00:00Z")], now)
  expect(start.map((c) => c.id)).toEqual(["2"])
  expect(state.active).toEqual(["1", "2"])
})

test("a card that leaves and comes back starts again", () => {
  const left = pickNew({ seeded: true, active: ["1"] }, [], now)
  expect(left.start).toEqual([])
  const back = pickNew(left.state, [card("1")], now)
  expect(back.start.map((c) => c.id)).toEqual(["1"])
})

