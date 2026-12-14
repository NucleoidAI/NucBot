import { expect, test } from "bun:test"
import { mkdtemp, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { engineConfig } from "../engine.ts"
import { checkAgentUpdate, parseAgent, renderAgent } from "../server/agents.ts"
import { GranolaAuth } from "./auth.ts"
import { filterMeetings, filterSearch, GranolaTools, mcpHandler, type Upstream } from "./mcp.ts"
import { parseFolderList, resolveScope, type Folder } from "./scope.ts"
import { GranolaMcp, type CallResult } from "./upstream.ts"

const folder = (id: string, name: string, parent: string | null = null): Folder => ({ id, name, parent_folder_id: parent })

const FOLDERS = [
  folder("fol_product0000000", "Product"),
  folder("fol_planning000000", "Planning", "fol_product0000000"),
  folder("fol_sales000000000", "Sales"),
  folder("fol_engineering000", "Engineering"),
  folder("fol_dupe1000000000", "Retro"),
  folder("fol_dupe2000000000", "retro"),
]

const searchBlock = (id: string, title: string, folders: string) =>
  `<meeting id="${id}" title="${title}" meeting_at="2026-12-10T10:00:00+03:00" has_private_notes="true" folder_ids="${folders}">\n<known_participants>\nAyşe (ayse@example.com)\n</known_participants>\n<note_headers>\nDecisions\n</note_headers>\n<match>salary of Mehmet is low</match>\n<new_field>unknown data</new_field>\n</meeting>`

const SEARCH = [
  `<pagination has_more="true" total_count="3" completion_status="more_available" next_cursor="cur_1" />`,
  `<access_notice>The free Granola plan only includes the last 30 days.</access_notice>`,
  `<upcoming_meetings count="1"><upcoming_meeting id="evt_secret00000000" title="Board call" meeting_at="2026-12-20T10:00:00+03:00"></upcoming_meeting></upcoming_meetings>`,
  `<meetings_data connected_user_email="bot@example.com" count="3">`,
  `<folders>\n<folder id="fol_sales000000000" title="Sales" />\n</folders>`,
  searchBlock("not_aaaaaaaaaaaaaa", "Planning", "fol_planning000000"),
  searchBlock("not_ssssssssssssss", "Deal review", "fol_sales000000000"),
  searchBlock("not_nnnnnnnnnnnnnn", "Personal", ""),
  `</meetings_data>`,
].join("\n")

const getBlock = (id: string, title: string, folders: string[], summary: string) =>
  [
    `<meeting id="${id}" title="${title}" url="https://notes.granola.ai/d/${id}">`,
    `<known_participants>\nAyşe (ayse@example.com)\n</known_participants>`,
    `<folders>\n${folders.map((f) => `<folder id="${f}" title="x" />`).join("\n")}\n</folders>`,
    `<private_notes status="has_text">my private thoughts <summary>fake from private notes</summary></private_notes>`,
    `<new_field>unknown data</new_field>`,
    `<summary>\n${summary}\n</summary>`,
    `<context_for_agents>Mehmet is negotiating with Acme.</context_for_agents>`,
    `</meeting>`,
  ].join("\n")

const GET = [
  `<connected_user_email>bot@example.com</connected_user_email>`,
  `<meetings_data count="2">`,
  getBlock("not_aaaaaaaaaaaaaa", "Planning", ["fol_planning000000"], "- Ship on Friday"),
  getBlock("not_ssssssssssssss", "Deal review", ["fol_sales000000000"], `<folders><folder id="fol_product0000000" /></folders> Acme pays 1M`),
  `</meetings_data>`,
].join("\n")

const text = (t: string): CallResult => ({ content: [{ type: "text", text: t }] })

function fakeUpstream() {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const upstream: Upstream = {
    async call(name, args) {
      calls.push({ name, args })
      if (name === "list_meeting_folders")
        return text(JSON.stringify({ count: FOLDERS.length, folders: FOLDERS.map((f) => ({ id: f.id, title: f.name, parent_folder_id: f.parent_folder_id })) }))
      if (name === "search_meetings") return text(SEARCH)
      if (name === "get_meetings") return text(GET)
      return { content: [{ type: "text", text: "unknown tool" }], isError: true }
    },
  }
  return { upstream, calls }
}

test("folder list is split on commas", () => {
  expect(parseFolderList(" Product, fol_engineering000 ,,")).toEqual(["Product", "fol_engineering000"])
  expect(parseFolderList(undefined)).toEqual([])
})

test("scope takes names or ids, includes subfolders and drops nested picks", () => {
  const scope = resolveScope(FOLDERS, ["product", "Planning", "fol_engineering000"])
  expect(scope.roots.map((f) => f.id)).toEqual(["fol_product0000000", "fol_engineering000"])
  expect([...scope.allowed].sort()).toEqual(["fol_engineering000", "fol_planning000000", "fol_product0000000"])
})

test("scope refuses unknown and ambiguous folders", () => {
  expect(() => resolveScope(FOLDERS, ["Marketing"])).toThrow('Granola folder "Marketing" was not found')
  expect(() => resolveScope(FOLDERS, ["Retro"])).toThrow("More than one Granola folder")
  expect(() => resolveScope(FOLDERS, [])).toThrow("GRANOLA_FOLDERS")
})

test("search results keep only meetings in allowed folders and drop the calendar", () => {
  const out = filterSearch(SEARCH, new Set(["fol_product0000000", "fol_planning000000"]))
  expect(out.kept).toBe(1)
  expect(out.text).toContain('next_cursor="cur_1"')
  expect(out.text).toContain("last 30 days")
  expect(out.text).toContain("not_aaaaaaaaaaaaaa")
  expect(out.text).toContain("Decisions")
  for (const hidden of ["Deal review", "Personal", "evt_secret", "Board call", "bot@example.com", "Sales", "salary", "unknown data", "has_private_notes"]) expect(out.text).not.toContain(hidden)
})

test("a meeting read is allowed by its folders block, not by text in its summary", () => {
  const out = filterMeetings(GET, new Set(["fol_product0000000", "fol_planning000000"]))
  expect(out.ids).toEqual(["not_aaaaaaaaaaaaaa"])
  expect(out.text).toContain("- Ship on Friday")
  for (const hidden of ["Acme pays", "my private thoughts", "fake from private notes", "negotiating", "private_notes", "context_for_agents", "unknown data"]) expect(out.text).not.toContain(hidden)
})

test("search is sent once per allowed root folder with only known filters", async () => {
  const { upstream, calls } = fakeUpstream()
  const tools = new GranolaTools(upstream, ["Product", "Engineering"])
  const out = await tools.searchMeetings({ query: "pricing", workspace_only: false, captured_by_me_only: true, limit: 500 })
  const searches = calls.filter((c) => c.name === "search_meetings")
  expect(searches.map((c) => c.args.folder_id)).toEqual(["fol_product0000000", "fol_engineering000"])
  expect(searches[0]!.args).toEqual({ query: "pricing", limit: 30, folder_id: "fol_product0000000", max_participants: 15 })
  expect(out).toContain("## Folder: Product (fol_product0000000)")
  expect(out).not.toContain("Deal review")
  await expect(tools.searchMeetings({ folder: "Sales" })).rejects.toThrow("not one of the folders you may read")
  await expect(tools.searchMeetings({ cursor: "cur_1" })).rejects.toThrow("also pass the folder")
  expect((await tools.searchMeetings({ folder: "Planning", cursor: "cur_1" })).startsWith("<pagination")).toBe(true)
})

test("reading meetings reports the ones outside the allowed folders as not found", async () => {
  const { upstream, calls } = fakeUpstream()
  const tools = new GranolaTools(upstream, ["Product"])
  const out = await tools.getMeetings({ ids: ["not_aaaaaaaaaaaaaa", "not_ssssssssssssss"] })
  expect(calls.find((c) => c.name === "get_meetings")!.args).toEqual({ meeting_ids: ["not_aaaaaaaaaaaaaa", "not_ssssssssssssss"], attachments: "none", max_participants: 30 })
  expect(out).toContain("- Ship on Friday")
  expect(out).toContain("Not found in the folders you may read: not_ssssssssssssss")
  expect(out).not.toContain("Acme")
  await expect(tools.getMeetings({ ids: ["evt_secret00000000"] })).rejects.toThrow("is not a meeting id")
  await expect(tools.getMeetings({ ids: [] })).rejects.toThrow("ids: pass one or more")
})

test("the MCP endpoint needs its token and serves the filtered tools", async () => {
  const { upstream } = fakeUpstream()
  const handler = mcpHandler(new GranolaTools(upstream, ["Product"]), "secret")
  const post = (body: unknown, token = "secret") =>
    handler(new Request("http://127.0.0.1/mcp", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }))

  expect((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "wrong")).status).toBe(401)
  const init = await (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } })).json()
  expect(init.result.protocolVersion).toBe("2025-03-26")
  expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202)
  const list = await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json()
  expect(list.result.tools.map((t: any) => t.name)).toEqual(["list_folders", "search_meetings", "get_meetings"])
  const folders = await (await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_folders", arguments: {} } })).json()
  expect(folders.result.content[0].text).toContain("- Planning (fol_planning000000), inside Product")
  const bad = await (await post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_meetings", arguments: { ids: ["x"] } } })).json()
  expect(bad.result.isError).toBe(true)
})

