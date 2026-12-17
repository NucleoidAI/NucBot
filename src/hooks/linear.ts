import { waited, type HookEvent } from "./catalog.ts"

export type IssueNode = {
  id: string
  identifier: string
  title: string
  url: string
  createdAt: string
  updatedAt: string
  state?: { name: string; type?: string } | null
  assignee?: { id: string; name: string } | null
  creator?: { id: string; name: string } | null
  team?: { key: string } | null
  history?: {
    nodes: {
      createdAt: string
      actor?: { id: string; name: string } | null
      fromState?: { name: string } | null
      toState?: { name: string } | null
      toAssignee?: { id: string; name: string } | null
    }[]
  }
  comments?: { nodes: { id: string; createdAt: string; body: string; user?: { id: string; name: string } | null }[] }
}

const ISSUE = `id identifier title url createdAt updatedAt state { name type } assignee { id name } creator { id name } team { key }`

export async function linearQuery<T>(key: string, query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { authorization: key, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000),
  })
  const body = (await res.json().catch(() => ({}))) as { data?: T; errors?: { message: string; extensions?: { userPresentableMessage?: string } }[] }
  if (!res.ok) {
    const error = body.errors?.[0]
    throw new Error(error ? `Linear: ${error.extensions?.userPresentableMessage ?? error.message}` : `Linear answered ${res.status}`)
  }
  if (body.errors?.length) throw new Error(`Linear: ${body.errors[0]!.message}`)
  return body.data as T
}

export async function recentIssues(key: string, since: number, maxPages = 4): Promise<{ issues: IssueNode[]; teams: string[] }> {
  const issues: IssueNode[] = []
  let teams: string[] = []
  let after: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const data = await linearQuery<any>(
      key,
      `query($since: DateTimeOrDuration!, $after: String) {
        teams { nodes { key } }
        issues(filter: { updatedAt: { gte: $since } }, first: 50, after: $after, orderBy: updatedAt) {
          pageInfo { hasNextPage endCursor }
          nodes {
            ${ISSUE}
            history(first: 20) { nodes { createdAt actor { id name } fromState { name } toState { name } toAssignee { id name } } }
            comments(first: 20, filter: { createdAt: { gte: $since } }) { nodes { id createdAt body user { id name } } }
          }
        }
      }`,
      { since: new Date(since).toISOString(), after },
    )
    teams = (data.teams?.nodes ?? []).map((t: { key: string }) => t.key)
    issues.push(...(data.issues?.nodes ?? []))
    if (!data.issues?.pageInfo?.hasNextPage) break
    after = data.issues.pageInfo.endCursor
  }
  return { issues, teams }
}

export async function issueByIdentifier(key: string, identifier: string): Promise<IssueNode | undefined> {
  const data = await linearQuery<{ issue?: IssueNode }>(key, `query($id: String!) { issue(id: $id) { ${ISSUE} } }`, { id: identifier }).catch(() => undefined)
  return data?.issue ?? undefined
}

export async function idleIssues(key: string, status: string, days: number, team: string): Promise<IssueNode[]> {
  const data = await linearQuery<{ issues: { nodes: IssueNode[] } }>(
    key,
    `query($status: String!, $before: DateTimeOrDuration!, $team: TeamFilter) {
      issues(filter: { state: { name: { eqIgnoreCase: $status } }, updatedAt: { lt: $before }, team: $team }, first: 50) { nodes { ${ISSUE} } }
    }`,
    { status, before: `-P${days}D`, team: team ? { key: { eq: team } } : undefined },
  )
  return data.issues.nodes
}

export async function cardsIn(key: string, status: string, team: string, since: number): Promise<{ viewer?: string; issues: IssueNode[] }> {
  const data = await linearQuery<{ viewer?: { id: string }; issues: { nodes: IssueNode[] } }>(
    key,
    `query($status: String!, $team: TeamFilter, $since: DateTimeOrDuration!) {
      viewer { id }
      issues(filter: { state: { name: { eqIgnoreCase: $status } }, team: $team }, first: 100) {
        nodes {
          ${ISSUE}
          history(first: 10) { nodes { createdAt actor { id name } } }
          comments(first: 20, filter: { createdAt: { gte: $since } }) { nodes { id createdAt body user { id name } } }
        }
      }
    }`,
    { status, team: team ? { key: { eq: team } } : undefined, since: new Date(since).toISOString() },
  )
  return { viewer: data.viewer?.id, issues: data.issues.nodes }
}

