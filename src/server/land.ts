import { parseRepo, repoKey } from "./repos.ts"
import type { RepoRef } from "../github/account.ts"

export type LandTarget = { repo: RepoRef; workflow: string; image?: string }

export type LandRun = { url: string; status: string; conclusion: string | null }

export type LandResult =
  | { ok: true; target: LandTarget; branch: string; run?: LandRun }
  | { ok: false; message: string }

const API = "https://api.github.com"
const POLL_MS = 30_000
const MAX_WAIT_MS = 45 * 60_000

export function parseLandTargets(value: string | undefined): LandTarget[] {
  const targets: LandTarget[] = []
  for (const item of (value ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [repo, workflow, image] = item.split(":")
    const ref = repo ? parseRepo(repo) : undefined
    if (!ref || !workflow || !/^[\w.-]+\.ya?ml$/.test(workflow)) continue
    targets.push(image && /^[\w.-]+(\/[\w.-]+)+$/.test(image) ? { repo: ref, workflow, image: image.toLowerCase() } : { repo: ref, workflow })
  }
  return targets
}

export function cardBranches(refs: string[], card: string): string[] {
  const prefix = card.toLowerCase()
  return refs
    .map((r) => r.replace(/^refs\/heads\//, ""))
    .filter((b) => b.toLowerCase() === prefix || b.toLowerCase().startsWith(`${prefix}-`))
}

export function validBranch(branch: string): boolean {
  return /^[\w][\w./-]{0,199}$/.test(branch) && !branch.includes("..") && !branch.endsWith("/") && !branch.endsWith(".lock")
}

export function parseLandRequest(text: string): { repo?: string; branch: string } | undefined {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (words.length === 1) {
    const cut = words[0]!.lastIndexOf(":")
    return cut > 0 ? { repo: words[0]!.slice(0, cut), branch: words[0]!.slice(cut + 1) } : { branch: words[0]! }
  }
  if (words.length === 2) return { repo: words[0]!, branch: words[1]! }
  return undefined
}

export function touchesWorkflows(files: string[]): string[] {
  return files.filter((f) => f.startsWith(".github/"))
}

export function dockmonUpdate(blob: string): { image: string; ok: boolean } | undefined {
  if (!/DockMon/i.test(blob) || !/Container Update/i.test(blob)) return undefined
  const image = blob.match(/Image:\W*([a-z0-9][a-z0-9._-]*(?:\/[a-z0-9._-]+)+)/i)?.[1]
  if (!image) return undefined
  return { image: image.toLowerCase(), ok: /Succeeded/i.test(blob) && !/Failed/i.test(blob) }
}

export class Land {
  constructor(
    private readonly targets: LandTarget[],
    private readonly token: () => Promise<string | undefined>,
    private readonly sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  get enabled(): boolean {
    return this.targets.length > 0
  }

  list(): LandTarget[] {
    return [...this.targets]
  }

  target(name: string): LandTarget | undefined {
    const wanted = name.toLowerCase().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "")
    const exact = this.targets.find((t) => repoKey(t.repo).toLowerCase() === wanted)
    if (exact) return exact
    const named = this.targets.filter((t) => t.repo.repo.toLowerCase() === wanted)
    return named.length === 1 ? named[0] : undefined
  }

  async startBranch(branch: string, repo?: string): Promise<LandResult> {
    if (!validBranch(branch)) return { ok: false, message: `\`${branch.replace(/`/g, "'")}\` is not a branch name.` }
    const names = () => this.targets.map((t) => `\`${t.repo.repo}\``).join(", ")
    const picked = repo ? this.target(repo) : undefined
    if (repo && !picked) return { ok: false, message: `\`${repo.replace(/`/g, "'")}\` is not one of the repositories I deploy to land: ${names()}.` }
    const token = await this.token()
    if (!token) return { ok: false, message: "NucBot has no GitHub login on the server." }
    const found: LandTarget[] = []
    for (const target of picked ? [picked] : this.targets) {
      const exists = await this.api(token, "GET", `/repos/${repoKey(target.repo)}/branches/${encodeURIComponent(branch)}`)
      if (exists) found.push(target)
    }
    if (!found.length) return { ok: false, message: `There is no branch \`${branch}\` in ${picked ? `\`${repoKey(picked.repo)}\`` : names()}.` }
    if (found.length > 1)
      return { ok: false, message: `\`${branch}\` is in more than one repository: ${found.map((t) => `\`${t.repo.repo}\``).join(", ")}. Name one, e.g. \`land ${found[0]!.repo.repo} ${branch}\`.` }
    return this.deploy(token, found[0]!, branch)
  }

  async start(card: string): Promise<LandResult> {
    const token = await this.token()
    if (!token) return { ok: false, message: "NucBot has no GitHub login on the server." }
    const found: { target: LandTarget; branch: string }[] = []
    for (const target of this.targets) {
      const refs = await this.api<{ ref: string }[]>(token, "GET", `/repos/${repoKey(target.repo)}/git/matching-refs/heads/${card.toLowerCase()}`)
      for (const branch of cardBranches((refs ?? []).map((r) => r.ref), card)) found.push({ target, branch })
    }
    if (!found.length) return { ok: false, message: `No branch for ${card} in ${this.targets.map((t) => `\`${repoKey(t.repo)}\``).join(", ")}.` }
    if (found.length > 1)
      return { ok: false, message: `${card} has more than one branch, so I don't know which to deploy: ${found.map((f) => `\`${repoKey(f.target.repo)}:${f.branch}\``).join(", ")}.` }
    const { target, branch } = found[0]!
    return this.deploy(token, target, branch)
  }

  private async deploy(token: string, target: LandTarget, branch: string): Promise<LandResult> {
    const repo = repoKey(target.repo)
    const info = await this.api<{ default_branch: string }>(token, "GET", `/repos/${repo}`)
    if (!info) return { ok: false, message: `Could not read \`${repo}\` on GitHub.` }
    const compare = await this.api<{ files?: { filename: string }[] }>(
      token,
      "GET",
      `/repos/${repo}/compare/${encodeURIComponent(info.default_branch)}...${encodeURIComponent(branch)}?per_page=300`,
    )
    if (!compare) return { ok: false, message: `Could not compare \`${branch}\` with \`${info.default_branch}\`.` }
    const files = (compare.files ?? []).map((f) => f.filename)
    if (files.length >= 300) return { ok: false, message: `\`${branch}\` changes too many files to check, so I won't deploy it.` }
    const workflows = touchesWorkflows(files)
    if (workflows.length)
      return {
        ok: false,
        message: `\`${branch}\` changes ${workflows.map((f) => `\`${f}\``).join(", ")}, so I won't run its workflow: it would run with the repository's secrets. Deploy it by hand after review.`,
      }
    const startedAt = Date.now()
    const dispatched = await this.api(token, "POST", `/repos/${repo}/actions/workflows/${target.workflow}/dispatches`, {
      ref: branch,
      inputs: { environment: "land" },
    })
    if (dispatched === undefined) return { ok: false, message: `GitHub refused to run \`${target.workflow}\` on \`${branch}\`.` }
    return { ok: true, target, branch, run: await this.findRun(token, target, branch, startedAt) }
  }

  async wait(target: LandTarget, branch: string, run: LandRun): Promise<LandRun> {
    const token = await this.token()
    if (!token) return run
    const deadline = Date.now() + MAX_WAIT_MS
    let current = run
    while (current.status !== "completed" && Date.now() < deadline) {
      await this.sleep(POLL_MS)
      current = (await this.findRun(token, target, branch, 0, current.url)) ?? current
    }
    return current
  }

  private async findRun(token: string, target: LandTarget, branch: string, after: number, url?: string): Promise<LandRun | undefined> {
    const path = `/repos/${repoKey(target.repo)}/actions/workflows/${target.workflow}/runs?branch=${encodeURIComponent(branch)}&event=workflow_dispatch&per_page=5`
    for (let attempt = 0; attempt < (url ? 1 : 6); attempt++) {
      const data = await this.api<{ workflow_runs: { html_url: string; status: string; conclusion: string | null; created_at: string }[] }>(token, "GET", path)
      const run = data?.workflow_runs.find((r) => (url ? r.html_url === url : Date.parse(r.created_at) >= after - 60_000))
      if (run) return { url: run.html_url, status: run.status, conclusion: run.conclusion }
      if (!url) await this.sleep(5_000)
    }
    return undefined
  }

  private async api<T = unknown>(token: string, method: string, path: string, body?: unknown): Promise<T | undefined> {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `token ${token}`,
        "user-agent": "nucbot",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    }).catch(() => undefined)
    if (!res?.ok) return undefined
    if (res.status === 204) return {} as T
    return (await res.json()) as T
  }
}
