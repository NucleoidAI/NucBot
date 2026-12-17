import { expect, test } from "bun:test"
import { waitFor } from "./wait.ts"

function clock() {
  let t = 0
  return { now: () => t, sleep: async (ms: number) => void (t += ms) }
}

test("waitFor returns as soon as the check finds something", async () => {
  const c = clock()
  let calls = 0
  const found = await waitFor(async () => (++calls === 3 ? "ts" : undefined), { timeoutMs: 120_000, everyMs: 10_000, ...c })
  expect(found).toBe("ts")
  expect(c.now()).toBe(20_000)
})

test("waitFor gives up after the timeout and survives failing checks", async () => {
  const c = clock()
  let calls = 0
  const found = await waitFor(
    async () => {
      calls++
      throw new Error("down")
    },
    { timeoutMs: 25_000, everyMs: 10_000, ...c },
  )
  expect(found).toBeUndefined()
  expect(c.now()).toBe(25_000)
  expect(calls).toBe(4)
})
