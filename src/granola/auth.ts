import { chmod, mkdir, rename } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export const GRANOLA_MCP_URL = "https://mcp.granola.ai/mcp"
export const GRANOLA_ISSUER = "https://mcp-auth.granola.ai"
const SCOPE = "openid email profile offline_access"
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
const EARLY_MS = 60_000

type Metadata = { token_endpoint: string; device_authorization_endpoint: string; registration_endpoint: string; revocation_endpoint?: string }
export type Session = { client_id: string; access_token: string; refresh_token?: string; expires_at: number; email?: string; name?: string; at: string }
type TokenResponse = { access_token?: string; refresh_token?: string; expires_in?: number; id_token?: string; error?: string; error_description?: string }
export type DeviceCode = { user_code: string; verification_uri: string; verification_uri_complete?: string; expires_in: number }

export class GranolaAuthError extends Error {}

export function granolaAuthFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.NUCBOT_DATA_DIR ?? path.join(os.homedir(), ".nucbot-server"), "granola.json")
}

function claims(idToken: string | undefined): { email?: string; name?: string } {
  try {
    const body = JSON.parse(Buffer.from(idToken!.split(".")[1]!, "base64url").toString("utf8"))
    return { email: typeof body.email === "string" ? body.email : undefined, name: typeof body.name === "string" ? body.name : undefined }
  } catch {
    return {}
  }
}

export class GranolaAuth {
  private metadata?: Metadata
  private session?: Session
  private refreshing?: Promise<string>

  constructor(
    readonly file: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly issuer = GRANOLA_ISSUER,
    private readonly resource = GRANOLA_MCP_URL,
  ) {}

  private async meta(): Promise<Metadata> {
    if (this.metadata) return this.metadata
    const res = await this.fetcher(`${this.issuer}/.well-known/oauth-authorization-server`, { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new GranolaAuthError(`Granola sign-in is unavailable (${res.status})`)
    this.metadata = (await res.json()) as Metadata
    return this.metadata
  }

  private async form(url: string, fields: Record<string, string>): Promise<{ status: number; body: any }> {
    const res = await this.fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(fields),
      signal: AbortSignal.timeout(15_000),
    })
    return { status: res.status, body: await res.json().catch(() => ({})) }
  }

  async load(): Promise<Session | undefined> {
    if (this.session) return this.session
    const file = Bun.file(this.file)
    if (!(await file.exists())) return undefined
    const data = (await file.json().catch(() => undefined)) as Session | undefined
    if (data?.client_id && data.access_token) this.session = data
    return this.session
  }

  private async save(session: Session) {
    await mkdir(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    await Bun.write(tmp, JSON.stringify(session, null, 2))
    await chmod(tmp, 0o600)
    await rename(tmp, this.file)
    this.session = session
  }

  private async register(): Promise<string> {
    const { registration_endpoint } = await this.meta()
    const res = await this.fetcher(registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "NucBot",
        grant_types: ["authorization_code", DEVICE_GRANT, "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        redirect_uris: ["http://127.0.0.1:53682/callback"],
      }),
      signal: AbortSignal.timeout(15_000),
    })
    const body = (await res.json().catch(() => ({}))) as { client_id?: string; error_description?: string }
    if (!res.ok || !body.client_id) throw new GranolaAuthError(`Granola did not register NucBot: ${body.error_description ?? res.status}`)
    return body.client_id
  }

  private store(clientId: string, token: TokenResponse, previous?: Session): Session {
    const who = claims(token.id_token)
    return {
      client_id: clientId,
      access_token: token.access_token!,
      refresh_token: token.refresh_token ?? previous?.refresh_token,
      expires_at: Date.now() + (token.expires_in ?? 3600) * 1000,
      email: who.email ?? previous?.email,
      name: who.name ?? previous?.name,
      at: new Date().toISOString(),
    }
  }

  async login(show: (code: DeviceCode) => void, sleep = (ms: number) => Bun.sleep(ms)): Promise<Session> {
    const meta = await this.meta()
    const clientId = (await this.load())?.client_id ?? (await this.register())
    const start = await this.form(meta.device_authorization_endpoint, { client_id: clientId, scope: SCOPE, resource: this.resource })
    if (start.status !== 200 || !start.body.device_code) throw new GranolaAuthError(`Granola did not start the sign-in: ${start.body.error_description ?? start.status}`)
    show(start.body as DeviceCode)
    let interval = Math.max(Number(start.body.interval) || 5, 1) * 1000
    const deadline = Date.now() + (Number(start.body.expires_in) || 300) * 1000
    while (Date.now() < deadline) {
      await sleep(interval)
      const { body } = await this.form(meta.token_endpoint, { grant_type: DEVICE_GRANT, device_code: start.body.device_code, client_id: clientId, resource: this.resource })
      if (body.access_token) {
        const session = this.store(clientId, body)
        await this.save(session)
        return session
      }
      if (body.error === "authorization_pending") continue
      if (body.error === "slow_down") {
        interval += 5000
        continue
      }
      if (body.error === "access_denied") throw new GranolaAuthError("The sign-in was declined")
      if (body.error === "expired_token") break
      throw new GranolaAuthError(`Granola sign-in failed: ${body.error_description ?? body.error ?? "no token"}`)
    }
    throw new GranolaAuthError("The code expired before it was confirmed. Run the sign-in again.")
  }

  async token(): Promise<string> {
    const session = await this.load()
    if (!session) throw new GranolaAuthError("NucBot is not signed in to Granola: run `bun run granola:login` on the server")
    if (session.expires_at - EARLY_MS > Date.now()) return session.access_token
    return this.refresh()
  }

  refresh(): Promise<string> {
    this.refreshing ??= this.doRefresh().finally(() => (this.refreshing = undefined))
    return this.refreshing
  }

  private async doRefresh(): Promise<string> {
    const session = await this.load()
    if (!session?.refresh_token) throw new GranolaAuthError("The Granola sign-in expired: run `bun run granola:login` on the server")
    const { token_endpoint } = await this.meta()
    const { body } = await this.form(token_endpoint, { grant_type: "refresh_token", refresh_token: session.refresh_token, client_id: session.client_id, resource: this.resource })
    if (!body.access_token) throw new GranolaAuthError(`The Granola sign-in expired (${body.error ?? "no token"}): run \`bun run granola:login\` on the server`)
    const next = this.store(session.client_id, body, session)
    await this.save(next)
    return next.access_token
  }

  async logout() {
    const session = await this.load()
    if (session?.refresh_token) {
      const meta = await this.meta().catch(() => undefined)
      if (meta?.revocation_endpoint)
        await this.form(meta.revocation_endpoint, { token: session.refresh_token, token_type_hint: "refresh_token", client_id: session.client_id }).catch(() => undefined)
    }
    await Bun.file(this.file).delete().catch(() => undefined)
    this.session = undefined
  }
}
