import { expect, setSystemTime, test } from "bun:test"
import { mkdtempSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { GitHubAccount } from "../github/account.ts"
import { Team } from "../server/team.ts"
import { render, type HookEvent } from "./catalog.ts"
import { fixReasons, issueIdOf, prEvents, type PrNode } from "./github.ts"
import { checkHook, matches, type Hook } from "./hook.ts"
import { issueEvents, type IssueNode } from "./linear.ts"
import { Hooks, type HookBot } from "./service.ts"
import { issueIds, noteSaid, observe, type Said, type ThreadRef } from "./threads.ts"

const AGENTS = ["nucbot-manager", "nucbot-docs"]
const KEYS = new Set(["GRE"])

const input = (over: Record<string, unknown> = {}) => ({
  name: "PR opened",
  event: "pr.opened",
  filter: {},
  target: { kind: "issue-thread", channel: "C0DEV" },
  action: { kind: "template", text: "{pr.author} opened {pr.link}." },
  ...over,
})

function pr(over: Partial<PrNode> = {}): PrNode {
  return {
    number: 7,
    title: "Fix login",
    url: "https://github.com/acme/web/pull/7",
    state: "OPEN",
    merged: false,
    isDraft: false,
    createdAt: "2026-12-14T10:00:00Z",
    headRefName: "gre-158-fix-login",
    author: { login: "ayse" },
    repository: { nameWithOwner: "acme/web" },
    reviews: { nodes: [] },
    timelineItems: { nodes: [] },
    commits: { nodes: [{ commit: { oid: "abc", statusCheckRollup: { state: "PENDING" } } }] },
    ...over,
  }
}

test("templates fill in known fields and keep unknown ones", () => {
  expect(render("{pr.author} opened {pr.link} {nope}", { "pr.author": "ayse", "pr.link": "<u|#7>" })).toBe("ayse opened <u|#7> {nope}")
})

test("a hook is checked before it is saved", () => {
  expect(checkHook(input(), AGENTS).target).toEqual({ kind: "issue-thread", channel: "C0DEV" })
  expect(() => checkHook(input({ name: "" }), AGENTS)).toThrow("name")
  expect(() => checkHook(input({ event: "pr.exploded" }), AGENTS)).toThrow()
  expect(() => checkHook(input({ action: { kind: "template", text: "{comment}" } }), AGENTS)).toThrow("{comment}")
  expect(() => checkHook(input({ action: { kind: "agent", text: "Sum it up", agent: "nucbot-coder" } }), AGENTS)).toThrow("agent")
  expect(() => checkHook(input({ target: { kind: "channel", channel: "" } }), AGENTS)).toThrow("channel")
  expect(() => checkHook(input({ event: "issue.idle", action: { kind: "template", text: "x" } }), AGENTS)).toThrow("status")
  expect(checkHook(input({ filter: { repos: "https://github.com/acme/web, acme" } }), AGENTS).filter.repos).toEqual(["acme/web", "acme"])
})

test("filters decide which events a hook takes", () => {
  const hook = { ...checkHook(input({ filter: { repos: ["acme"] } }), AGENTS), id: 1, createdAt: 0, fired: 0 } as Hook
  const event: HookEvent = { type: "pr.opened", key: "k", at: Date.now(), summary: "", repo: "acme/web", vars: {} }
  expect(matches(hook, event)).toBe(true)
  expect(matches(hook, { ...event, repo: "other/web" })).toBe(false)
  expect(matches(hook, { ...event, draft: true })).toBe(false)
  expect(matches({ ...hook, enabled: false }, event)).toBe(false)
  const status = { ...checkHook(input({ event: "issue.status", filter: { status: "In Review" }, action: { kind: "template", text: "{to}" } }), AGENTS), id: 2, createdAt: 0, fired: 0 } as Hook
  expect(matches(status, { type: "issue.status", key: "s", at: Date.now(), summary: "", status: "in review", vars: {} })).toBe(true)
  expect(matches(status, { type: "issue.status", key: "s", at: Date.now(), summary: "", status: "Done", vars: {} })).toBe(false)
})

test("a pull request finds its issue from the branch, title or body", () => {
  expect(issueIdOf({ headRefName: "gre-158-fix", title: "", body: "" }, KEYS)).toBe("GRE-158")
  expect(issueIdOf({ headRefName: "feature/x", title: "Fix login (GRE-42)", body: "" }, KEYS)).toBe("GRE-42")
  expect(issueIdOf({ headRefName: "utf-8-fix", title: "Fix", body: "" }, KEYS)).toBeUndefined()
  expect(issueIdOf({ headRefName: "main", title: "", body: "Closes https://linear.app/acme/issue/GRE-9/x" }, KEYS)).toBe("GRE-9")
})

test("pull request events come from what changed since the last look", () => {
  const since = Date.parse("2026-12-14T09:59:00Z")
  const ci: Record<string, string> = {}
  const opened = prEvents(pr(), since, ci, KEYS, true)
  expect(opened.map((e) => e.type)).toEqual(["pr.opened"])
  expect(opened[0]!.issueId).toBe("GRE-158")
  expect(opened[0]!.vars["pr.link"]).toBe("<https://github.com/acme/web/pull/7|#7 Fix login>")

  const later = Date.parse("2026-12-14T11:00:00Z")
  const failed = prEvents(pr({ commits: { nodes: [{ commit: { oid: "abc", statusCheckRollup: { state: "FAILURE" } } }] } }), later, ci, KEYS, true)
  expect(failed.map((e) => e.type)).toEqual(["ci.failed"])
  expect(prEvents(pr({ commits: { nodes: [{ commit: { oid: "abc", statusCheckRollup: { state: "FAILURE" } } }] } }), later, ci, KEYS, true)).toEqual([])

  const reviewed = prEvents(
    pr({ reviews: { nodes: [{ id: "r1", state: "APPROVED", submittedAt: "2026-12-14T11:05:00Z", author: { login: "mehmet" } }] }, merged: true, state: "MERGED", mergedAt: "2026-12-14T11:10:00Z", mergedBy: { login: "ayse" }, mergeCommit: { oid: "f00d" } }),
    later,
    ci,
    KEYS,
    true,
  )
  expect(reviewed.map((e) => e.type).sort()).toEqual(["pr.approved", "pr.merged"])
  expect(reviewed.find((e) => e.type === "pr.merged")!.vars["pr.merge_sha"]).toBe("f00d")

  const baseline: Record<string, string> = {}
  expect(prEvents(pr({ commits: { nodes: [{ commit: { oid: "x", statusCheckRollup: { state: "SUCCESS" } } }] } }), later, baseline, KEYS, false)).toEqual([])
  expect(baseline["acme/web#7"]).toBe("x:SUCCESS")
})

test("Linear history turns into status, assignment and comment events", () => {
  const since = Date.parse("2026-12-14T10:00:00Z")
  const issue: IssueNode = {
    id: "i1",
    identifier: "GRE-158",
    title: "Login",
    url: "https://linear.app/acme/issue/GRE-158/login",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-14T10:05:00Z",
    state: { name: "In Review" },
    assignee: { id: "lin-ayse", name: "Ayşe" },
    team: { key: "GRE" },
    history: {
      nodes: [
        { createdAt: "2026-12-14T10:05:00Z", actor: { id: "lin-ayse", name: "Ayşe" }, fromState: { name: "In Progress" }, toState: { name: "In Review" } },
        { createdAt: "2026-12-14T10:01:00Z", actor: { id: "lin-can", name: "Can" }, toAssignee: { id: "lin-ayse", name: "Ayşe" } },
        { createdAt: "2026-12-13T10:00:00Z", toState: { name: "In Progress" } },
      ],
    },
    comments: { nodes: [{ id: "c1", createdAt: "2026-12-14T10:06:00Z", body: "Looks good\nto me", user: { id: "lin-can", name: "Can" } }] },
  }
  const events = issueEvents(issue, since)
  expect(events.map((e) => e.type)).toEqual(["issue.status", "issue.assigned", "issue.commented"])
  expect(events[0]!.vars.from).toBe("In Progress")
  expect(events[0]!.status).toBe("In Review")
  expect(events[2]!.vars.comment).toBe("Looks good to me")
})

test("Linear's post sets an issue's thread, mentions only fill gaps", () => {
  const threads: Record<string, ThreadRef> = {}
  const linearPost = { ts: "100.1", bot_id: "B1", bot_profile: { name: "Linear" }, attachments: [{ title_link: "https://linear.app/acme/issue/GRE-158/login" }] }
  expect(issueIds(linearPost, KEYS)).toEqual({ ids: ["GRE-158"], linear: true })
  observe(threads, "C0DEV", { ts: "50.1", text: "working on GRE-158 now", user: "U1" }, KEYS)
  expect(threads["GRE-158"]).toMatchObject({ ts: "50.1", source: "mention" })
  observe(threads, "C0DEV", linearPost, KEYS)
  expect(threads["GRE-158"]).toMatchObject({ ts: "100.1", source: "linear" })
  observe(threads, "C0OTHER", { ts: "200.1", text: "see GRE-158", user: "U2" }, KEYS)
  expect(threads["GRE-158"]!.channel).toBe("C0DEV")
  observe(threads, "C0DEV", { ts: "300.1", thread_ts: "100.1", text: "UTF-8 is fine, GRE-160 too", user: "U2" }, KEYS)
  expect(threads["GRE-160"]).toMatchObject({ ts: "100.1", source: "mention" })
  expect(threads["UTF-8"]).toBeUndefined()
})

test("a thread NucBot opened for a card keeps it when Linear posts the card later", () => {
  const threads: Record<string, ThreadRef> = { "GRE-32": { channel: "C0DEV", ts: "90.1", source: "nucbot", at: 1 } }
  const linearPost = { ts: "100.1", bot_id: "B1", bot_profile: { name: "Linear" }, attachments: [{ title_link: "https://linear.app/acme/issue/GRE-32/dialog" }] }
  observe(threads, "C0DEV", linearPost, KEYS)
  expect(threads["GRE-32"]).toMatchObject({ ts: "90.1", source: "nucbot" })
  observe(threads, "C0DEV", { ts: "110.1", text: "GRE-32 looks off", user: "U1" }, KEYS)
  expect(threads["GRE-32"]).toMatchObject({ ts: "90.1", source: "nucbot" })
  observe(threads, "C0OTHER", { ...linearPost, ts: "120.1" }, KEYS)
  expect(threads["GRE-32"]).toMatchObject({ channel: "C0OTHER", ts: "120.1", source: "linear" })
})

test("hooks post in the issue thread, mention linked people and never post twice", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hooks-"))
  const posts: { channel: string; threadTs?: string; text: string }[] = []
  const bot: HookBot = {
    postMessage: async (channel, threadTs, text) => {
      posts.push({ channel, threadTs, text })
      return "999.1"
    },
    runHookAgent: async () => undefined,
    channelHistory: async () => [],
  }
  const team = new Team(path.join(dir, "team.json"))
  team.setLinks({ U0TEAM1: "lin-ayse" }, [{ id: "lin-ayse", name: "Ayşe", displayName: "ayse", email: "a@x", active: true, guest: false }])
  const hooks = new Hooks({ file: path.join(dir, "hooks.json"), bot, github: new GitHubAccount({}), team, agents: AGENTS, env: {} })
  await hooks.create(input({ action: { kind: "template", text: "{pr.author} opened {pr.link} for {issue.assignee}" } }))
  await hooks.create(input({ name: "Status", event: "issue.status", target: { kind: "issue-thread", channel: "" }, action: { kind: "template", text: "{issue.id} is {to}" } }))
  hooks.observe("C0DEV", { ts: "100.1", bot_id: "B1", bot_profile: { name: "Linear" }, text: "<https://linear.app/acme/issue/GRE-158/login|GRE-158>" })

  const event: HookEvent = { type: "pr.opened", key: "pr.opened:acme/web#7", at: Date.now(), summary: "PR #7 opened", repo: "acme/web", issueId: "GRE-158", people: { "issue.assignee": "lin-ayse" }, vars: { "pr.author": "ayse", "pr.link": "<u|#7>", "issue.id": "GRE-158", "issue.assignee": "Ayşe" } }
  await hooks.dispatch([event, event])
  expect(posts).toEqual([{ channel: "C0DEV", threadTs: "100.1", text: "ayse opened <u|#7> for <@U0TEAM1>" }])

  await hooks.dispatch([{ type: "issue.status", key: "s1", at: Date.now(), summary: "GRE-999 moved", issueId: "GRE-999", status: "Done", vars: { "issue.id": "GRE-999", to: "Done" } }])
  expect(posts.length).toBe(1)
  expect(hooks.log()[0]).toMatchObject({ result: "skipped", detail: "No Slack thread for GRE-999 yet" })
  expect(hooks.log()[1]).toMatchObject({ result: "posted", channel: "C0DEV", threadTs: "100.1" })
  expect(hooks.list()[0]!.fired).toBe(1)
  expect(statSync(path.join(dir, "hooks.json")).mode & 0o777).toBe(0o600)

  const reloaded = new Hooks({ file: path.join(dir, "hooks.json"), bot, github: new GitHubAccount({}), team, agents: AGENTS, env: {} })
  await reloaded.dispatch([event])
  expect(posts.length).toBe(1)
})

