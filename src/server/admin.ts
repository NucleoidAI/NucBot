import { createHash, timingSafeEqual } from "node:crypto"
import page from "../admin/index.html"
import { TIMEZONE } from "../slack/schedule.ts"
import { SLACK_AGENTS, type SlackBot } from "../slack/bot.ts"
import { defaultModel, type ModelInfo } from "../engine.ts"
import { BUILTIN_TOOLS } from "./agents.ts"
import type { DefinitionStore, Kind } from "./definitions.ts"
import type { History, RunStatus } from "./history.ts"
import { GRANOLA_TOOLS } from "../granola/mcp.ts"
import { SLACK_TOOLS } from "../slack/tools.ts"
import type { LinearTool } from "./linear.ts"
import { suggestLinks, type LinearUser, type Team } from "./team.ts"
import { EVENTS } from "../hooks/catalog.ts"
import type { Hooks } from "../hooks/service.ts"

const COOKIE = "nucbot_admin"
const DAY_MS = 24 * 60 * 60 * 1000

export type ApplyResult = "now" | "queued"

export type AdminOptions = {
  bot: SlackBot
  history: History
  definitions: DefinitionStore
  apply: () => Promise<ApplyResult>
  pendingApply: () => boolean
  linearTools: () => Promise<LinearTool[]>
  granola: boolean
  slackTools?: boolean
  models: () => Promise<ModelInfo[]>
  team: Team
  linearUsers: () => Promise<LinearUser[]>
  hooks: Hooks
  hookAgents: string[]
  token: string
  host: string
  port: number
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest()
}

function timeZoneOffsetMinutes(timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(new Date())
  const match = parts.find((p) => p.type === "timeZoneName")?.value.match(/GMT([+-])(\d{2}):?(\d{2})?/)
  if (!match) return 0
  return (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0))
}

function schedulePlace(input: Record<string, unknown>): { channel: string; targets: string[] } | { error: string } {
  const targets = Array.isArray(input.targets) ? [...new Set(input.targets.map(String).filter(Boolean))] : []
  const channel = String(input.channel ?? "")
  if (channel) return { channel, targets: [] }
  if (targets.length) return { channel: targets[0]!, targets }
  return { error: "Pick a channel or at least one person" }
}

function definitionKind(value: string | undefined): Kind | undefined {
  return value === "agent" || value === "command" ? value : undefined
}