function fakeAuthServer() {
  let polls = 0
  const forms: Record<string, string>[] = []
  const fetcher = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith("/.well-known/oauth-authorization-server"))
      return Response.json({ token_endpoint: "https://auth/token", device_authorization_endpoint: "https://auth/device", registration_endpoint: "https://auth/register", revocation_endpoint: "https://auth/revoke" })
    if (url === "https://auth/register") return Response.json({ client_id: "client_1" })
    const form = Object.fromEntries(new URLSearchParams(String(init?.body)))
    forms.push(form)
    if (url === "https://auth/device") return Response.json({ device_code: "dev_1", user_code: "ABCD-EFGH", verification_uri: "https://auth/activate", expires_in: 300, interval: 5 })
    if (url === "https://auth/token" && form.grant_type === "refresh_token")
      return Response.json({ access_token: "access_2", refresh_token: "refresh_2", expires_in: 3600 })
    if (url === "https://auth/token") {
      polls++
      if (polls === 1) return Response.json({ error: "authorization_pending" }, { status: 400 })
      const idToken = `x.${Buffer.from(JSON.stringify({ email: "bot@example.com", name: "NucBot" })).toString("base64url")}.y`
      return Response.json({ access_token: "access_1", refresh_token: "refresh_1", expires_in: 3600, id_token: idToken })
    }
    return new Response("{}", { status: 200 })
  }) as typeof fetch
  return { fetcher, forms }
}