test("a person writing in an issue's thread is noted, bots and other threads are not", () => {
  const threads: Record<string, ThreadRef> = { "GRE-158": { channel: "C0DEV", ts: "100.1", source: "linear", at: 0 } }
  const said: Record<string, Said> = {}
  expect(noteSaid(threads, said, "C0DEV", { ts: "150.1", thread_ts: "100.1", bot_id: "B1", text: "bot" })).toEqual([])
  expect(noteSaid(threads, said, "C0DEV", { ts: "160.1", thread_ts: "999.1", user: "U1", text: "elsewhere" })).toEqual([])
  expect(noteSaid(threads, said, "C0DEV", { ts: "200.5", thread_ts: "100.1", user: "U1", text: "can we  fix\nthis?" })).toEqual(["GRE-158"])
  expect(said["GRE-158"]).toEqual({ channel: "C0DEV", threadTs: "100.1", ts: "200.5", at: 200_500, user: "U1", text: "can we fix this?" })
  noteSaid(threads, said, "C0DEV", { ts: "180.1", thread_ts: "100.1", user: "U2", text: "older edit" })
  expect(said["GRE-158"]!.user).toBe("U1")
})

test("a thread gets a nudge when its branch and pull request stay quiet", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hooks-stalled-"))
  const posts: { channel: string; threadTs?: string; text: string }[] = []
  const bot: HookBot = {
    postMessage: async (channel, threadTs, text) => {
      posts.push({ channel, threadTs, text })
      return "999.1"
    },
    runHookAgent: async () => undefined,
    channelHistory: async () => [],
  }
  const now = Date.now()
  const iso = (ms: number) => new Date(ms).toISOString()
  let branchCommit = now - 10 * 3_600_000
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { query: string }
    const data = body.query.includes("repositoryOwner")
      ? { repositoryOwner: { repositories: { nodes: [{ nameWithOwner: "acme/web", pushedAt: iso(now), refs: { nodes: [{ name: "gre-158-fix", target: { committedDate: iso(branchCommit) } }] } }] } } }
      : { search: { pageInfo: { hasNextPage: false }, nodes: [] } }
    return new Response(JSON.stringify({ data }))
  }) as typeof fetch
  try {
    const hooks = new Hooks({ file: path.join(dir, "hooks.json"), bot, github: new GitHubAccount({ GH_TOKEN: "t", NUCBOT_GITHUB_OWNERS: "acme" }), agents: AGENTS, env: {} })
    setSystemTime(new Date(now - 24 * 3_600_000))
    await hooks.create(input({ name: "Stalled", event: "thread.stalled", filter: { hours: 4 }, action: { kind: "template", text: "{author} asked {waiting} ago, {issue.id} has not moved." } }))
    setSystemTime()
    hooks.observe("C0DEV", { ts: "100.1", bot_id: "B1", bot_profile: { name: "Linear" }, text: "<https://linear.app/acme/issue/GRE-158/login|GRE-158>" })
    hooks.observe("C0DEV", { ts: String((now - 40 * 3_600_000) / 1000), thread_ts: "100.1", user: "U0OLD", text: "ancient" })
    await hooks.pollTimed()
    expect(posts).toEqual([])
    hooks.observe("C0DEV", { ts: String((now - 5 * 3_600_000) / 1000), thread_ts: "100.1", user: "U0PM", text: "any news?" })

    await hooks.pollTimed()
    expect(posts).toEqual([{ channel: "C0DEV", threadTs: "100.1", text: "<@U0PM> asked 5 hours ago, GRE-158 has not moved." }])
    await hooks.pollTimed()
    expect(posts.length).toBe(1)

    hooks.observe("C0DEV", { ts: String((now - 4.5 * 3_600_000) / 1000), thread_ts: "100.1", user: "U0PM", text: "hello?" })
    branchCommit = now - 3_600_000
    await hooks.pollTimed()
    expect(posts.length).toBe(1)
  } finally {
    setSystemTime()
    globalThis.fetch = realFetch
  }
})

