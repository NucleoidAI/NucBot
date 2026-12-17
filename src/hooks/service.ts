import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { mkdirSync } from "node:fs"
import path from "node:path"
import type { GitHubAccount } from "../github/account.ts"
import type { Team } from "../server/team.ts"
import { EVENTS, eventInfo, render, SAMPLE_VARS, type HookEvent } from "./catalog.ts"
import { emojiViews, unknownEmoji, unknownEmojiMessage, type CustomEmoji, type EmojiView } from "./emoji.ts"
import { accountOwners, fixReasons, isoMinute, issueActivity, issueIdOf, prEvents, searchPullRequests, waitingEvent } from "./github.ts"
import { checkHook, matches, type Hook, type HookInput } from "./hook.ts"
import { cardsIn, idleEvent, idleIssues, issueByIdentifier, issueEvents, issueVars, moveToState, recentIssues } from "./linear.ts"
import { isWeekend, latest, quietEvent, workingMs } from "./quiet.ts"
import { TIMEZONE } from "../slack/schedule.ts"
import { noteSaid, observe, prune, pruneSaid, stalledEvent, stalledKey, type Said, type SlackMessage, type ThreadRef } from "./threads.ts"

export type HookBot = {
  postMessage(channel: string, threadTs: string | undefined, text: string): Promise<string | undefined>
  runHookAgent(channel: string, threadTs: string | undefined, agent: string, text: string, title: string): Promise<string | undefined>
  channelHistory(channel: string, oldest: number, pages?: number): Promise<SlackMessage[]>
  customEmoji?(fresh?: boolean): Promise<CustomEmoji | undefined>
}

export type HookPreview = { text: string; emoji: Record<string, EmojiView>; unknown: string[]; emojiNote?: string }

export type LogEntry = {
  at: number
  hookId: number
  hook: string
  summary: string
  result: "posted" | "skipped" | "failed"
  detail?: string
  channel?: string
  threadTs?: string
}

export type ImportResult = { added: number; skipped: number; errors: string[] }

export function importItems(input: unknown, key: string): unknown[] {
  const list = Array.isArray(input) ? input : (input as Record<string, unknown> | null)?.[key]
  if (!Array.isArray(list)) throw new Error(`This file has no ${key}`)
  return list
}

function hookInput({ name, enabled, event, filter, target, action }: HookInput): HookInput {
  return { name, enabled, event, filter, target, action }
}

export type SourceStatus = { enabled: boolean; at?: number; error?: string; note?: string }

type State = {
  nextId: number
  hooks: Hook[]
  threads: Record<string, ThreadRef>
  said: Record<string, Said>
  fired: Record<string, number>
  ci: Record<string, string>
  cursors: { github?: number; linear?: number }
  log: LogEntry[]
  nudged: Record<string, number>
  fixes: Record<string, { count: number; reviews?: string[]; conflict?: string; at: number }>
}

const OVERLAP_MS = 2 * 60_000
const MAX_CATCH_UP_MS = 6 * 60 * 60_000
const FIRED_TTL_MS = 30 * 24 * 60 * 60_000
const SEARCH_TTL_MS = 10 * 60_000
const DAY_MS = 24 * 60 * 60_000
const SEARCH_MIN_DAYS = 30
const SEARCH_MAX_DAYS = 365
const SEARCH_PAGES = 25
const REVIEW_STATE = "In Review"
const QUIET_STATE = "In Progress"
const MAX_FIXES = 5

export type FixRequest = { card: string; url: string; reason: string }

export type HooksOptions = {
  onEvent?: (event: HookEvent) => void | Promise<void>
  fix?: (request: FixRequest) => Promise<unknown>
  file: string
  bot: HookBot
  github: GitHubAccount
  team?: Team
  agents: string[]
  env?: NodeJS.ProcessEnv
  intervalMs?: number
  timedMs?: number
}

const SLACK_ERRORS: Record<string, string> = {
  not_in_channel: "NucBot is not in that channel: invite it with /invite @nucbot",
  channel_not_found: "The channel is gone, or NucBot cannot see it",
  is_archived: "The channel is archived",
  thread_not_found: "The thread is gone",
  missing_scope: "The Slack app needs more permissions: reinstall it from deploy/slack-manifest.yml",
}

function explain(err: unknown): string {
  const code = (err as { data?: { error?: string } })?.data?.error
  if (code && SLACK_ERRORS[code]) return SLACK_ERRORS[code]!
  return err instanceof Error ? err.message : String(err)
}

