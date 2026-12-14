export type LinearTool = { name: string; title: string; description: string; access: "read" | "write" | "destructive" }

const DEFAULT_URL = "https://mcp.linear.app/mcp"
const TTL_MS = 60 * 60 * 1000

let cache: { at: number; tools: LinearTool[] } | undefined

async function rpc(url: string, headers: Record<string, string>, body: unknown): Promise<{ data: any; session?: string }> {
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`Linear answered ${res.status}`)
  const text = await res.text()
  const json = text.trim().startsWith("{") ? text : text.match(/^data: (\{.*\})$/m)?.[1]
  return { data: json ? JSON.parse(json) : undefined, session: res.headers.get("mcp-session-id") ?? undefined }
}

export async function linearTools(env: NodeJS.ProcessEnv = process.env): Promise<LinearTool[]> {
  const key = env.LINEAR_API_KEY
  if (!key) return []
  if (cache && Date.now() - cache.at < TTL_MS) return cache.tools
  const url = env.LINEAR_MCP_URL || DEFAULT_URL
  const headers: Record<string, string> = {
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  }
  const init = await rpc(url, headers, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "nucbot-admin", version: "1" } },
  })
  if (init.session) headers["mcp-session-id"] = init.session
  await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }).then((r) => r.text())
  const list = await rpc(url, headers, { jsonrpc: "2.0", id: 2, method: "tools/list" })
  const tools: LinearTool[] = ((list.data?.result?.tools ?? []) as any[])
    .map((t) => ({
      name: String(t.name),
      title: String(t.title ?? t.annotations?.title ?? t.name),
      description: String(t.description ?? "").split("\n")[0]!.trim(),
      access: (t.annotations?.readOnlyHint ? "read" : t.annotations?.destructiveHint ? "destructive" : "write") as LinearTool["access"],
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  cache = { at: Date.now(), tools }
  return tools
}
