import { readFileSync } from "node:fs"
import { createAppAuth } from "@octokit/auth-app"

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
    message = `${ref.owner}/${ref.repo} was not found, or the NucBot GitHub App is not installed on it.`,
  ) {
    super(message)
  }
}

export class RepoNotAllowed extends RepoNotAccessible {
  constructor(ref: RepoRef, owners: string[]) {
    super(ref, `NucBot only works on repositories of ${owners.join(", ")}; \`${ref.owner}\` is not one of them.`)
  }
}

export type Installation = { id: number; account: string }

function loadPrivateKey(): string | undefined {
  const inline = process.env.GITHUB_APP_PRIVATE_KEY
  if (inline) return inline.replace(/\\n/g, "\n")
  const file = process.env.GITHUB_APP_PRIVATE_KEY_PATH
  return file ? readFileSync(file, "utf8") : undefined
}

function parseOwners(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[\s,]+/)
    .map((owner) => owner.trim())
    .filter(Boolean)
}

export class GitHubApp {
  private readonly auth?: ReturnType<typeof createAppAuth>
  readonly owners: string[]

  constructor() {
    const appId = process.env.GITHUB_APP_ID
    const privateKey = loadPrivateKey()
    if (appId && privateKey) this.auth = createAppAuth({ appId, privateKey })
    this.owners = parseOwners(process.env.NUCBOT_GITHUB_OWNERS)
  }

  get configured(): boolean {
    return Boolean(this.auth)
  }

  allows(owner: string): boolean {
    return this.owners.length === 0 || this.owners.some((o) => o.toLowerCase() === owner.toLowerCase())
  }

  async installations(): Promise<Installation[]> {
    if (!this.auth) return []
    const jwt = await this.appJwt()
    const out: Installation[] = []
    for (let page = 1; ; page++) {
      const res = await fetch(`${API}/app/installations?per_page=100&page=${page}`, {
        headers: { ...HEADERS, authorization: `Bearer ${jwt}` },
      })
      if (!res.ok) throw new Error(`GitHub installations lookup returned ${res.status}`)
      const list = (await res.json()) as { id: number; account: { login: string } | null }[]
      for (const i of list) out.push({ id: i.id, account: i.account?.login ?? "" })
      if (list.length < 100) return out
    }
  }

  private async appJwt(): Promise<string> {
    const { token } = await this.auth!({ type: "app" })
    return token
  }

  private async installationId(ref: RepoRef): Promise<number | undefined> {
    if (!this.auth) return undefined
    const res = await fetch(`${API}/repos/${ref.owner}/${ref.repo}/installation`, {
      headers: { ...HEADERS, authorization: `Bearer ${await this.appJwt()}` },
    })
    if (res.status === 404) return undefined
    if (!res.ok) throw new Error(`GitHub installation lookup returned ${res.status}`)
    return ((await res.json()) as { id: number }).id
  }

  async readAccess(ref: RepoRef): Promise<RepoAccess> {
    if (!this.allows(ref.owner)) throw new RepoNotAllowed(ref, this.owners)
    const installationId = await this.installationId(ref)
    let token: string | undefined
    if (installationId !== undefined) {
      const auth = await this.auth!({
        type: "installation",
        installationId,
        repositoryNames: [ref.repo],
        permissions: { contents: "read", metadata: "read" },
      })
      token = auth.token
    }
    const res = await fetch(`${API}/repos/${ref.owner}/${ref.repo}`, {
      headers: token ? { ...HEADERS, authorization: `token ${token}` } : HEADERS,
    })
    if (res.status === 404 || res.status === 403) throw new RepoNotAccessible(ref)
    if (!res.ok) throw new Error(`GitHub repository lookup returned ${res.status}`)
    const repo = (await res.json()) as { default_branch: string; private: boolean }
    return { token, defaultBranch: repo.default_branch, private: repo.private }
  }
}
