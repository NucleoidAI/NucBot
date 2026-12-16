import { expect, test } from "bun:test"
import { runTurn } from "./turn.ts"

function fakes(messages: unknown[]) {
  let handler: ((event: any) => void) | undefined
  const engine = { on: (fn: (event: any) => void) => ((handler = fn), () => {}) }
  const client = {
    session: {
      promptAsync: async () => ({}),
      messages: async () => ({ data: messages }),
      abort: async () => ({}),
    },
  }
  return { engine: engine as any, client: client as any, emit: (event: any) => handler?.(event) }
}

test("a message the agent server drops ends the turn with an error", async () => {
  const { engine, client } = fakes([])
  const result = await runTurn(engine, client, { sessionID: "s1", text: "hi", acceptMs: 10 } as any)
  expect(result.error).toContain("dropped the message")
})

test("a message the agent server took keeps the turn going until it is idle", async () => {
  const { engine, client, emit } = fakes([{ info: { id: "m1", role: "user" } }])
  setTimeout(() => emit({ type: "session.idle", properties: { sessionID: "s1" } }), 60)
  const result = await runTurn(engine, client, { sessionID: "s1", text: "hi", acceptMs: 10 } as any)
  expect(result.error).toBeUndefined()
})
