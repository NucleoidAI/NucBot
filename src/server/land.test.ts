import { afterEach, expect, test } from "bun:test"
import { cardBranches, dockmonUpdate, Land, parseLandRequest, parseLandTargets, touchesWorkflows, validBranch } from "./land.ts"

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

test("parseLandTargets reads owner/repo:workflow pairs and skips bad ones", () => {
  expect(parseLandTargets("NucleoidAI/nuc:nuc.yml, bad, x/y:run.sh,a/b:deploy.yaml")).toEqual([
    { repo: { owner: "NucleoidAI", repo: "nuc" }, workflow: "nuc.yml" },
    { repo: { owner: "a", repo: "b" }, workflow: "deploy.yaml" },
  ])
  expect(parseLandTargets(undefined)).toEqual([])
  expect(parseLandTargets("NucleoidAI/nuc:nuc.yml:canmingir/nuc-land")).toEqual([
    { repo: { owner: "NucleoidAI", repo: "nuc" }, workflow: "nuc.yml", image: "canmingir/nuc-land" },
  ])
})

test("dockmonUpdate reads the image and outcome of a DockMon container update", () => {
  const text = ":rotating_light: DockMon Alert:arrows_counterclockwise: Container Update - Succeeded\n\nContainer: enterprise-mocks\nHost: docker.greycollar.ai\nImage: canmingir/enterprise-mocks:latest\nCurrent Digest: sha256:2c30"
  expect(dockmonUpdate(text)).toEqual({ image: "canmingir/enterprise-mocks", ok: true })
  expect(dockmonUpdate('[{"text":"*DockMon* Container Update - Failed *Image:* `canmingir/nuc-land:latest`"}]')).toEqual({ image: "canmingir/nuc-land", ok: false })
  expect(dockmonUpdate("DockMon Alert: Container Stopped. Image: canmingir/nuc-land:latest")).toBeUndefined()
  expect(dockmonUpdate("Image: canmingir/nuc-land:latest")).toBeUndefined()
})

test("cardBranches keeps only the card's own branches", () => {
  const refs = ["refs/heads/gre-165-icons", "refs/heads/gre-1650-other", "refs/heads/GRE-165", "refs/heads/gre-16"]
  expect(cardBranches(refs, "GRE-165")).toEqual(["gre-165-icons", "GRE-165"])
})

test("touchesWorkflows finds changes under .github", () => {
  expect(touchesWorkflows(["src/a.ts", ".github/workflows/nuc.yml"])).toEqual([".github/workflows/nuc.yml"])
})

function github(files: string[], calls: { method: string; url: string; body?: string }[]) {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined })
    const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (url.includes("/git/matching-refs/")) return json([{ ref: "refs/heads/gre-165-icons" }])
    if (url.endsWith("/repos/nucleoidai/nuc")) return json({ default_branch: "main" })
    if (url.includes("/compare/")) return json({ files: files.map((filename) => ({ filename })) })
    if (url.includes("/dispatches")) return new Response(null, { status: 204 })
    if (url.includes("/runs?")) return json({ workflow_runs: [{ html_url: "https://github.com/run/1", status: "queued", conclusion: null, created_at: new Date().toISOString() }] })
    return new Response("not found", { status: 404 })
  }) as typeof fetch
}

const land = () => new Land(parseLandTargets("NucleoidAI/nuc:nuc.yml"), async () => "token", async () => {})

test("start refuses a branch that changes workflows", async () => {
  const calls: { method: string; url: string }[] = []
  github(["dashboard/a.tsx", ".github/workflows/nuc.yml"], calls)
  const result = await land().start("GRE-165")
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.message).toContain(".github/workflows/nuc.yml")
  expect(calls.some((c) => c.url.includes("/dispatches"))).toBe(false)
})

