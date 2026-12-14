import { expect, test } from "bun:test"
import { History } from "./history.ts"

test("the last finished run of a command is found per conversation", () => {
  const history = new History(":memory:")
  const run = (channel: string, command: string | undefined, status: "done" | "error") => {
    const id = history.start({ channel, threadTs: "1.1", user: "U1", agent: "nucbot-manager", command, text: "x" })
    history.finish(id, { status, inputTokens: 0, outputTokens: 0, cost: 0, seconds: 1, steps: 0 })
    return id
  }
  expect(history.lastCommand("summarize", "C1")).toBeUndefined()
  run("C1", "summarize", "done")
  const first = history.lastCommand("summarize", "C1")
  expect(first).toBeNumber()
  run("C1", "summarize", "error")
  run("C1", "standup", "done")
  run("C2", "summarize", "done")
  expect(history.lastCommand("summarize", "C1")).toBe(first!)
  expect(history.lastCommand("summarize", "C3")).toBeUndefined()
  history.close()
})