test("hooks export without their history and import once, from an export or a raw hooks.json", async () => {
  const bot: HookBot = { postMessage: async () => undefined, runHookAgent: async () => undefined, channelHistory: async () => [] }
  const make = () => new Hooks({ file: path.join(mkdtempSync(path.join(os.tmpdir(), "hooks-")), "hooks.json"), bot, github: new GitHubAccount({}), agents: AGENTS, env: {} })
  const source = make()
  await source.create(input())
  await source.create(input({ name: "Off", enabled: false }))
  const exported = source.exportHooks()
  expect(exported.hooks[0]).toEqual({ name: "PR opened", enabled: true, event: "pr.opened", filter: { repos: [], drafts: false, status: "", team: "", hours: 24, days: 3 }, target: { kind: "issue-thread", channel: "C0DEV" }, action: { kind: "template", text: "{pr.author} opened {pr.link}.", agent: "" } })

  const target = make()
  expect(await target.importHooks(JSON.parse(JSON.stringify(exported)))).toEqual({ added: 2, skipped: 0, errors: [] })
  expect(target.list().map((h) => [h.name, h.enabled, h.fired])).toEqual([["PR opened", true, 0], ["Off", false, 0]])
  expect(await target.importHooks({ nextId: 9, hooks: [...source.list(), input({ name: "Bad", event: "nope" })], log: [] })).toEqual({ added: 0, skipped: 2, errors: ["Bad: Pick what the hook waits for"] })
  await expect(target.importHooks({ schedules: [] })).rejects.toThrow("no hooks")
})

