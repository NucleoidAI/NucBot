import { expect, test } from "bun:test"
import path from "node:path"
import { CONFIG_DIR } from "../engine.ts"
import { readDefinitions } from "../server/agents.ts"
import { linearAction, linearSubject, missingLinearTools } from "./linear.ts"

test("a Linear tool reads as words in both naming styles", () => {
  expect(linearAction("linear_ListIssues")).toBe("list issues")
  expect(linearAction("linear_QueryIssueActivity")).toBe("query issue activity")
  expect(linearAction("linear_list_issues")).toBe("list issues")
})

test("the subject is the readable part of the input, never a UUID", () => {
  expect(linearSubject({ entities: [{ type: "Issue", id: "GRE-1" }, { type: "Issue", id: "GRE-2" }] })).toBe("GRE-1, GRE-2")
  expect(linearSubject({ queries: ["login timeout"], entityType: "Issue" })).toBe("login timeout")
  expect(linearSubject({ issue: { id: "3f0c9f5e-1c1b-4c55-9d53-0a4d0f6f1a11" }, title: "New title" })).toBe("New title")
  expect(linearSubject({ view: { type: "All" } })).toBe("")
})

test("allowed tools that Linear no longer has are reported per agent", () => {
  const agents = [
    { id: "old", linear: { rules: [["list_issues", "allow"], ["ListIssues", "allow"], ["delete_issue", "deny"]] as [string, string][] } },
    { id: "glob", linear: { rules: [["List*", "allow"], ["get_*", "allow"]] as [string, string][] } },
    { id: "fine", linear: { rules: [["ListIssues", "allow"]] as [string, string][] } },
  ]
  expect(missingLinearTools(agents, [{ name: "ListIssues" }])).toEqual([
    { agent: "old", names: ["list_issues"] },
    { agent: "glob", names: ["get_*"] },
  ])
})

test("Slack agents may not delete issues, projects or documents, or merge pull requests", async () => {
  const { agents } = await readDefinitions(path.resolve(CONFIG_DIR), {})
  for (const agent of agents.filter((a) => a.id !== "nucbot")) {
    expect(agent.linear.rest).toBe("deny")
    const allowed = agent.linear.rules.filter(([, action]) => action === "allow").map(([name]) => name)
    expect(allowed).toContain("RetrieveEntities")
    expect(allowed.filter((name) => name.includes("*") || (/^(Delete|Merge|Bulk|Enable|Run)/.test(name) && name !== "DeleteComment"))).toEqual([])
  }
})