test("start runs the workflow on the card's branch with environment land", async () => {
  const calls: { method: string; url: string; body?: string }[] = []
  github(["dashboard/a.tsx"], calls)
  const result = await land().start("GRE-165")
  expect(result).toMatchObject({ ok: true, branch: "gre-165-icons", run: { url: "https://github.com/run/1", status: "queued" } })
  const dispatch = calls.find((c) => c.url.includes("/dispatches"))!
  expect(dispatch.method).toBe("POST")
  expect(dispatch.url).toContain("/repos/nucleoidai/nuc/actions/workflows/nuc.yml/dispatches")
  expect(JSON.parse(dispatch.body!)).toEqual({ ref: "gre-165-icons", inputs: { environment: "land" } })
})

test("parseLandRequest reads a branch, with or without its repository", () => {
  expect(parseLandRequest("logic-add-node")).toEqual({ branch: "logic-add-node" })
  expect(parseLandRequest("centaurai logic-add-node")).toEqual({ repo: "centaurai", branch: "logic-add-node" })
  expect(parseLandRequest("canmingir/centaurai:feature/x")).toEqual({ repo: "canmingir/centaurai", branch: "feature/x" })
  expect(parseLandRequest("a b c")).toBeUndefined()
})

test("validBranch accepts branch names and refuses the rest", () => {
  for (const ok of ["main", "gre-32-dialog", "feature/x.y", "v1.2_fix"]) expect(validBranch(ok)).toBe(true)
  for (const bad of ["", "-x", "a..b", "a/", "x.lock", "a b", "a;b", "../etc"]) expect(validBranch(bad)).toBe(false)
})

function branches(have: Record<string, string[]>, calls: { method: string; url: string; body?: string }[]) {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined })
    const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    const branch = url.match(/\/repos\/([^/]+\/[^/]+)\/branches\/(.+)$/)
    if (branch) return have[branch[1]!]?.includes(decodeURIComponent(branch[2]!)) ? json({ name: branch[2] }) : new Response("no", { status: 404 })
    if (/\/repos\/[^/]+\/[^/]+$/.test(url)) return json({ default_branch: "main" })
    if (url.includes("/compare/")) return json({ files: [{ filename: "api/a.ts" }] })
    if (url.includes("/dispatches")) return new Response(null, { status: 204 })
    if (url.includes("/runs?")) return json({ workflow_runs: [{ html_url: "https://github.com/run/2", status: "queued", conclusion: null, created_at: new Date().toISOString() }] })
    return new Response("not found", { status: 404 })
  }) as typeof fetch
}

const two = () => new Land(parseLandTargets("NucleoidAI/nuc:nuc.yml,canmingir/centaurai:centaur.yml:canmingir/centaur-land"), async () => "token", async () => {})

test("startBranch finds the repository that has the branch and deploys it", async () => {
  const calls: { method: string; url: string; body?: string }[] = []
  branches({ "canmingir/centaurai": ["logic-add-node"] }, calls)
  const result = await two().startBranch("logic-add-node")
  expect(result).toMatchObject({ ok: true, branch: "logic-add-node", target: { workflow: "centaur.yml", image: "canmingir/centaur-land" } })
  const dispatch = calls.find((c) => c.url.includes("/dispatches"))!
  expect(dispatch.url).toContain("/repos/canmingir/centaurai/actions/workflows/centaur.yml/dispatches")
  expect(JSON.parse(dispatch.body!)).toEqual({ ref: "logic-add-node", inputs: { environment: "land" } })
})

test("startBranch asks which repository when the branch is in several, and checks the named one", async () => {
  const calls: { method: string; url: string }[] = []
  branches({ "nucleoidai/nuc": ["main"], "canmingir/centaurai": ["main"] }, calls)
  const both = await two().startBranch("main")
  expect(both.ok).toBe(false)
  if (!both.ok) expect(both.message).toContain("more than one repository")
  const named = await two().startBranch("main", "CentaurAI")
  expect(named).toMatchObject({ ok: true, target: { workflow: "centaur.yml" } })
  const unknown = await two().startBranch("main", "other")
  expect(unknown.ok).toBe(false)
  if (!unknown.ok) expect(unknown.message).toContain("not one of the repositories")
  const missing = await two().startBranch("nope", "nuc")
  expect(missing.ok).toBe(false)
  if (!missing.ok) expect(missing.message).toContain("There is no branch")
})