export class Hooks {
  private state: State
  private timers: ReturnType<typeof setInterval>[] = []
  private busy = { github: false, linear: false, timed: false }
  private teamKeys = new Set<string>()
  private owners?: string[]
  private searched = new Map<string, number>()
  private issueCache = new Map<string, { at: number; vars?: Record<string, string>; team?: string; assignee?: string; closed?: boolean; createdAt?: number }>()
  readonly status: { github: SourceStatus; linear: SourceStatus } = { github: { enabled: false }, linear: { enabled: false } }

  constructor(private readonly options: HooksOptions) {
    this.state = { nextId: 1, hooks: [], threads: {}, said: {}, fired: {}, ci: {}, cursors: {}, log: [], nudged: {}, fixes: {} }
    if (existsSync(options.file)) Object.assign(this.state, JSON.parse(readFileSync(options.file, "utf8")) as Partial<State>)
  }

  private get env() {
    return this.options.env ?? process.env
  }

  start() {
    const every = this.options.intervalMs ?? 60_000
    const tick = () => {
      void this.pollGithub()
      void this.pollLinear()
    }
    tick()
    this.timers.push(setInterval(tick, every))
    this.timers.push(setInterval(() => void this.pollTimed(), this.options.timedMs ?? 10 * 60_000))
    setTimeout(() => void this.pollTimed(), 30_000)
  }

  stop() {
    for (const t of this.timers) clearInterval(t)
    this.timers = []
  }

  list(): Hook[] {
    return this.state.hooks.map((h) => ({ ...h }))
  }

  async create(input: unknown): Promise<Hook> {
    const checked = checkHook(input, this.options.agents)
    await this.checkEmoji(checked.action.text)
    const hook: Hook = { ...checked, id: this.state.nextId++, createdAt: Date.now(), fired: 0 }
    this.state.hooks.push(hook)
    this.save()
    return hook
  }

  async update(id: number, input: unknown): Promise<Hook | undefined> {
    if (!this.state.hooks.some((h) => h.id === id)) return undefined
    const checked = checkHook(input, this.options.agents)
    await this.checkEmoji(checked.action.text)
    const hook = this.state.hooks.find((h) => h.id === id)
    if (!hook) return undefined
    const wasOff = !hook.enabled
    Object.assign(hook, checked)
    if (wasOff && hook.enabled) hook.createdAt = Date.now()
    this.save()
    return { ...hook }
  }

  exportHooks(): { hooks: HookInput[] } {
    return { hooks: this.state.hooks.map(hookInput) }
  }