export function startAdmin({ bot, history, definitions, apply, pendingApply, linearTools, granola, slackTools, models, team, linearUsers, hooks, hookAgents, token, host, port }: AdminOptions) {
  const slackAgents = Object.entries(SLACK_AGENTS).map(([name, id]) => ({ id, name }))
  const expected = digest(token)
  const session = digest(`session:${token}`).toString("hex")

  const authorized = (req: Request): boolean => {
    const cookie = req.headers.get("cookie") ?? ""
    const value = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]+)`))?.[1]
    if (value && value.length === session.length && timingSafeEqual(Buffer.from(value), Buffer.from(session))) return true
    const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1]
    return Boolean(bearer && timingSafeEqual(digest(bearer), expected))
  }

  const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } })
  const fail = (status: number, error: string) => json({ error }, status)

  const guard =
    (handler: (req: Request & { params: Record<string, string> }) => Promise<Response> | Response) =>
    async (req: Request & { params: Record<string, string> }) => {
      if (!authorized(req)) return fail(401, "Not signed in")
      if (req.method !== "GET" && req.method !== "DELETE" && !req.headers.get("content-type")?.includes("application/json"))
        return fail(415, "Send JSON")
      try {
        return await handler(req)
      } catch (err) {
        return fail(500, err instanceof Error ? err.message : String(err))
      }
    }

  const body = async (req: Request): Promise<Record<string, any>> => ((await req.json().catch(() => ({}))) as Record<string, any>) ?? {}

  const decorate = async <T extends { channel: string; threadTs: string }>(items: T[]) =>
    Promise.all(
      items.map(async (item) => ({ ...item, channelName: await bot.channelName(item.channel), threadUrl: bot.threadUrl(item.channel, item.threadTs) })),
    )

  const server = Bun.serve({
    hostname: host,
    port,
    development: process.env.NODE_ENV !== "production",
    routes: {
      "/": page,
      "/api/login": {
        POST: async (req) => {
          if (!req.headers.get("content-type")?.includes("application/json")) return fail(415, "Send JSON")
          const given = String((await body(req)).token ?? "")
          if (!given || !timingSafeEqual(digest(given), expected)) return fail(401, "Wrong token")
          return Response.json(
            { ok: true },
            { headers: { "set-cookie": `${COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${30 * 24 * 3600}` } },
          )
        },
      },
      "/api/logout": {
        POST: () => new Response(null, { status: 204, headers: { "set-cookie": `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` } }),
      },
      "/api/meta": {
        GET: guard(() => json({ timezone: TIMEZONE, agents: SLACK_AGENTS, pendingApply: pendingApply() })),
      },
      "/api/running": {
        GET: guard(async () => json(await decorate(bot.runningRuns()))),
      },
      "/api/running/stop": {
        POST: guard(async (req) => {
          const key = String((await body(req)).key ?? "")
          return (await bot.stopRun(key)) ? json({ ok: true }) : fail(404, "That run is not running")
        }),
      },
      "/api/history": {
        GET: guard(async (req) => {
          const url = new URL(req.url)
          const days = Number(url.searchParams.get("days") ?? 7)
          const runs = history.list({
            agent: url.searchParams.get("agent") || undefined,
            status: (url.searchParams.get("status") || undefined) as RunStatus | undefined,
            since: days > 0 ? Date.now() - days * DAY_MS : undefined,
            before: Number(url.searchParams.get("before")) || undefined,
            limit: Number(url.searchParams.get("limit")) || 50,
          })
          return json(await decorate(runs))
        }),
      },
      "/api/costs": {
        GET: guard((req) => {
          const days = Math.min(Math.max(Number(new URL(req.url).searchParams.get("days") ?? 30), 1), 365)
          return json({ days, timezone: TIMEZONE, rows: history.daily(Date.now() - days * DAY_MS, timeZoneOffsetMinutes(TIMEZONE)) })
        }),
      },
      "/api/schedules": {
        GET: guard(async () => json(await bot.scheduleViews())),
        POST: guard(async (req) => {
          const input = await body(req)
          const place = schedulePlace(input)
          if ("error" in place) return fail(400, place.error)
          const created = await bot.createSchedule({
            ...place,
            ...(typeof input.cron === "string" ? { cron: input.cron } : { when: String(input.when ?? "") }),
            text: String(input.text ?? ""),
            createdBy: "admin",
          })
          return "error" in created ? fail(400, created.error) : json(created, 201)
        }),
      },
      "/api/schedules/options": {
        GET: guard(async () => {
          const [member, known, people, commands] = await Promise.all([bot.memberChannels(), bot.channels(), bot.people(), bot.commandList()])
          const channels = new Map([...known, ...member].filter((c) => /^[CG]/.test(c.id)).map((c) => [c.id, c]))
          return json({ channels: [...channels.values()].sort((a, b) => a.name.localeCompare(b.name)), people, commands, timezone: TIMEZONE })
        }),
      },
      "/api/schedules/preview": {
        POST: guard(async (req) => {
          const input = await body(req)
          return json(await bot.previewSchedule({ channel: String(input.channel ?? ""), cron: String(input.cron ?? ""), text: String(input.text ?? "") }))
        }),
      },
      "/api/schedules/export": {
        GET: guard(() => json(bot.exportSchedules())),
      },
      "/api/schedules/import": {
        POST: guard(async (req) => {
          try {
            return json(bot.importSchedules(await req.json()))
          } catch (err) {
            return fail(400, err instanceof Error ? err.message : String(err))
          }
        }),
      },
      "/api/schedules/:id": {
        PUT: guard(async (req) => {
          const input = await body(req)
          const place = schedulePlace(input)
          if ("error" in place) return fail(400, place.error)
          const updated = await bot.editSchedule(Number(req.params.id), { ...place, cron: String(input.cron ?? ""), text: String(input.text ?? "") })
          if (!updated) return fail(404, "No such schedule")
          return "error" in updated ? fail(400, updated.error) : json(updated)
        }),
        DELETE: guard((req) => (bot.deleteSchedule(Number(req.params.id)) ? json({ ok: true }) : fail(404, "No such schedule"))),
      },
      "/api/schedules/:id/pause": {
        POST: guard(async (req) => {
          const paused = Boolean((await body(req)).paused)
          return bot.setSchedulePaused(Number(req.params.id), paused) ? json({ ok: true }) : fail(404, "No such schedule")
        }),
      },
      "/api/schedules/:id/run": {
        POST: guard(async (req) => ((await bot.runScheduleNow(Number(req.params.id))) ? json({ ok: true }) : fail(404, "No such schedule"))),
      },
      "/api/channels": {
        GET: guard(async () => json(await bot.channels())),
      },
      "/api/people": {
        GET: guard(async () => json(await bot.people())),
      },
      "/api/team": {
        GET: guard(async () => {
          let linearError: string | undefined
          const [people, users] = await Promise.all([
            bot.people(),
            linearUsers().catch((err: unknown) => {
              linearError = err instanceof Error ? err.message : String(err)
              return [] as LinearUser[]
            }),
          ])
          const links = team.links()
          return json({
            people,
            linearUsers: users,
            linearError,
            links,
            suggestions: suggestLinks(people, users, links),
            emails: people.some((p) => p.email),
            agents: slackAgents,
            access: team.allAccess(slackAgents.map((a) => a.id)),
          })
        }),
      },
      "/api/team/links": {
        PUT: guard(async (req) => {
          const input = await body(req)
          if (!input.links || typeof input.links !== "object" || Array.isArray(input.links)) return fail(400, "Send the links to change")
          try {
            team.setLinks(input.links, await linearUsers())
          } catch (err) {
            return fail(400, err instanceof Error ? err.message : String(err))
          }
          return json({ ok: true, links: team.links() })
        }),
      },
      "/api/team/access/:agent": {
        PUT: guard(async (req) => {
          const agent = req.params.agent!
          if (!slackAgents.some((a) => a.id === agent)) return fail(404, "Not found")
          try {
            team.setAccess(agent, await body(req))
          } catch (err) {
            return fail(400, err instanceof Error ? err.message : String(err))
          }
          return json({ ok: true, access: team.access(agent) })
        }),
      },
      "/api/hooks": {
        GET: guard(async () => {
          const place = async <T extends { channel?: string; threadTs?: string; ts?: string }>(item: T) => ({
            ...item,
            channelName: item.channel ? await bot.channelName(item.channel) : undefined,
            threadUrl: item.channel && (item.threadTs ?? item.ts) ? bot.threadUrl(item.channel, (item.threadTs ?? item.ts)!) : undefined,
          })
          return json({
            hooks: hooks.list(),
            events: EVENTS,
            agents: slackAgents.filter((a) => hookAgents.includes(a.id)),
            channels: await bot.memberChannels(),
            status: hooks.status,
            log: await Promise.all(hooks.log().slice(0, 50).map(place)),
            threads: await Promise.all(hooks.threads(20).map(place)),
            threadCount: hooks.threadCount(),
          })
        }),
        POST: guard(async (req) => {
          try {
            return json(await hooks.create(await body(req)), 201)
          } catch (err) {
            return fail(400, err instanceof Error ? err.message : String(err))
          }
        }),
      },
      "/api/hooks/export": {
        GET: guard(() => json(hooks.exportHooks())),
      },
      "/api/hooks/import": {
        POST: guard(async (req) => {
          try {
            return json(await hooks.importHooks(await req.json()))
          } catch (err) {
            return fail(400, err instanceof Error ? err.message : String(err))
          }
        }),
      },
      "/api/hooks/preview": {
        POST: guard(async (req) => json(await hooks.preview(await body(req)))),
      },
      "/api/hooks/:id": {
        PUT: guard(async (req) => {
          try {
            const hook = await hooks.update(Number(req.params.id), await body(req))
            return hook ? json(hook) : fail(404, "No such hook")
          } catch (err) {
            return fail(400, err instanceof Error ? err.message : String(err))
          }
        }),
        DELETE: guard((req) => (hooks.remove(Number(req.params.id)) ? json({ ok: true }) : fail(404, "No such hook"))),
      },
      "/api/agents": {
        GET: guard(async () => {
          const defs = await definitions.read()
          const usage = history.daily(Date.now() - 30 * DAY_MS, timeZoneOffsetMinutes(TIMEZONE))
          const stats: Record<string, { runs: number; cost: number }> = {}
          for (const row of usage) {
            stats[row.agent] ??= { runs: 0, cost: 0 }
            stats[row.agent]!.runs += row.runs
            stats[row.agent]!.cost += row.cost
          }
          const [linear, available] = await Promise.all([linearTools().catch(() => [] as LinearTool[]), models().catch(() => [] as ModelInfo[])])
          return json({ ...defs, usage: stats, builtinTools: BUILTIN_TOOLS, linearTools: linear, granolaTools: GRANOLA_TOOLS, granolaEnabled: granola, slackTools: SLACK_TOOLS, slackEnabled: Boolean(slackTools), models: available, defaultModel: defaultModel(), pendingApply: pendingApply() })
        }),
      },
      "/api/definitions/:kind/:name": {
        GET: guard(async (req) => {
          const kind = definitionKind(req.params.kind)
          if (!kind) return fail(404, "Not found")
          const source = await definitions.compare(kind, req.params.name!).catch(() => undefined)
          return source ? json(source) : fail(404, "Not found")
        }),
        PUT: guard(async (req) => {
          const kind = definitionKind(req.params.kind)
          if (!kind) return fail(404, "Not found")
          try {
            const input = await body(req)
            if (kind === "agent" && typeof input.model === "string" && input.model) {
              const available = await models().catch(() => [] as ModelInfo[])
              if (available.length && !available.some((m) => m.id === input.model))
                throw new Error(`${input.model} is not available with the model keys on this server`)
            }
            if (kind === "agent") await definitions.saveAgent(req.params.name!, input)
            else await definitions.saveCommand(req.params.name!, input)
          } catch (err) {
            return fail(400, err instanceof Error ? err.message : String(err))
          }
          return json({ ok: true, applied: await apply() })
        }),
      },
      "/api/definitions/:kind/:name/revert": {
        POST: guard(async (req) => {
          const kind = definitionKind(req.params.kind)
          if (!kind) return fail(404, "Not found")
          try {
            await definitions.revert(kind, req.params.name!)
          } catch (err) {
            return fail(400, err instanceof Error ? err.message : String(err))
          }
          return json({ ok: true, applied: await apply() })
        }),
      },
      "/api/*": () => fail(404, "Not found"),
    },
  })
  return server
}
