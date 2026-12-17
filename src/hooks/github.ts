import { waited, type HookEvent } from "./catalog.ts"

export type PrNode = {
  number: number
  title: string
  url: string
  state: "OPEN" | "CLOSED" | "MERGED"
  merged: boolean
  isDraft: boolean
  createdAt: string
  updatedAt?: string
  mergedAt?: string | null
  closedAt?: string | null
  body?: string | null
  author?: { login: string } | null
  mergedBy?: { login: string } | null
  mergeCommit?: { oid: string } | null
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN"
  baseRefName?: string
  headRefName: string
  repository: { nameWithOwner: string }
  reviews?: { nodes: { id: string; state: string; submittedAt?: string | null; author?: { login: string } | null }[] }
  timelineItems?: { nodes: { createdAt?: string; actor?: { login: string } | null; requestedReviewer?: { login?: string; name?: string } | null }[] }
  commits?: { nodes: { commit: { oid: string; statusCheckRollup?: { state: string } | null } }[] }
}

const FIELDS = `
  number title url state merged isDraft createdAt updatedAt mergedAt closedAt body
  author { login }
  mergedBy { login }
  mergeCommit { oid }
  mergeable
  baseRefName
  headRefName
  repository { nameWithOwner }
  reviews(last: 20) { nodes { id state submittedAt author { login } } }
  timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 10) {
    nodes { ... on ReviewRequestedEvent { createdAt actor { login } requestedReviewer { ... on User { login } ... on Team { name } } } }
  }
  commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }
`

const QUERY = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 50, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { ${FIELDS} } }
  }
}`

async function githubQuery<T>(token: string, query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `bearer ${token}`, "content-type": "application/json", "user-agent": "nucbot" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] }
  if (body.errors?.length) throw new Error(`GitHub: ${body.errors[0]!.message}`)
  return body.data as T
}

export async function searchPullRequests(token: string, q: string, maxPages = 4): Promise<PrNode[]> {
  const out: PrNode[] = []
  let after: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const data = await githubQuery<any>(token, QUERY, { q, after })
    const search = data?.search
    out.push(...((search?.nodes ?? []) as PrNode[]).filter((n) => n && n.number))
    if (!search?.pageInfo?.hasNextPage) break
    after = search.pageInfo.endCursor
  }
  return out
}

const BRANCHES = `query($owner: String!) {
  repositoryOwner(login: $owner) {
    repositories(first: 30, orderBy: { field: PUSHED_AT, direction: DESC }) {
      nodes {
        nameWithOwner pushedAt
        refs(refPrefix: "refs/heads/", first: 50, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) {
          nodes { name target { ... on Commit { committedDate } } }
        }
      }
    }
  }
}`

type RepoBranches = { nameWithOwner: string; pushedAt?: string | null; refs?: { nodes: { name: string; target?: { committedDate?: string } | null }[] } | null }

export async function issueActivity(token: string, owners: string[], since: number, teamKeys: Set<string>): Promise<Map<string, number>> {
  const latest = new Map<string, number>()
  const note = (id: string | undefined, at: number) => {
    if (id && at >= since && at > (latest.get(id) ?? 0)) latest.set(id, at)
  }
  for (const owner of owners) {
    const data = await githubQuery<{ repositoryOwner?: { repositories?: { nodes: RepoBranches[] } } | null }>(token, BRANCHES, { owner })
    for (const repo of data.repositoryOwner?.repositories?.nodes ?? []) {
      if (!repo.pushedAt || Date.parse(repo.pushedAt) < since) break
      for (const ref of repo.refs?.nodes ?? []) note(issueIdOf({ headRefName: ref.name, title: "", body: "" }, teamKeys), Date.parse(ref.target?.committedDate ?? ""))
    }
    for (const pr of await searchPullRequests(token, `is:pr user:${owner} updated:>=${isoMinute(since)}`, 2)) note(issueIdOf(pr, teamKeys), Date.parse(pr.updatedAt ?? ""))
  }
  return latest
}

export async function accountOwners(token: string): Promise<string[]> {
  const headers = { authorization: `token ${token}`, accept: "application/vnd.github+json", "user-agent": "nucbot" }
  const [user, orgs] = await Promise.all([
    fetch("https://api.github.com/user", { headers }).then((r) => (r.ok ? (r.json() as Promise<{ login: string }>) : undefined)),
    fetch("https://api.github.com/user/orgs", { headers }).then((r) => (r.ok ? (r.json() as Promise<{ login: string }[]>) : [])),
  ])
  return [...(user ? [user.login] : []), ...(orgs ?? []).map((o) => o.login)]
}

export function isoMinute(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")
}

const ISSUE_ID = /(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9]{0,9})-(\d{1,7})(?![0-9])/g

export function issueIdOf(pr: Pick<PrNode, "headRefName" | "title" | "body">, teamKeys: Set<string>): string | undefined {
  for (const [i, text] of [pr.headRefName, pr.title, pr.body ?? ""].entries()) {
    for (const m of text.matchAll(ISSUE_ID)) {
      const key = m[1]!.toUpperCase()
      if (teamKeys.has(key) || (!teamKeys.size && i === 0)) return `${key}-${Number(m[2])}`
    }
  }
  return undefined
}

function slack(text: string): string {
  return text.replace(/[<>|]/g, " ").replace(/&/g, "&amp;")
}

export function prVars(pr: PrNode): Record<string, string> {
  return {
    "pr.link": `<${pr.url}|#${pr.number} ${slack(pr.title)}>`,
    "pr.title": pr.title,
    "pr.url": pr.url,
    "pr.number": String(pr.number),
    "pr.repo": pr.repository.nameWithOwner,
    "pr.author": pr.author?.login ?? "someone",
    "pr.branch": pr.headRefName,
  }
}