  async importHooks(input: unknown): Promise<ImportResult> {
    const items = importItems(input, "hooks")
    const result: ImportResult = { added: 0, skipped: 0, errors: [] }
    const shape = (h: HookInput) => JSON.stringify({ ...hookInput(h), enabled: true })
    for (const [index, item] of items.entries()) {
      const label = typeof (item as { name?: unknown })?.name === "string" ? (item as { name: string }).name : `#${index + 1}`
      try {
        const checked = checkHook(item, this.options.agents)
        if (this.state.hooks.some((h) => shape(h) === shape(checked))) {
          result.skipped++
          continue
        }
        await this.checkEmoji(checked.action.text)
        this.state.hooks.push({ ...checked, id: this.state.nextId++, createdAt: Date.now(), fired: 0 })
        result.added++
      } catch (err) {
        result.errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (result.added) this.save()
    return result
  }

  remove(id: number): boolean {
    const before = this.state.hooks.length
    this.state.hooks = this.state.hooks.filter((h) => h.id !== id)
    if (this.state.hooks.length === before) return false
    this.save()
    return true
  }

  log(): LogEntry[] {
    return [...this.state.log]
  }

  threads(limit = 30): ({ issue: string } & ThreadRef)[] {
    return Object.entries(this.state.threads)
      .map(([issue, ref]) => ({ issue, ...ref }))
      .sort((a, b) => b.at - a.at)
      .slice(0, limit)
  }

  async threadIn(channel: string, id: string, search = true): Promise<ThreadRef | undefined> {
    const known = this.state.threads[id]
    if (known?.channel === channel) return known
    if (!search) return undefined
    const found = await this.search(channel, id)
    if (found?.channel !== channel) return undefined
    this.save()
    return found
  }

  claimThread(channel: string, id: string, ts: string) {
    this.state.threads[id] = { channel, ts, source: "nucbot", at: Date.now() }
    prune(this.state.threads)
    this.save()
  }

  threadCount(): number {
    return Object.keys(this.state.threads).length
  }

  async preview(input: unknown): Promise<HookPreview> {
    const u = (input ?? {}) as Record<string, any>
    const info = eventInfo(String(u.event ?? "")) ?? EVENTS[0]!
    const template = typeof u.text === "string" && u.text.trim() ? u.text : info.template
    const text = render(template, SAMPLE_VARS)
    const custom = await this.customEmoji(false)
    const preview: HookPreview = { text, emoji: emojiViews(text, custom), unknown: unknownEmoji(template, custom) }
    if (!custom) preview.emojiNote = "Custom emoji show as :name: here until the Slack app has the emoji:read scope: reinstall it from deploy/slack-manifest.yml."
    return preview
  }

  private async customEmoji(fresh: boolean): Promise<CustomEmoji | undefined> {
    return this.options.bot.customEmoji?.(fresh).catch(() => undefined)
  }

  private async checkEmoji(text: string) {
    if (!unknownEmoji(text, await this.customEmoji(false)).length) return
    const unknown = unknownEmoji(text, await this.customEmoji(true))
    if (unknown.length) throw new Error(unknownEmojiMessage(unknown))
  }

  observe(channel: string, message: SlackMessage) {
    const threads = observe(this.state.threads, channel, message, this.teamKeys)
    if (threads.length) prune(this.state.threads)
    const said = noteSaid(this.state.threads, this.state.said, channel, message)
    if (said.length) pruneSaid(this.state.said, Date.now(), FIRED_TTL_MS)
    if (threads.length || said.length) this.save()
  }

  async pollGithub() {
    if (this.busy.github) return
    this.busy.github = true
    try {
      const token = await this.options.github.token()
      if (!token) {
        this.status.github = { enabled: false, note: "No GitHub login on the server" }
        return
      }
      const owners = await this.githubOwners(token)
      const now = Date.now()
      const cursor = this.state.cursors.github
      if (!cursor) {
        for (const owner of owners) {
          for (const pr of await searchPullRequests(token, `is:pr is:open user:${owner}`)) prEvents(pr, now, this.state.ci, this.teamKeys, false)
        }
        this.state.cursors.github = now
        this.status.github = { enabled: true, at: now, note: owners.join(", ") }
        this.save()
        return
      }
      const since = Math.max(cursor - OVERLAP_MS, now - MAX_CATCH_UP_MS)
      const events: HookEvent[] = []
      for (const owner of owners) {
        for (const pr of await searchPullRequests(token, `is:pr user:${owner} updated:>=${isoMinute(since)}`)) events.push(...prEvents(pr, since, this.state.ci, this.teamKeys, true))
      }
      this.pruneCi()
      this.state.cursors.github = now
      this.status.github = { enabled: true, at: now, note: owners.join(", ") }
      await this.dispatch(events)
      for (const event of events) await Promise.resolve(this.options.onEvent?.(event)).catch(() => {})
      await this.reviewOpened(events)
      await this.autoFix(token, owners, since, now).catch((err: unknown) => console.warn(`Could not look for pull requests to fix: ${err instanceof Error ? err.message : String(err)}`))
      this.save()
    } catch (err) {
      this.status.github = { ...this.status.github, enabled: true, error: err instanceof Error ? err.message : String(err) }
    } finally {
      this.busy.github = false
    }
  }

  async pollLinear() {
    if (this.busy.linear) return
    const key = this.env.LINEAR_API_KEY
    if (!key) {
      this.status.linear = { enabled: false, note: "LINEAR_API_KEY is not set" }
      return
    }
    this.busy.linear = true
    try {
      const now = Date.now()
      const cursor = this.state.cursors.linear
      const since = cursor ? Math.max(cursor - OVERLAP_MS, now - MAX_CATCH_UP_MS) : now
      const { issues, teams } = await recentIssues(key, since)
      this.teamKeys = new Set(teams)
      this.state.cursors.linear = now
      this.status.linear = { enabled: true, at: now, note: teams.join(", ") }
      if (cursor) await this.dispatch(issues.flatMap((i) => issueEvents(i, since)))
      this.save()
    } catch (err) {
      this.status.linear = { ...this.status.linear, enabled: true, error: err instanceof Error ? err.message : String(err) }
    } finally {
      this.busy.linear = false
    }
  }

  async pollTimed() {
    if (this.busy.timed) return
    this.busy.timed = true
    try {
      const now = Date.now()
      for (const hook of this.state.hooks.filter((h) => h.enabled && eventInfo(h.event)?.timed)) {
        const events: HookEvent[] = []
        if (hook.event === "pr.waiting") {
          const token = await this.options.github.token()
          if (!token) continue
          for (const owner of await this.githubOwners(token)) {
            const q = `is:pr is:open draft:false review:none user:${owner} created:<${isoMinute(now - hook.filter.hours * 3_600_000)}`
            for (const pr of await searchPullRequests(token, q, 2)) events.push(waitingEvent(pr, now, this.teamKeys))
          }
        } else if (hook.event === "issue.idle") {
          const key = this.env.LINEAR_API_KEY
          if (!key) continue
          for (const issue of await idleIssues(key, hook.filter.status, hook.filter.days, hook.filter.team)) events.push(idleEvent(issue, now))
        } else if (hook.event === "thread.stalled") {
          const token = await this.options.github.token()
          if (!token) continue
          events.push(...(await this.stalledThreads(hook, token, now)))
        } else if (hook.event === "card.quiet") {
          events.push(...(await this.quietCards(hook, now)))
        }
        await this.dispatch(events, [hook])
      }
      this.save()
    } catch (err) {
      console.warn(`Timed hooks failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      this.busy.timed = false
    }
  }

  async dispatch(events: HookEvent[], only?: Hook[]) {
    for (const event of events) {
      for (const hook of only ?? this.state.hooks) {
        if (!matches(hook, event)) continue
        const firedKey = `${hook.id}|${event.key}`
        if (this.state.fired[firedKey]) continue
        this.state.fired[firedKey] = Date.now()
        this.save()
        await this.deliver(hook, event)
        this.save()
      }
    }
    this.pruneFired()
  }

  private async deliver(hook: Hook, event: HookEvent) {
    const entry: LogEntry = { at: Date.now(), hookId: hook.id, hook: hook.name, summary: event.summary, result: "posted" }
    try {
      await this.enrich(event)
      const where = await this.where(hook, event)
      if ("skip" in where) {
        entry.result = "skipped"
        entry.detail = where.skip
      } else {
        entry.channel = where.channel
        entry.threadTs = where.threadTs
        const opens = !where.threadTs && hook.target.kind !== "channel" ? event.issueId : undefined
        let ts: string | undefined
        if (hook.action.kind === "template") {
          const blank = Object.fromEntries((eventInfo(hook.event)?.vars ?? []).map((v) => [v, ""]))
          const text = render(hook.action.text, { ...blank, ...this.mentions(event) }).replace(/[ \t]{2,}/g, " ")
          ts = await this.options.bot.postMessage(where.channel, where.threadTs, text)
        } else {
          const details = Object.entries(this.mentions(event))
            .filter(([k, v]) => v && !k.endsWith(".link"))
            .map(([k, v]) => `- ${k}: ${v}`)
            .join("\n")
          const link = event.vars["issue.link"]
          const place = where.threadTs
            ? "You are in the card's Slack thread."
            : link
              ? `The card has no Slack thread yet, so this message starts one in the channel. Name the card with its link, ${link}, in your message.`
              : ""
          const title = link && !where.threadTs ? `${hook.name} · ${link}` : hook.name
          ts = await this.options.bot.runHookAgent(
            where.channel,
            where.threadTs,
            hook.action.agent,
            `${hook.action.text}\n\nWhat happened: ${event.summary}\n${details}${place ? `\n\n${place}` : ""}`,
            title,
          )
        }
        if (!where.threadTs) entry.threadTs = ts
        if (opens && ts) this.claimThread(where.channel, opens, ts)
        if (event.type === "card.quiet" && event.issueId) this.state.nudged[event.issueId] = entry.at
        hook.fired++
        hook.lastFiredAt = entry.at
      }
    } catch (err) {
      entry.result = "failed"
      entry.detail = explain(err)
    }
    this.state.log.unshift(entry)
    this.state.log = this.state.log.slice(0, 200)
  }

  private mentions(event: HookEvent): Record<string, string> {
    const vars = { ...event.vars }
    const links = this.options.team?.links() ?? {}
    const slackOf = new Map(Object.entries(links).map(([slack, l]) => [l.id, slack]))
    for (const [name, linearId] of Object.entries(event.people ?? {})) {
      const slack = slackOf.get(linearId)
      if (slack) vars[name] = `<@${slack}>`
    }
    return vars
  }

  private async stalledThreads(hook: Hook, token: string, now: number): Promise<HookEvent[]> {
    const wait = hook.filter.hours * 3_600_000
    const due = Object.entries(this.state.said).filter(
      ([id, said]) =>
        now - said.at >= wait &&
        said.at >= hook.createdAt - wait &&
        (!hook.filter.team || id.startsWith(`${hook.filter.team}-`)) &&
        !this.state.fired[`${hook.id}|${stalledKey(id, said)}`],
    )
    if (!due.length) return []
    const moved = await issueActivity(token, await this.githubOwners(token), Math.min(...due.map(([, s]) => s.at)), this.teamKeys)
    const events: HookEvent[] = []
    for (const [id, said] of due) {
      if ((moved.get(id) ?? 0) >= said.at) continue
      if ((await this.issueInfo(id)).closed) continue
      events.push(stalledEvent(id, said, now))
    }
    return events
  }

  private async autoFix(token: string, owners: string[], since: number, now: number) {
    const fix = this.options.fix
    if (!fix) return
    const login = await this.options.github.login().catch(() => undefined)
    if (!login) return
    for (const [ref, entry] of Object.entries(this.state.fixes)) if (now - entry.at > FIRED_TTL_MS) delete this.state.fixes[ref]
    for (const owner of owners) {
      for (const pr of await searchPullRequests(token, `is:pr is:open author:${login} user:${owner}`, 2)) {
        const ref = `${pr.repository.nameWithOwner}#${pr.number}`
        const entry = this.state.fixes[ref] ?? { count: 0, at: now }
        const { reasons, reviews, conflict } = fixReasons(pr, since, login, this.teamKeys, entry)
        if (!reasons.length) continue
        const handled = { reviews: [...(entry.reviews ?? []), ...reviews].slice(-50), conflict: conflict ?? entry.conflict }
        if (entry.count >= MAX_FIXES) {
          if (entry.count === MAX_FIXES) console.warn(`${ref}: not starting /fix again, it ran ${MAX_FIXES} times`)
          this.state.fixes[ref] = { ...entry, ...handled, count: entry.count + 1, at: now }
          continue
        }
        this.state.fixes[ref] = { ...handled, count: entry.count + 1, at: now }
        const issueId = issueIdOf(pr, this.teamKeys)
        if (!issueId) continue
        const reason = reasons.join(" and ")
        console.log(`${issueId}: starting /fix on ${pr.url}: ${reason}`)
        void Promise.resolve(fix({ card: issueId, url: pr.url, reason })).catch((err: unknown) =>
          console.warn(`Could not start /fix on ${pr.url}: ${err instanceof Error ? err.message : String(err)}`),
        )
      }
    }
  }

  private async reviewOpened(events: HookEvent[]) {
    const key = this.env.LINEAR_API_KEY
    if (!key) return
    for (const event of events) {
      if (event.type !== "pr.opened" || event.draft || !event.issueId) continue
      const moved = await moveToState(key, event.issueId, REVIEW_STATE).catch((err: unknown) => {
        console.warn(`Could not move ${event.issueId} to ${REVIEW_STATE}: ${err instanceof Error ? err.message : String(err)}`)
        return undefined
      })
      if (!moved) continue
      this.issueCache.delete(event.issueId)
      console.log(`${event.issueId} moved to ${moved}: ${event.vars["pr.url"] ?? "a pull request"} opened`)
    }
  }

  private async quietCards(hook: Hook, now: number): Promise<HookEvent[]> {
    const key = this.env.LINEAR_API_KEY
    if (!key || isWeekend(now, TIMEZONE)) return []
    const since = now - 30 * 24 * 60 * 60_000
    const { viewer, issues } = await cardsIn(key, hook.filter.status || QUIET_STATE, hook.filter.team, since)
    const cards = issues.filter((i) => !viewer || i.assignee?.id !== viewer)
    if (!cards.length) return []
    const token = await this.options.github.token()
    const moved = token ? await issueActivity(token, await this.githubOwners(token), since, this.teamKeys).catch(() => new Map<string, number>()) : new Map<string, number>()
    const events: HookEvent[] = []
    for (const issue of cards) {
      const id = issue.identifier
      const said = this.state.said[id]
      const person = (who?: { id: string } | null) => Boolean(who && who.id !== viewer)
      const comment = latest((issue.comments?.nodes ?? []).filter((c) => person(c.user)).map((c) => ({ at: Date.parse(c.createdAt), what: `${c.user!.name} commented on the card` })))
      const change = latest((issue.history?.nodes ?? []).filter((h) => person(h.actor)).map((h) => ({ at: Date.parse(h.createdAt), what: `${h.actor!.name} last changed the card in Linear` })))
      const last = latest([
        change ?? { at: Date.parse(issue.createdAt), what: "the card was created" },
        comment,
        said ? { at: said.at, what: `<@${said.user}> wrote in the thread: "${said.text}"` } : undefined,
        moved.has(id) ? { at: moved.get(id)!, what: "the last commit or pull request update on GitHub" } : undefined,
        this.state.nudged[id] ? { at: this.state.nudged[id]!, what: "NucBot's last nudge in the thread" } : undefined,
      ])
      if (!last || workingMs(last.at, now, TIMEZONE) < hook.filter.hours * 3_600_000) continue
      const ref = this.state.threads[id]
      events.push(quietEvent(issue, last, now, TIMEZONE, ref ? `https://slack.com/archives/${ref.channel}/p${ref.ts.replace(".", "")}` : undefined))
    }
    return events
  }

  private async issueInfo(id: string) {
    let cached = this.issueCache.get(id)
    if (!cached || Date.now() - cached.at > 5 * 60_000) {
      const key = this.env.LINEAR_API_KEY
      const issue = key ? await issueByIdentifier(key, id) : undefined
      const closed = issue?.state?.type === "completed" || issue?.state?.type === "canceled"
      const createdAt = issue ? Date.parse(issue.createdAt) : NaN
      cached = { at: Date.now(), vars: issue ? issueVars(issue) : undefined, team: issue?.team?.key, assignee: issue?.assignee?.id, closed, createdAt: Number.isFinite(createdAt) ? createdAt : undefined }
      this.issueCache.set(id, cached)
    }
    return cached
  }

  private async enrich(event: HookEvent) {
    if (!event.issueId || event.vars["issue.id"]) return
    const cached = await this.issueInfo(event.issueId)
    Object.assign(event.vars, cached.vars ?? { "issue.id": event.issueId, "issue.link": event.issueId })
    if (cached.assignee) event.people = { ...event.people, "issue.assignee": cached.assignee }
  }

  private async where(hook: Hook, event: HookEvent): Promise<{ channel: string; threadTs?: string } | { skip: string }> {
    if (hook.target.kind === "channel") return { channel: hook.target.channel }
    const id = event.issueId
    if (id) {
      const ref = this.state.threads[id] ?? (hook.target.channel ? await this.search(hook.target.channel, id) : undefined)
      if (ref) return { channel: ref.channel, threadTs: ref.ts }
    }
    if (hook.target.channel) return { channel: hook.target.channel }
    return { skip: id ? `No Slack thread for ${id} yet` : "Not linked to a Linear issue" }
  }

  private async search(channel: string, id: string): Promise<ThreadRef | undefined> {
    const key = `${channel}|${id}`
    if (Date.now() - (this.searched.get(key) ?? 0) < SEARCH_TTL_MS) return undefined
    this.searched.set(key, Date.now())
    const now = Date.now()
    const created = (await this.issueInfo(id).catch(() => undefined))?.createdAt
    const oldest = Math.max(now - SEARCH_MAX_DAYS * DAY_MS, Math.min(now - SEARCH_MIN_DAYS * DAY_MS, (created ?? now) - DAY_MS))
    const messages = await this.options.bot.channelHistory(channel, oldest, SEARCH_PAGES).catch(() => [] as SlackMessage[])
    for (const message of messages.reverse()) observe(this.state.threads, channel, message, this.teamKeys)
    return this.state.threads[id]
  }

  private async githubOwners(token: string): Promise<string[]> {
    if (this.options.github.owners.length) return this.options.github.owners
    this.owners ??= await accountOwners(token)
    return this.owners
  }

  private pruneFired() {
    const cutoff = Date.now() - FIRED_TTL_MS
    for (const [k, at] of Object.entries(this.state.fired)) if (at < cutoff) delete this.state.fired[k]
    for (const [k, at] of Object.entries(this.state.nudged)) if (at < cutoff) delete this.state.nudged[k]
  }

  private pruneCi() {
    const keys = Object.keys(this.state.ci)
    if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete this.state.ci[k]
  }

  private save() {
    mkdirSync(path.dirname(this.options.file), { recursive: true })
    const tmp = `${this.options.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 })
    renameSync(tmp, this.options.file)
    chmodSync(this.options.file, 0o600)
  }
}
