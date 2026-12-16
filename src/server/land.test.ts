import { afterEach, expect, test } from "bun:test"
import { cardBranches, dockmonUpdate, Land, parseLandTargets, touchesWorkflows } from "./land.ts"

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