test("an agent hook for a card with no thread names the card and keeps the thread it opens", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hooks-open-"))
  const runs: { channel: string; threadTs?: string; text: string; title: string }[] = []
  const bot: HookBot = {
    postMessage: async () => undefined,
    runHookAgent: async (channel, threadTs, _agent, text, title) => {
      runs.push({ channel, threadTs, text, title })
      return threadTs ?? "500.1"
    },
    channelHistory: async () => [],
  }
  const hooks = new Hooks({ file: path.join(dir, "hooks.json"), bot, github: new GitHubAccount({}), team: new Team(path.join(dir, "team.json")), agents: AGENTS, env: {} })
  await hooks.create(input({ name: "Quiet", event: "issue.status", action: { kind: "agent", agent: "nucbot-manager", text: "Nudge the assignee." } }))
  const event = (key: string): HookEvent => ({
    type: "issue.status",
    key,
    at: Date.now(),
    summary: "GRE-113 moved",
    issueId: "GRE-113",
    status: "In Progress",
    vars: { "issue.id": "GRE-113", "issue.link": "<https://linear.app/acme/issue/GRE-113|GRE-113 Review docs>", to: "In Progress" },
  })
  await hooks.dispatch([event("a")])
  expect(runs[0]).toMatchObject({ channel: "C0DEV", threadTs: undefined, title: "Quiet · <https://linear.app/acme/issue/GRE-113|GRE-113 Review docs>" })
  expect(runs[0]!.text).toContain("no Slack thread yet")
  expect(hooks.threads()[0]).toMatchObject({ issue: "GRE-113", channel: "C0DEV", ts: "500.1", source: "nucbot" })
  await hooks.dispatch([event("b")])
  expect(runs[1]).toMatchObject({ channel: "C0DEV", threadTs: "500.1" })
  expect(runs[1]!.text).toContain("You are in the card's Slack thread.")
})

