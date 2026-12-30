import { expect, test } from "bun:test"
import { checkAgentUpdate, parseAgent, renderAgent } from "./agents.ts"

const FILE = `---
description: Test agent
mode: primary
temperature: 0.2
permission:
  read: allow
  "linear_*": deny
---

Do the work.
`

const update = (model: unknown) => checkAgentUpdate({ description: "Test agent", model, temperature: 0.2, prompt: "Do the work.", tools: [["read", "allow"]], bash: [], linear: { rest: "deny", rules: [] }, skills: [] })

test("an agent without a model uses the default", () => {
  expect(parseAgent("t", FILE, {}, []).model).toBeUndefined()
  expect(update("").model).toBeNull()
  expect(update(null).model).toBeNull()
})

test("a model is written to the file and read back", () => {
  const text = renderAgent(FILE, update("opencode-go/glm-5.4"))
  expect(text).toContain("model: opencode-go/glm-5.4\n")
  expect(parseAgent("t", text, {}, []).model).toBe("opencode-go/glm-5.4")
  expect(parseAgent("t", renderAgent(text, update(null)), {}, []).model).toBeUndefined()
  expect(renderAgent(text, update("openrouter/anthropic/claude-sonnet-5.5"))).toContain("model: openrouter/anthropic/claude-sonnet-5.5\n")
})

test("a model must be provider/model", () => {
  for (const bad of ["glm-5.4", "opencode-go/", "/glm", "a b/c", "x/y\nz", 5]) expect(() => update(bad)).toThrow()
})

test("Linear tools with capital letters can be saved and are read back", () => {
  const rules = [["ListIssues", "allow"]]
  const next = checkAgentUpdate({ description: "Test agent", model: null, temperature: 0.2, prompt: "Do the work.", tools: [], bash: [], linear: { rest: "deny", rules }, skills: [] })
  expect(parseAgent("t", renderAgent(FILE, next), {}, []).linear).toEqual({ rest: "deny", rules: [["ListIssues", "allow"]] })
})
