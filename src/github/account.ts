import { execFile } from "node:child_process"
import { promisify } from "node:util"

const exec = promisify(execFile)

export type RepoRef = { owner: string; repo: string }

export type RepoAccess = {
  token?: string
  defaultBranch: string
  private: boolean
}

const API = "https://api.github.com"
const HEADERS = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "nucbot" }

export class RepoNotAccessible extends Error {
  constructor(
    readonly ref: RepoRef,
    message = `${ref.owner}/${ref.repo} was not found, or NucBot's GitHub account has no access to it.`,
  ) {
    super(message)
  }
}

export class RepoNotAllowed extends RepoNotAccessible {
  constructor(ref: RepoRef, owners: string[]) {
    super(ref, `NucBot only works on repositories of ${owners.join(", ")}; \`${ref.owner}\` is not one of them.`)
  }
}

function parseOwners(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[\s,]+/)
    .map((owner) => owner.trim())
    .filter(Boolean)
}

export class GitHubAccount {
  readonly owners: string[]

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {
    this.owners = parseOwners(env.NUCBOT_GITHUB_OWNERS)
  }

  allows(owner: string): boolean {
    return this.owners.length === 0 || this.owners.some((o) => o.toLowerCase() === owner.toLowerCase())
  }

  async token(): Promise<string | undefined> {
    const fromEnv = this.env.GH_TOKEN || this.env.GITHUB_TOKEN
    if (fromEnv) return fromEnv
    try {
      const { stdout } = await exec("gh", ["auth", "token", "--hostname", "github.com"], { env: this.env, timeout: 10_000 })
      return stdout.trim() || undefined
    } catch {
      return undefined
    }
  }

  async user(): Promise<{ login: string; id: number } | undefined> {
    const token = await this.token()
    if (!token) return undefined
    const res = await fetch(`${API}/user`, { headers: { ...HEADERS, authorization: `token ${token}` } })
    if (!res.ok) throw new Error(`GitHub user lookup returned ${res.status}`)
    const user = (await res.json()) as { login: string; id: number }
    return { login: user.login, id: user.id }
  }

  async login(): Promise<string | undefined> {
    return (await this.user())?.login
  }

  async readAccess(ref: RepoRef): Promise<RepoAccess> {
    if (!this.allows(ref.owner)) throw new RepoNotAllowed(ref, this.owners)
    const token = await this.token()
    const res = await fetch(`${API}/repos/${ref.owner}/${ref.repo}`, {
      headers: token ? { ...HEADERS, authorization: `token ${token}` } : HEADERS,
    })
    if (res.status === 401) throw new Error("GitHub rejected NucBot's token; log in again with gh auth login")
    if (res.status === 404 || res.status === 403) throw new RepoNotAccessible(ref)
    if (!res.ok) throw new Error(`GitHub repository lookup returned ${res.status}`)
    const repo = (await res.json()) as { default_branch: string; private: boolean }
    return { token, defaultBranch: repo.default_branch, private: repo.private }
  }
}