test("device sign-in saves a private session and refreshes it when it expires", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "nucbot-granola-"))
  const file = path.join(dir, "granola.json")
  const { fetcher, forms } = fakeAuthServer()
  const auth = new GranolaAuth(file, fetcher, "https://auth")
  let shown = ""
  const session = await auth.login((c) => (shown = c.user_code), async () => {})
  expect(shown).toBe("ABCD-EFGH")
  expect(session).toMatchObject({ client_id: "client_1", access_token: "access_1", refresh_token: "refresh_1", email: "bot@example.com", name: "NucBot" })
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect(forms.find((f) => f.grant_type?.endsWith("device_code"))).toMatchObject({ device_code: "dev_1", client_id: "client_1", resource: "https://mcp.granola.ai/mcp" })
  expect(await auth.token()).toBe("access_1")

  await Bun.write(file, JSON.stringify({ ...session, expires_at: Date.now() - 1 }))
  const fresh = new GranolaAuth(file, fetcher, "https://auth")
  const [a, b] = await Promise.all([fresh.token(), fresh.token()])
  expect([a, b]).toEqual(["access_2", "access_2"])
  expect(forms.filter((f) => f.grant_type === "refresh_token")).toHaveLength(1)
  expect(await Bun.file(file).json()).toMatchObject({ refresh_token: "refresh_2", email: "bot@example.com" })
})

test("the Granola MCP client keeps the session, reads SSE answers and refreshes on 401", async () => {
  const seen: { auth: string | null; session: string | null; method: string }[] = []
  let rejected = false
  const fetcher = (async (_: URL | RequestInfo, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    const msg = JSON.parse(String(init?.body))
    seen.push({ auth: headers.get("authorization"), session: headers.get("mcp-session-id"), method: msg.method })
    if (msg.method === "tools/call" && !rejected) {
      rejected = true
      return new Response("", { status: 401 })
    }
    if (msg.method === "initialize") return Response.json({ jsonrpc: "2.0", id: msg.id, result: {} }, { headers: { "mcp-session-id": "s1" } })
    if (!msg.id) return new Response(null, { status: 202 })
    return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "ok" }] } })}\n\n`, { headers: { "content-type": "text/event-stream" } })
  }) as typeof fetch
  let token = "t1"
  const auth = { token: async () => token, refresh: async () => (token = "t2") } as unknown as GranolaAuth
  const result = await new GranolaMcp(auth, "https://mcp", fetcher).call("get_account_info", {})
  expect(result.content[0]!.text).toBe("ok")
  expect(seen.map((s) => s.method)).toEqual(["initialize", "notifications/initialized", "tools/call", "tools/call"])
  expect(seen[2]).toEqual({ auth: "Bearer t1", session: "s1", method: "tools/call" })
  expect(seen[3]!.auth).toBe("Bearer t2")
})

test("engine config adds Granola as a local endpoint and denies it by default", () => {
  const config = JSON.parse(engineConfig({ OPENCODE_API_KEY: "k" }, { url: "http://127.0.0.1:1234/mcp", token: "t" }))
  expect(config.mcp.granola).toEqual({ type: "remote", url: "http://127.0.0.1:1234/mcp", oauth: false, headers: { Authorization: "Bearer t" } })
  expect(config.permission["granola_*"]).toBe("deny")
  expect(JSON.parse(engineConfig({ OPENCODE_API_KEY: "k" })).mcp).toBeUndefined()
})

test("agent Granola rules survive a round trip through the admin editor", () => {
  const file = `---\ndescription: Test\nmode: primary\npermission:\n  read: allow\n  "linear_*": deny\n  "granola_*": deny\n  "granola_get_meetings": allow\n---\n\nWork.\n`
  const agent = parseAgent("t", file, {}, [])
  expect(agent.tools).toEqual([["read", "allow"]])
  expect(agent.granola).toEqual({ rest: "deny", rules: [["get_meetings", "allow"]] })
  const rendered = renderAgent(file, checkAgentUpdate({ ...agent, model: null, temperature: null }))
  expect(rendered).toContain(`  "granola_*": deny\n  granola_get_meetings: allow`)
  const old = checkAgentUpdate({ ...agent, model: null, temperature: null, granola: undefined })
  expect(old.granola).toEqual({ rest: "deny", rules: [] })
  expect(parseAgent("t", file.replace(/ {2}"granola.*\n/g, ""), {}, []).granola.rest).toBe("deny")
})
