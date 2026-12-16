import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readdir, rm, stat, utimes } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import type { GitHubAccount, RepoRef } from "../github/account.ts"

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

export type WorkOwner = { uid: number; gid: number }

function safeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9-]/g, "-")
}

export function repoKey(ref: RepoRef): string {
  return `${ref.owner}/${ref.repo}`.toLowerCase()
}

export class RepoCache {
  private locks = new Map<string, Promise<unknown>>()
  private fetchedAt = new Map<string, number>()

  constructor(
    readonly root: string,
    private readonly github: GitHubAccount,
    readonly workRoot: string = path.join(root, "..", "work"),
    private readonly workOwner?: WorkOwner,
  ) {}

  get cardsRoot(): string {
    return path.join(path.dirname(this.workRoot), "cards")
  }

  async workspace(ref: RepoRef, name: string): Promise<string> {
    const dir = path.join(this.workRoot, ref.owner.toLowerCase(), ref.repo.toLowerCase(), safeName(name))
    return this.copy(ref, dir)
  }

  async cardWorkspace(refs: RepoRef[], name: string): Promise<string> {
    const dir = path.join(this.cardsRoot, safeName(name))
    await mkdir(dir, { recursive: true })
    for (const ref of refs) await this.copy(ref, path.join(dir, ref.owner.toLowerCase(), ref.repo.toLowerCase()))
    if (this.workOwner) await exec("chown", [`${this.workOwner.uid}:${this.workOwner.gid}`, dir, ...refs.map((r) => path.join(dir, r.owner.toLowerCase()))])
    const now = new Date()
    await utimes(dir, now, now)
    return dir
  }

  async cachedRepos(): Promise<RepoRef[]> {
    const found: RepoRef[] = []
    for (const owner of await readdir(this.root, { withFileTypes: true }).catch(() => [])) {
      if (!owner.isDirectory() || owner.name.startsWith("_")) continue
      for (const repo of await readdir(path.join(this.root, owner.name), { withFileTypes: true }).catch(() => [])) {
        if (repo.isDirectory() && existsSync(path.join(this.root, owner.name, repo.name, ".git"))) found.push({ owner: owner.name, repo: repo.name })
      }
    }
    return found
  }

  private async copy(ref: RepoRef, dir: string): Promise<string> {
    const shared = await this.checkout(ref)
    const key = `work:${dir}`
    const previous = this.locks.get(key) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(async () => {
      if (existsSync(path.join(dir, ".git"))) {
        const now = new Date()
        await utimes(dir, now, now)
        return dir
      }
      await mkdir(path.dirname(dir), { recursive: true })
      const git = (args: string[], cwd?: string) => exec("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })
      try {
        await git(["clone", "--quiet", "--no-hardlinks", "--no-tags", shared, dir])
        await git(["remote", "set-url", "origin", `https://github.com/${ref.owner}/${ref.repo}.git`], dir)
        await git(["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"], dir)
        if (this.workOwner) await exec("chown", ["-R", `${this.workOwner.uid}:${this.workOwner.gid}`, dir])
      } catch (err) {
        await rm(dir, { recursive: true, force: true })
        throw err
      }
      return dir
    })
    this.locks.set(key, next)
    return next
  }

  async pruneWork(maxAgeMs: number): Promise<number> {
    let removed = 0
    const children = async (dir: string) =>
      (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name))
    for (const owner of await children(this.workRoot)) {
      for (const repo of await children(owner)) {
        for (const work of await children(repo)) {
          const info = await stat(work).catch(() => undefined)
          if (!info || Date.now() - info.mtimeMs < maxAgeMs) continue
          await rm(work, { recursive: true, force: true })
          removed++
        }
      }
    }
    for (const card of await children(this.cardsRoot)) {
      const info = await stat(card).catch(() => undefined)
      if (!info || Date.now() - info.mtimeMs < maxAgeMs) continue
      await rm(card, { recursive: true, force: true })
      removed++
    }
    return removed
  }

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
