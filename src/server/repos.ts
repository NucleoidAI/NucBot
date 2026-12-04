import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import type { GitHubApp, RepoRef } from "../github/app.ts"

const exec = promisify(execFile)
const FETCH_INTERVAL_MS = 60_000
const REPO_PATTERN = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/

export function parseRepo(value: string): RepoRef | undefined {
  const cleaned = value
    .trim()
    .replace(/^<|>$/g, "")
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .split(/[/?#|]/)
    .slice(0, 2)
    .join("/")
  if (!REPO_PATTERN.test(cleaned)) return undefined
  const [owner, repo] = cleaned.split("/") as [string, string]
  if (repo === "." || repo === "..") return undefined
  return { owner, repo }
}

export function findRepoCandidates(text: string): RepoRef[] {
  const found: RepoRef[] = []
  const add = (value: string) => {
    const ref = parseRepo(value)
    if (ref && !found.some((f) => repoKey(f) === repoKey(ref))) found.push(ref)
  }
  for (const m of text.matchAll(/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)/gi)) add(m[1]!)
  const withoutUrls = text.replace(/<?https?:\/\/\S+/g, " ")
  for (const m of withoutUrls.matchAll(/(?<![\w./@-])([A-Za-z0-9-]+\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)(?![\w/])/g)) add(m[1]!)
  return found.slice(0, 3)
}

export function repoKey(ref: RepoRef): string {
  return `${ref.owner}/${ref.repo}`.toLowerCase()
}

export class RepoCache {
  private locks = new Map<string, Promise<unknown>>()
  private fetchedAt = new Map<string, number>()

  constructor(
    readonly root: string,
    private readonly github: GitHubApp,
  ) {}

  async scratch(): Promise<string> {
    const dir = path.join(this.root, "_scratch")
    await mkdir(dir, { recursive: true })
    return dir
  }

  checkout(ref: RepoRef): Promise<string> {
    const key = repoKey(ref)
    const previous = this.locks.get(key) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(() => this.sync(ref))
    this.locks.set(key, next)
    return next
  }

  private async sync(ref: RepoRef): Promise<string> {
    const key = repoKey(ref)
    const dir = path.join(this.root, ref.owner.toLowerCase(), ref.repo.toLowerCase())
    const fresh = Date.now() - (this.fetchedAt.get(key) ?? 0) < FETCH_INTERVAL_MS
    if (fresh && existsSync(path.join(dir, ".git"))) return dir

    const access = await this.github.readAccess(ref)
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    if (access.token) {
      const basic = Buffer.from(`x-access-token:${access.token}`).toString("base64")
      Object.assign(env, {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
      })
    }
    const git = (args: string[], cwd?: string) => exec("git", args, { cwd, env, maxBuffer: 16 * 1024 * 1024 })
    const branch = access.defaultBranch

    if (!existsSync(path.join(dir, ".git"))) {
      await mkdir(path.dirname(dir), { recursive: true })
      await git([
        "clone",
        "--quiet",
        "--single-branch",
        "--no-tags",
        "--branch",
        branch,
        `https://github.com/${ref.owner}/${ref.repo}.git`,
        dir,
      ])
    } else {
      await git(["fetch", "--quiet", "--prune", "--no-tags", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], dir)
      await git(["checkout", "--quiet", "--force", "-B", branch, `origin/${branch}`], dir)
      await git(["clean", "--quiet", "-fdx"], dir)
    }
    this.fetchedAt.set(key, Date.now())
    return dir
  }
}
