export type EventType =
  | "pr.opened"
  | "pr.review_requested"
  | "pr.approved"
  | "pr.changes_requested"
  | "pr.merged"
  | "pr.closed"
  | "ci.failed"
  | "ci.passed"
  | "issue.created"
  | "issue.status"
  | "issue.assigned"
  | "issue.commented"
  | "pr.waiting"
  | "issue.idle"
  | "thread.stalled"
  | "card.quiet"

export type Source = "github" | "linear"

export type FilterName = "repos" | "drafts" | "status" | "team" | "hours" | "days"

export type EventInfo = {
  type: EventType
  label: string
  group: string
  source: Source
  timed?: boolean
  filters: FilterName[]
  vars: string[]
  template: string
}

const PR_VARS = ["pr.link", "pr.title", "pr.url", "pr.number", "pr.repo", "pr.author", "pr.branch"]
const ISSUE_VARS = ["issue.link", "issue.id", "issue.title", "issue.url", "issue.status", "issue.assignee", "issue.team"]

export const EVENTS: EventInfo[] = [
  {
    type: "pr.opened",
    label: "Pull request opened",
    group: "GitHub pull requests",
    source: "github",
    filters: ["repos", "drafts"],
    vars: [...PR_VARS, ...ISSUE_VARS],
    template: ":nucbot-walk-in: {pr.author} opened {pr.link} in {pr.repo}.",
  },
  {
    type: "pr.review_requested",
    label: "Review requested",
    group: "GitHub pull requests",
    source: "github",
    filters: ["repos"],
    vars: [...PR_VARS, ...ISSUE_VARS, "reviewer", "actor"],
    template: ":nucbot-meow-attention: {actor} asked {reviewer} to review {pr.link}.",
  },
  {
    type: "pr.approved",
    label: "Pull request approved",
    group: "GitHub pull requests",
    source: "github",
    filters: ["repos"],
    vars: [...PR_VARS, ...ISSUE_VARS, "reviewer"],
    template: ":nucbot-approve-arms: {reviewer} approved {pr.link}.",
  },
  {
    type: "pr.changes_requested",
    label: "Changes requested",
    group: "GitHub pull requests",
    source: "github",
    filters: ["repos"],
    vars: [...PR_VARS, ...ISSUE_VARS, "reviewer"],
    template: ":nucbot-objection: {reviewer} asked for changes on {pr.link}.",
  },
  {
    type: "pr.merged",
    label: "Pull request merged",
    group: "GitHub pull requests",
    source: "github",
    filters: ["repos"],
    vars: [...PR_VARS, ...ISSUE_VARS, "actor"],
    template: ":nucbot-heart-merge: {actor} merged {pr.link}.",
  },
  {
    type: "pr.closed",
    label: "Pull request closed without merging",
    group: "GitHub pull requests",
    source: "github",
    filters: ["repos"],
    vars: [...PR_VARS, ...ISSUE_VARS, "actor"],
    template: ":nucbot-peace-out: {pr.link} was closed without merging.",
  },
  {
    type: "ci.failed",
    label: "Checks failed",
    group: "GitHub checks",
    source: "github",
    filters: ["repos"],
    vars: [...PR_VARS, ...ISSUE_VARS],
    template: ":nucbot-this-is-fine: Checks failed on {pr.link}.",
  },
  {
    type: "ci.passed",
    label: "Checks passed",
    group: "GitHub checks",
    source: "github",
    filters: ["repos"],
    vars: [...PR_VARS, ...ISSUE_VARS],
    template: ":nucbot-lets-gooo: Checks passed on {pr.link}.",
  },
  {
    type: "issue.created",
    label: "Issue created",
    group: "Linear issues",
    source: "linear",
    filters: ["team"],
    vars: [...ISSUE_VARS, "actor"],
    template: ":nucbot-breaking-news: {actor} created {issue.link}.",
  },
  {
    type: "issue.status",
    label: "Issue status changed",
    group: "Linear issues",
    source: "linear",
    filters: ["team", "status"],
    vars: [...ISSUE_VARS, "from", "to", "actor"],
    template: ":nucbot-teleport: {actor} moved {issue.link} from {from} to {to}.",
  },
  {
    type: "issue.assigned",
    label: "Issue assigned",
    group: "Linear issues",
    source: "linear",
    filters: ["team"],
    vars: [...ISSUE_VARS, "actor"],
    template: ":nucbot-pepe-point: {issue.link} is now assigned to {issue.assignee}.",
  },
  {
    type: "issue.commented",
    label: "Comment on an issue",
    group: "Linear issues",
    source: "linear",
    filters: ["team"],
    vars: [...ISSUE_VARS, "actor", "comment"],
    template: ":nucbot-taking-notes: {actor} commented on {issue.link}: {comment}",
  },
  {
    type: "pr.waiting",
    label: "Pull request waits for a review",
    group: "Timed",
    source: "github",
    timed: true,
    filters: ["repos", "hours"],
    vars: [...PR_VARS, ...ISSUE_VARS, "waiting"],
    template: ":nucbot-loading-think: {pr.link} has waited {waiting} for a review.",
  },
  {
    type: "issue.idle",
    label: "Issue has had no activity",
    group: "Timed",
    source: "linear",
    timed: true,
    filters: ["team", "status", "days"],
    vars: [...ISSUE_VARS, "waiting"],
    template: ":nucbot-concerned: {issue.link} has been in {issue.status} for {waiting} with no activity. {issue.assignee}, is it still moving?",
  },
  {
    type: "thread.stalled",
    label: "Thread written to, then no branch or PR activity",
    group: "Timed",
    source: "github",
    timed: true,
    filters: ["team", "hours"],
    vars: [...ISSUE_VARS, "author", "message", "waiting"],
    template: ":nucbot-attention-alert: Nothing has moved on {issue.id}'s branch or pull request in the {waiting} since the last message here. {issue.assignee}, is this still on your list?",
  },
  {
    type: "card.quiet",
    label: "Card in progress has gone quiet",
    group: "Timed",
    source: "linear",
    timed: true,
    filters: ["team", "status", "hours"],
    vars: [...ISSUE_VARS, "waiting", "last", "thread"],
    template: ":nucbot-concerned: {issue.link} has had no updates for {waiting} of working time. {issue.assignee}, how is it going?",
  },
]

