import { afterEach, expect, test } from "bun:test"
import { createCard } from "./linear.ts"

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function linear(labels: { id: string; name: string; team?: { id: string } | null }[]) {
  const calls: { query: string; variables: Record<string, any> }[] = []
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, any> }
    calls.push(body)
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 })
    if (body.query.includes("issueLabelCreate")) return json({ issueLabelCreate: { success: true, issueLabel: { id: "L-new", name: body.variables.name } } })
    if (body.query.includes("issueCreate"))
      return json({ issueCreate: { success: true, issue: { identifier: "GRE-200", title: body.variables.input.title, url: "https://linear.app/x/issue/GRE-200" } } })
    expect(body.query).not.toContain("labels(")
    return json({ teams: { nodes: [{ id: "T1", key: "GRE" }] }, issueLabels: { nodes: labels } })
  }) as unknown as typeof fetch
  return calls
}

test("createCard makes the label when it is missing and opens the card assigned but not started", async () => {
  const calls = linear([{ id: "L1", name: "NucBot Feature", team: { id: "T-other" } }])
  const card = await createCard("k", { title: "NucBot: x", description: "d", label: "NucBot Feature", assignee: "U-bot" })
  expect(card.identifier).toBe("GRE-200")
  expect(calls[1]!.variables).toEqual({ name: "NucBot Feature", team: "T1" })
  expect(calls[2]!.variables.input).toEqual({ teamId: "T1", title: "NucBot: x", description: "d", assigneeId: "U-bot", labelIds: ["L-new"] })
})

test("createCard reuses the label and refuses an unknown team", async () => {
  const calls = linear([{ id: "L9", name: "nucbot feature", team: null }])
  await createCard("k", { team: "gre", title: "t", description: "d", label: "NucBot Feature", assignee: "U-bot" })
  expect(calls.length).toBe(2)
  expect(calls[1]!.variables.input.labelIds).toEqual(["L9"])
  await expect(createCard("k", { team: "OPS", title: "t", description: "d", label: "x", assignee: "U-bot" })).rejects.toThrow("Linear has no team OPS")
})

test("a refused query says what Linear said", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ errors: [{ message: "Query too complex", extensions: { userPresentableMessage: "The query is too complex." } }] }), { status: 400 })) as unknown as typeof fetch
  await expect(createCard("k", { title: "t", description: "d", label: "x", assignee: "U" })).rejects.toThrow("Linear: The query is too complex.")
})