export async function moveToState(key: string, identifier: string, name: string): Promise<string | undefined> {
  type State = { id: string; name: string; type: string; position: number }
  const data = await linearQuery<{ issue?: { id: string; state?: State | null; team?: { states: { nodes: State[] } } | null } | null }>(
    key,
    `query($id: String!) { issue(id: $id) { id state { id name type position } team { states { nodes { id name type position } } } } }`,
    { id: identifier },
  )
  const issue = data.issue
  const current = issue?.state
  const target = issue?.team?.states.nodes.find((s) => s.name.toLowerCase() === name.toLowerCase())
  if (!issue || !current || !target || current.id === target.id) return undefined
  if (!["triage", "backlog", "unstarted", "started"].includes(current.type)) return undefined
  if (current.type === target.type && current.position > target.position) return undefined
  await linearQuery(key, `mutation($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }`, { id: issue.id, state: target.id })
  return target.name
}

export async function linearViewer(key: string): Promise<{ id: string; name: string }> {
  const data = await linearQuery<{ viewer: { id: string; name: string } }>(key, `query { viewer { id name } }`, {})
  return data.viewer
}

export async function assignIssue(key: string, identifier: string, assigneeId: string): Promise<void> {
  const data = await linearQuery<{ issueUpdate: { success: boolean } }>(
    key,
    `mutation($id: String!, $assignee: String!) { issueUpdate(id: $id, input: { assigneeId: $assignee }) { success } }`,
    { id: identifier, assignee: assigneeId },
  )
  if (!data.issueUpdate.success) throw new Error(`Linear did not assign ${identifier}`)
}

export async function startIssue(key: string, identifier: string): Promise<string | undefined> {
  type State = { id: string; name: string; type: string; position: number }
  const data = await linearQuery<{ issue?: { id: string; state?: State | null; team?: { states: { nodes: State[] } } | null } | null }>(
    key,
    `query($id: String!) { issue(id: $id) { id state { id name type position } team { states { nodes { id name type position } } } } }`,
    { id: identifier },
  )
  const issue = data.issue
  if (!issue) throw new Error(`Linear has no card ${identifier}`)
  if (issue.state?.type === "started") return undefined
  if (issue.state && ["completed", "canceled"].includes(issue.state.type)) throw new Error(`${identifier} is already ${issue.state.name}`)
  const started = (issue.team?.states.nodes ?? []).filter((s) => s.type === "started").sort((a, b) => a.position - b.position)
  const target = started.find((s) => s.name.toLowerCase() === "in progress") ?? started[0]
  if (!target) throw new Error(`${identifier}'s team has no started status`)
  await linearQuery(key, `mutation($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }`, { id: issue.id, state: target.id })
  return target.name
}

export async function createCard(
  key: string,
  input: { team?: string; title: string; description: string; label: string; assignee: string },
): Promise<{ identifier: string; title: string; url: string }> {
  type Label = { id: string; name: string }
  const data = await linearQuery<{
    teams: { nodes: { id: string; key: string }[] }
    issueLabels: { nodes: (Label & { team?: { id: string } | null })[] }
  }>(
    key,
    `query($label: String!) {
      teams { nodes { id key } }
      issueLabels(filter: { name: { eqIgnoreCase: $label } }, first: 20) { nodes { id name team { id } } }
    }`,
    { label: input.label },
  )
  const teams = data.teams.nodes
  const team = input.team ? teams.find((t) => t.key.toLowerCase() === input.team!.toLowerCase()) : teams.length === 1 ? teams[0] : undefined
  if (!team) throw new Error(input.team ? `Linear has no team ${input.team}` : "Linear has several teams: set NUCBOT_FEEDBACK_TEAM")
  let label: Label | undefined =
    data.issueLabels.nodes.find((l) => l.team?.id === team.id) ?? data.issueLabels.nodes.find((l) => !l.team)
  if (!label) {
    const made = await linearQuery<{ issueLabelCreate: { success: boolean; issueLabel: Label } }>(
      key,
      `mutation($name: String!, $team: String!) { issueLabelCreate(input: { name: $name, teamId: $team }) { success issueLabel { id name } } }`,
      { name: input.label, team: team.id },
    )
    label = made.issueLabelCreate.issueLabel
  }
  const created = await linearQuery<{ issueCreate: { success: boolean; issue: { identifier: string; title: string; url: string } } }>(
    key,
    `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier title url } } }`,
    { input: { teamId: team.id, title: input.title, description: input.description, assigneeId: input.assignee, labelIds: [label.id] } },
  )
  if (!created.issueCreate.success) throw new Error("Linear did not create the card")
  return created.issueCreate.issue
}

