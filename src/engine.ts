import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync, readFileSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { createOpencodeClient as createClient, type OpencodeClient as Client } from "@opencode-ai/sdk/v2"

export type EngineEvent = { type: string; properties: Record<string, any> }
type Listener = (event: EngineEvent) => void

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
export const CONFIG_DIR = path.join(ROOT, "engine")
const CONFIG = readFileSync(path.join(CONFIG_DIR, "config.json"), "utf8")

export const PROVIDERS = [
  { id: "opencode-go", key: "OPENCODE_API_KEY", model: "opencode-go/kimi-k3.1-pro", small: "opencode-go/deepseek-v4.1-flash" },
  { id: "openrouter", key: "OPENROUTER_API_KEY", model: "openrouter/anthropic/claude-sonnet-5.5", small: "openrouter/anthropic/claude-sonnet-5.5" },
]
export const PROVIDER_KEYS = [...new Set(PROVIDERS.map((p) => p.key))]

export function defaultModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.NUCBOT_MODEL || PROVIDERS.find((p) => env[p.key])?.model || PROVIDERS[0]!.model
}

export type ModelInfo = { id: string; provider: string; name: string; input?: number; output?: number; context?: number }

const LINEAR_MCP_URL = "https://mcp.linear.app/mcp"

export type RemoteMcp = { url: string; token: string }

export function engineConfig(env: NodeJS.ProcessEnv = process.env, granola?: RemoteMcp, slack?: RemoteMcp): string {
  const config = JSON.parse(CONFIG)
  const model = defaultModel(env)
  const providerID = model.slice(0, model.indexOf("/"))
  const enabled = PROVIDERS.filter((p) => env[p.key]).map((p) => p.id)
  config.model = model
  config.small_model = env.NUCBOT_SMALL_MODEL || PROVIDERS.find((p) => p.id === providerID)?.small || model
  config.enabled_providers = [...new Set([...enabled, providerID])]
  const key = env.LINEAR_API_KEY
  if (key)
    config.mcp = {
      ...config.mcp,
      linear: {
        type: "remote",
        url: env.LINEAR_MCP_URL || LINEAR_MCP_URL,
        oauth: false,
        headers: { Authorization: `Bearer ${key}` },
      },
    }
  if (granola) {
    config.mcp = {
      ...config.mcp,
      granola: { type: "remote", url: granola.url, oauth: false, headers: { Authorization: `Bearer ${granola.token}` } },
    }
    config.permission = { ...config.permission, "granola_*": "deny" }
  }
  if (slack) {
    config.mcp = {
      ...config.mcp,
      slack: { type: "remote", url: slack.url, oauth: false, headers: { Authorization: `Bearer ${slack.token}` } },
    }
    config.permission = { ...config.permission, "slack_*": "deny" }
  }
  return JSON.stringify(config)
}

const REAL_BINARY_MIN_BYTES = 1024 * 1024

export class EngineNotFound extends Error {}

export type EngineOptions = {
  env?: NodeJS.ProcessEnv
  uid?: number
  gid?: number
  configDir?: string
  granola?: RemoteMcp
  slack?: RemoteMcp
}

function isRealBinary(file: string): boolean {
  try {
    return statSync(file).size >= REAL_BINARY_MIN_BYTES
  } catch {
    return false
  }
}

export function resolveEngineBinary(): string {
  const override = process.env.NUCBOT_ENGINE_BIN
  if (override) return override

  const require = createRequire(import.meta.url)
  let wrapperDir: string
  try {
    wrapperDir = path.dirname(require.resolve("opencode-ai/package.json"))
  } catch {
    throw new EngineNotFound("opencode-ai")
  }

  const installed = path.join(wrapperDir, "bin", "opencode.exe")
  if (isRealBinary(installed)) return installed

  const fromWrapper = createRequire(path.join(wrapperDir, "package.json"))
  const platform = process.platform === "win32" ? "windows" : process.platform
  const base = `opencode-${platform}-${process.arch}`
  const executable = process.platform === "win32" ? "opencode.exe" : "opencode"
  for (const name of [base, `${base}-baseline`, `${base}-musl`, `${base}-baseline-musl`]) {
    try {
      const candidate = path.join(path.dirname(fromWrapper.resolve(`${name}/package.json`)), "bin", executable)
      if (isRealBinary(candidate)) return candidate
    } catch {
      continue
    }
  }
  throw new EngineNotFound(`${base}`)
}

export class Engine {
  url = ""
  client!: Client
  private proc?: ChildProcessWithoutNullStreams
  private listeners = new Set<Listener>()
  private stopped = false
  private stderrTail = ""