test("a card's thread older than a month is found by searching back to when the card was made", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hooks-old-"))
  const realFetch = globalThis.fetch
  const created = Date.now() - 50 * 24 * 60 * 60_000
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ data: { issue: { id: "i1", identifier: "GRE-113", title: "Review docs", url: "https://linear.app/acme/issue/GRE-113", createdAt: new Date(created).toISOString(), updatedAt: new Date().toISOString() } } }), {
      status: 200,
    })) as unknown as typeof fetch
  const asked: { oldest: number; pages?: number }[] = []
  const runs: { threadTs?: string }[] = []
  const bot: HookBot = {
    postMessage: async () => undefined,
    runHookAgent: async (_channel, threadTs) => {
      runs.push({ threadTs })
      return threadTs
    },
    channelHistory: async (_channel, oldest, pages) => {
      asked.push({ oldest, pages })
      const root = { ts: String(created / 1000 + 60), bot_id: "B1", bot_profile: { name: "Linear" }, text: "<https://linear.app/acme/issue/GRE-113/review|GRE-113>" }
      return Number(root.ts) * 1000 >= oldest ? [root] : []
    },
  }
  try {
    const hooks = new Hooks({ file: path.join(dir, "hooks.json"), bot, github: new GitHubAccount({}), team: new Team(path.join(dir, "team.json")), agents: AGENTS, env: { LINEAR_API_KEY: "k" } })
    await hooks.create(input({ name: "Quiet", event: "issue.status", action: { kind: "agent", agent: "nucbot-manager", text: "Nudge." } }))
    await hooks.dispatch([{ type: "issue.status", key: "q", at: Date.now(), summary: "GRE-113 is quiet", issueId: "GRE-113", status: "In Progress", vars: { "issue.id": "GRE-113" } }])
    expect(asked[0]!.oldest).toBeLessThanOrEqual(created - 24 * 60 * 60_000)
    expect(asked[0]!.pages).toBeGreaterThan(5)
    expect(runs).toEqual([{ threadTs: String(created / 1000 + 60) }])
  } finally {
    globalThis.fetch = realFetch
  }
})