function slack(text: string): string {
  return text.replace(/[<>|]/g, " ").replace(/&/g, "&amp;")
}

export function issueVars(issue: Pick<IssueNode, "identifier" | "title" | "url" | "state" | "assignee" | "team">): Record<string, string> {
  return {
    "issue.link": `<${issue.url}|${issue.identifier} ${slack(issue.title)}>`,
    "issue.id": issue.identifier,
    "issue.title": issue.title,
    "issue.url": issue.url,
    "issue.status": issue.state?.name ?? "",
    "issue.assignee": issue.assignee?.name ?? "nobody",
    "issue.team": issue.team?.key ?? "",
  }
}

function issuePeople(issue: IssueNode): Record<string, string> {
  return issue.assignee ? { "issue.assignee": issue.assignee.id } : {}
}

export function issueEvents(issue: IssueNode, since: number): HookEvent[] {
  const events: HookEvent[] = []
  const at = (value: string) => Date.parse(value)
  const vars = issueVars(issue)
  const common = { issueId: issue.identifier, team: issue.team?.key, status: issue.state?.name }
  if (at(issue.createdAt) >= since)
    events.push({
      type: "issue.created",
      key: `issue.created:${issue.id}`,
      at: at(issue.createdAt),
      summary: `${issue.identifier} created`,
      ...common,
      people: { ...issuePeople(issue), ...(issue.creator ? { actor: issue.creator.id } : {}) },
      vars: { ...vars, actor: issue.creator?.name ?? "someone" },
    })
  for (const entry of issue.history?.nodes ?? []) {
    if (at(entry.createdAt) < since) continue
    const actor = entry.actor?.name ?? "Linear"
    const people = { ...issuePeople(issue), ...(entry.actor ? { actor: entry.actor.id } : {}) }
    if (entry.toState)
      events.push({
        type: "issue.status",
        key: `issue.status:${issue.id}:${entry.createdAt}`,
        at: at(entry.createdAt),
        summary: `${issue.identifier} moved to ${entry.toState.name}`,
        ...common,
        status: entry.toState.name,
        people,
        vars: { ...vars, "issue.status": entry.toState.name, from: entry.fromState?.name ?? "nothing", to: entry.toState.name, actor },
      })
    if (entry.toAssignee)
      events.push({
        type: "issue.assigned",
        key: `issue.assigned:${issue.id}:${entry.createdAt}`,
        at: at(entry.createdAt),
        summary: `${issue.identifier} assigned to ${entry.toAssignee.name}`,
        ...common,
        people: { ...people, "issue.assignee": entry.toAssignee.id },
        vars: { ...vars, "issue.assignee": entry.toAssignee.name, actor },
      })
  }
  for (const comment of issue.comments?.nodes ?? []) {
    if (at(comment.createdAt) < since) continue
    const text = comment.body.replace(/\s+/g, " ").trim()
    events.push({
      type: "issue.commented",
      key: `issue.commented:${comment.id}`,
      at: at(comment.createdAt),
      summary: `${comment.user?.name ?? "Someone"} commented on ${issue.identifier}`,
      ...common,
      people: { ...issuePeople(issue), ...(comment.user ? { actor: comment.user.id } : {}) },
      vars: { ...vars, actor: comment.user?.name ?? "someone", comment: text.length > 300 ? `${text.slice(0, 297)}…` : text },
    })
  }
  return events
}

export function idleEvent(issue: IssueNode, now: number): HookEvent {
  const waiting = waited(now - Date.parse(issue.updatedAt))
  return {
    type: "issue.idle",
    key: `issue.idle:${issue.id}:${issue.updatedAt}`,
    at: now,
    summary: `${issue.identifier} has had no activity for ${waiting}`,
    issueId: issue.identifier,
    team: issue.team?.key,
    status: issue.state?.name,
    people: issuePeople(issue),
    vars: { ...issueVars(issue), waiting },
  }
}
