import { GRANOLA_MCP_URL, type GranolaAuth } from "./auth.ts"

export type UpstreamTool = { name: string; title?: string; description?: string; inputSchema?: Record<string, unknown>; outputSchema?: Record<string, unknown>; annotations?: Record<string, unknown> }
export type CallResult = { content: { type: string; text?: string }[]; structuredContent?: any; isError?: boolean }

const PROTOCOL = "2025-06-18"

export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message)
  }
}

function parseBody(text: string, id: number): any {
  const trimmed = text.trim()
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed)
  const messages = [...trimmed.matchAll(/^data: ?(.*)$/gm)].map((m) => {
    try {
      return JSON.parse(m[1]!)
    } catch {
      return undefined
    }
  })
  return messages.find((m) => m && m.id === id) ?? messages.filter(Boolean).pop()
}

export class GranolaMcp {
  private session?: string
  private ready?: Promise<void>
  private nextId = 1

  constructor(
    private readonly auth: GranolaAuth,
    private readonly url = GRANOLA_MCP_URL,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async send(body: Record<string, unknown>, expectReply: boolean, retried = false): Promise<any> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${await this.auth.token()}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL,
    }
    if (this.session) headers["mcp-session-id"] = this.session
    const res = await this.fetcher(this.url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) })
    if (res.status === 401 && !retried) {
      await this.auth.refresh()
      return this.send(body, expectReply, true)
    }
    if (res.status === 404 && this.session && body.method !== "initialize" && !retried) {
      this.session = undefined
      this.ready = undefined
      await this.init()
      return this.send(body, expectReply, true)
    }
    const text = await res.text()
    if (res.status === 429) throw new UpstreamError("Granola's rate limit was reached. Try again later.", 429)
    if (!res.ok) throw new UpstreamError(`Granola answered ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`, res.status)
    const session = res.headers.get("mcp-session-id")
    if (session) this.session = session
    if (!expectReply) return undefined
    const reply = parseBody(text, body.id as number)
    if (!reply) throw new UpstreamError("Granola sent an empty answer")
    if (reply.error) throw new UpstreamError(`Granola: ${reply.error.message ?? "error"}`)
    return reply.result
  }

  private async request(method: string, params?: Record<string, unknown>): Promise<any> {
    if (method !== "initialize") await this.init()
    return this.send({ jsonrpc: "2.0", id: this.nextId++, method, ...(params ? { params } : {}) }, true)
  }

  init(): Promise<void> {
    this.ready ??= (async () => {
      await this.request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "nucbot", version: "1" } })
      await this.send({ jsonrpc: "2.0", method: "notifications/initialized" }, false)
    })().catch((err) => {
      this.ready = undefined
      throw err
    })
    return this.ready
  }

  async tools(): Promise<UpstreamTool[]> {
    const tools: UpstreamTool[] = []
    let cursor: string | undefined
    for (let i = 0; i < 20; i++) {
      const page = await this.request("tools/list", cursor ? { cursor } : undefined)
      tools.push(...(page?.tools ?? []))
      cursor = page?.nextCursor
      if (!cursor) break
    }
    return tools
  }

  async call(name: string, args: Record<string, unknown>): Promise<CallResult> {
    return (await this.request("tools/call", { name, arguments: args })) as CallResult
  }
}