  constructor(
    readonly directory: string,
    private readonly options: EngineOptions = {},
  ) {}

  clientFor(directory: string): Client {
    return createClient({ baseUrl: this.url, directory })
  }

  async start(externalUrl?: string) {
    this.url = externalUrl ?? (await this.spawn())
    this.client = createClient({ baseUrl: this.url, directory: this.directory })
    await this.connectEvents()
  }

  private spawn(): Promise<string> {
    const bin = resolveEngineBinary()
    if (!existsSync(bin)) throw new EngineNotFound(bin)
    const proc = spawn(bin, ["serve", "--hostname=127.0.0.1", "--port=0"], {
      cwd: this.directory,
      env: { ...(this.options.env ?? process.env), OPENCODE_CONFIG_DIR: this.options.configDir ?? CONFIG_DIR, OPENCODE_CONFIG_CONTENT: engineConfig(process.env, this.options.granola, this.options.slack) },
      stdio: ["pipe", "pipe", "pipe"],
      ...(this.options.uid !== undefined ? { uid: this.options.uid } : {}),
      ...(this.options.gid !== undefined ? { gid: this.options.gid } : {}),
      windowsHide: true,
    })
    proc.stdin.end()
    this.proc = proc
    proc.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-4000)
    })

    return new Promise((resolve, reject) => {
      let buffer = ""
      let settled = false
      const done = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn()
      }
      const timer = setTimeout(() => {
        proc.kill()
        done(() => reject(new Error(`NucBot server did not start within 30 seconds${this.tail()}`)))
      }, 30_000)
      proc.stdout.on("data", (chunk: Buffer) => {
        if (settled) return
        buffer += chunk.toString()
        const match = buffer.match(/server listening on (https?:\/\/\S+)/)
        if (match) done(() => resolve(match[1]!))
      })
      proc.on("error", (err) => done(() => reject(new EngineNotFound(`${bin}: ${err.message}`))))
      proc.on("exit", (code) => done(() => reject(new Error(`NucBot server exited before it was ready (code ${code})${this.tail()}`))))
    })
  }

  private tail(): string {
    return this.stderrTail.trim() ? `\n${this.stderrTail.trim()}` : ""
  }

  private connectEvents(): Promise<void> {
    return new Promise((resolve) => {
      let first = true
      const ready = () => {
        if (!first) return
        first = false
        resolve()
      }
      const loop = async () => {
        while (!this.stopped) {
          try {
            const res = await fetch(`${this.url}/global/event`, { headers: { accept: "text/event-stream" } })
            if (!res.ok || !res.body) throw new Error(`event stream returned ${res.status}`)
            ready()
            const reader = res.body.getReader()
            const decoder = new TextDecoder()
            let buffer = ""
            while (true) {
              const { value, done } = await reader.read()
              if (done) break
              buffer += decoder.decode(value, { stream: true })
              let idx: number
              while ((idx = buffer.indexOf("\n\n")) !== -1) {
                const chunk = buffer.slice(0, idx)
                buffer = buffer.slice(idx + 2)
                const data = chunk
                  .split("\n")
                  .filter((l) => l.startsWith("data:"))
                  .map((l) => l.slice(5).trimStart())
                  .join("\n")
                if (data) this.dispatch(data)
              }
            }
          } catch {
            ready()
          }
          if (!this.stopped) await sleep(500)
        }
      }
      void loop()
    })
  }

  private dispatch(raw: string) {
    let parsed: any
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    const payload = parsed.payload ?? parsed
    if (!payload?.type) return
    const event: EngineEvent = { type: payload.type, properties: payload.properties ?? payload.data ?? {} }
    for (const fn of this.listeners) fn(event)
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  async models(): Promise<ModelInfo[]> {
    const res = await this.client.config.providers()
    const out: ModelInfo[] = []
    for (const provider of res.data?.providers ?? []) {
      for (const [id, m] of Object.entries(provider.models ?? {})) {
        const model = m as { name?: string; cost?: { input?: number; output?: number }; limit?: { context?: number } }
        out.push({ id: `${provider.id}/${id}`, provider: provider.id, name: model.name ?? id, input: model.cost?.input, output: model.cost?.output, context: model.limit?.context })
      }
    }
    return out.sort((a, b) => a.id.localeCompare(b.id))
  }

  async reload() {
    const res = await fetch(`${this.url}/global/dispose`, { method: "POST" })
    if (!res.ok) throw new Error(`NucBot server did not reload (${res.status})`)
  }

  stop() {
    this.stopped = true
    if (this.proc && this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill()
  }
}