export const EVENT_TYPES = EVENTS.map((e) => e.type)

export function eventInfo(type: string): EventInfo | undefined {
  return EVENTS.find((e) => e.type === type)
}

export type HookEvent = {
  type: EventType
  key: string
  at: number
  summary: string
  repo?: string
  issueId?: string
  team?: string
  status?: string
  draft?: boolean
  people?: Record<string, string>
  vars: Record<string, string>
}

export const SAMPLE_VARS: Record<string, string> = {
  "pr.link": "<https://github.com/acme/web/pull/42|#42 Fix the login redirect>",
  "pr.title": "Fix the login redirect",
  "pr.url": "https://github.com/acme/web/pull/42",
  "pr.number": "42",
  "pr.repo": "acme/web",
  "pr.author": "ayse",
  "pr.branch": "gre-123-login-redirect",
  "issue.link": "<https://linear.app/acme/issue/GRE-123|GRE-123 Login sends people to the wrong page>",
  "issue.id": "GRE-123",
  "issue.title": "Login sends people to the wrong page",
  "issue.url": "https://linear.app/acme/issue/GRE-123",
  "issue.status": "In Review",
  "issue.assignee": "@Ayşe",
  "issue.team": "GRE",
  reviewer: "mehmet",
  actor: "ayse",
  from: "In Progress",
  to: "In Review",
  comment: "Pushed the fix, ready for another look.",
  waiting: "2 days",
  author: "@Mehmet",
  message: "Can we also handle the expired session case?",
}

export function render(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([a-z.]+)\}/g, (all, name: string) => (name in vars ? vars[name]! : all)).trim()
}

export function templateVars(template: string): string[] {
  return [...template.matchAll(/\{([a-z.]+)\}/g)].map((m) => m[1]!)
}

export function waited(ms: number): string {
  const hours = Math.round(ms / 3_600_000)
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"}`
  const days = Math.round(hours / 24)
  return `${days} days`
}