function base(pr: PrNode, teamKeys: Set<string>) {
  return { repo: pr.repository.nameWithOwner, issueId: issueIdOf(pr, teamKeys), draft: pr.isDraft }
}

function ref(pr: PrNode): string {
  return `${pr.repository.nameWithOwner}#${pr.number}`
}

export function ciState(pr: PrNode): { sha: string; state: string } | undefined {
  const commit = pr.commits?.nodes[0]?.commit
  if (!commit) return undefined
  return { sha: commit.oid, state: commit.statusCheckRollup?.state ?? "NONE" }
}

export function fixReasons(
  pr: PrNode,
  since: number,
  login: string,
  teamKeys: Set<string>,
  done: { reviews?: string[]; conflict?: string } = {},
): { reasons: string[]; reviews: string[]; conflict?: string } {
  const none = { reasons: [], reviews: [] }
  if (pr.state !== "OPEN" || pr.isDraft || pr.author?.login?.toLowerCase() !== login.toLowerCase() || !issueIdOf(pr, teamKeys)) return none
  const reasons: string[] = []
  const recent = (pr.reviews?.nodes ?? []).filter(
    (r) => r.submittedAt && Date.parse(r.submittedAt) >= since && !done.reviews?.includes(r.id) && r.author?.login?.toLowerCase() !== login.toLowerCase(),
  )
  const asked = recent.filter((r) => r.state === "CHANGES_REQUESTED")
  const copilot = recent.filter((r) => r.state === "COMMENTED" && /copilot/i.test(r.author?.login ?? ""))
  if (asked.length) reasons.push(`${[...new Set(asked.map((r) => r.author?.login ?? "someone"))].join(", ")} asked for changes`)
  if (copilot.length) reasons.push("Copilot reviewed it")
  const head = pr.commits?.nodes[0]?.commit.oid
  const conflict = pr.mergeable === "CONFLICTING" && head && head !== done.conflict ? head : undefined
  if (conflict) reasons.push(`it conflicts with \`${pr.baseRefName ?? "the base branch"}\``)
  return { reasons, reviews: [...asked, ...copilot].map((r) => r.id), conflict }
}

export function prEvents(pr: PrNode, since: number, ci: Record<string, string>, teamKeys: Set<string>, record: boolean): HookEvent[] {
  const events: HookEvent[] = []
  const at = (value?: string | null) => (value ? Date.parse(value) : 0)
  const common = base(pr, teamKeys)
  const vars = prVars(pr)
  const link = common.issueId ? ` (${common.issueId})` : ""
  const name = `#${pr.number} in ${common.repo}${link}`
  const add = (type: HookEvent["type"], key: string, when: number, summary: string, extra: Record<string, string> = {}) =>
    events.push({ type, key, at: when, summary, ...common, vars: { ...vars, ...extra } })

  if (at(pr.createdAt) >= since) add("pr.opened", `pr.opened:${ref(pr)}`, at(pr.createdAt), `Pull request ${name} opened by ${vars["pr.author"]}`)
  if (pr.merged && at(pr.mergedAt) >= since)
    add("pr.merged", `pr.merged:${ref(pr)}`, at(pr.mergedAt), `Pull request ${name} merged`, {
      actor: pr.mergedBy?.login ?? "someone",
      ...(pr.mergeCommit?.oid ? { "pr.merge_sha": pr.mergeCommit.oid } : {}),
    })
  if (pr.state === "CLOSED" && !pr.merged && at(pr.closedAt) >= since)
    add("pr.closed", `pr.closed:${ref(pr)}`, at(pr.closedAt), `Pull request ${name} closed without merging`, { actor: "someone" })
  for (const review of pr.reviews?.nodes ?? []) {
    if (at(review.submittedAt) < since) continue
    const reviewer = review.author?.login ?? "someone"
    if (review.state === "APPROVED") add("pr.approved", `pr.review:${review.id}`, at(review.submittedAt), `${reviewer} approved ${name}`, { reviewer })
    if (review.state === "CHANGES_REQUESTED")
      add("pr.changes_requested", `pr.review:${review.id}`, at(review.submittedAt), `${reviewer} asked for changes on ${name}`, { reviewer })
  }
  for (const item of pr.timelineItems?.nodes ?? []) {
    if (at(item.createdAt) < since) continue
    const reviewer = item.requestedReviewer?.login ?? item.requestedReviewer?.name ?? "someone"
    const actor = item.actor?.login ?? "someone"
    add("pr.review_requested", `pr.review_requested:${ref(pr)}:${item.createdAt}:${reviewer}`, at(item.createdAt), `${actor} asked ${reviewer} to review ${name}`, { reviewer, actor })
  }

  const check = ciState(pr)
  if (check) {
    const key = ref(pr)
    const value = `${check.sha}:${check.state}`
    const previous = ci[key]
    ci[key] = value
    const terminal = check.state === "SUCCESS" ? "ci.passed" : check.state === "FAILURE" || check.state === "ERROR" ? "ci.failed" : undefined
    if (record && terminal && previous !== value)
      add(terminal, `${terminal}:${key}:${check.sha}`, Date.now(), `Checks ${terminal === "ci.passed" ? "passed" : "failed"} on ${name}`)
  }
  return events
}

export function waitingEvent(pr: PrNode, now: number, teamKeys: Set<string>): HookEvent {
  const common = base(pr, teamKeys)
  const waiting = waited(now - Date.parse(pr.createdAt))
  return {
    type: "pr.waiting",
    key: `pr.waiting:${ref(pr)}`,
    at: now,
    summary: `Pull request #${pr.number} in ${common.repo} has waited ${waiting} for a review`,
    ...common,
    vars: { ...prVars(pr), waiting },
  }
}