test("fixReasons starts /fix on NucBot's own pull requests once per review or conflict", () => {
  const since = Date.parse("2026-12-14T11:00:00Z")
  const review = (id: string, state: string, login: string, at = "2026-12-14T11:05:00Z") => ({ id, state, submittedAt: at, author: { login } })
  const mine = (over: Partial<PrNode> = {}) => pr({ author: { login: "NucBot-ai" }, baseRefName: "main", ...over })

  expect(fixReasons(pr({ reviews: { nodes: [review("r1", "CHANGES_REQUESTED", "mehmet")] } }), since, "nucbot-ai", KEYS).reasons).toEqual([])
  expect(fixReasons(mine({ headRefName: "fix-login", title: "Fix login" }), since, "nucbot-ai", KEYS).reasons).toEqual([])

  const reviewed = mine({
    reviews: {
      nodes: [
        review("r0", "CHANGES_REQUESTED", "mehmet", "2026-12-14T10:00:00Z"),
        review("r1", "CHANGES_REQUESTED", "mehmet"),
        review("r2", "COMMENTED", "copilot-pull-request-reviewer"),
        review("r3", "COMMENTED", "ayse"),
        review("r4", "APPROVED", "ali"),
      ],
    },
  })
  const first = fixReasons(reviewed, since, "nucbot-ai", KEYS)
  expect(first.reasons).toEqual(["mehmet asked for changes", "Copilot reviewed it"])
  expect(first.reviews).toEqual(["r1", "r2"])
  expect(fixReasons(reviewed, since, "nucbot-ai", KEYS, { reviews: first.reviews }).reasons).toEqual([])

  const conflicting = mine({ mergeable: "CONFLICTING" })
  const conflict = fixReasons(conflicting, since, "nucbot-ai", KEYS)
  expect(conflict).toEqual({ reasons: ["it conflicts with `main`"], reviews: [], conflict: "abc" })
  expect(fixReasons(conflicting, since, "nucbot-ai", KEYS, { conflict: "abc" }).reasons).toEqual([])
  expect(fixReasons(mine({ mergeable: "CONFLICTING", isDraft: true }), since, "nucbot-ai", KEYS).reasons).toEqual([])
  expect(fixReasons(mine({ mergeable: "CONFLICTING", state: "MERGED" }), since, "nucbot-ai", KEYS).reasons).toEqual([])
})
