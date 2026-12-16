import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

export type LinearUser = { id: string; name: string; displayName: string; email: string; active: boolean; guest: boolean }
export type SlackPerson = { id: string; name: string; realName: string; email?: string; image?: string }
export type Link = { id: string; name: string; email: string }
export type Access = { everyone: boolean; users: string[] }

type TeamData = {
  links: Record<string, Link>
  access: Record<string, Access>
}

const SLACK_ID = /^[UW][A-Z0-9]{2,20}$/
const TTL_MS = 10 * 60 * 1000

let cache: { at: number; users: LinearUser[] } | undefined

export async function linearUsers(env: NodeJS.ProcessEnv = process.env): Promise<LinearUser[]> {
  const key = env.LINEAR_API_KEY
  if (!key) return []
  if (cache && Date.now() - cache.at < TTL_MS) return cache.users
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { authorization: key.replace(/^Bearer\s+/i, ""), "content-type": "application/json" },
    body: JSON.stringify({ query: "{ users(first: 250) { nodes { id name displayName email active guest } } }" }),
    signal: AbortSignal.timeout(15_000),
  })
  const json = (await res.json().catch(() => undefined)) as { data?: { users?: { nodes?: LinearUser[] } }; errors?: { message: string }[] } | undefined
  if (!res.ok || !json?.data?.users?.nodes) throw new Error(json?.errors?.[0]?.message ?? `Linear answered ${res.status}`)
  const users = json.data.users.nodes.sort((a, b) => a.name.localeCompare(b.name))
  cache = { at: Date.now(), users }
  return users
}

function normal(name: string): string {
  return name
    .toLocaleLowerCase("tr")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ı/g, "i")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

export function suggestLinks(people: SlackPerson[], users: LinearUser[], taken: Record<string, Link>): Record<string, string> {
  const used = new Set(Object.values(taken).map((l) => l.id))
  const out: Record<string, string> = {}
  const active = users.filter((u) => u.active)
  for (const person of people) {
    if (taken[person.id]) continue
    const email = person.email?.toLowerCase()
    const byEmail = email ? active.filter((u) => u.email.toLowerCase() === email) : []
    const names = [person.realName, person.name.replace(/^@/, "")].map(normal).filter(Boolean)
    const byName = active.filter((u) => names.includes(normal(u.name)) || names.includes(normal(u.displayName)))
    const match = byEmail.length === 1 ? byEmail[0] : byName.length === 1 ? byName[0] : undefined
    if (match && !used.has(match.id)) {
      out[person.id] = match.id
      used.add(match.id)
    }
  }
  return out
}

export class Team {
  private data: TeamData = { links: {}, access: {} }

  constructor(private readonly file: string) {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<TeamData>
      this.data = { links: parsed.links ?? {}, access: parsed.access ?? {} }
    }
  }

  links(): Record<string, Link> {
    return structuredClone(this.data.links)
  }

  access(agent: string): Access {
    return structuredClone(this.data.access[agent] ?? { everyone: true, users: [] })
  }

  allAccess(agents: string[]): Record<string, Access> {
    return Object.fromEntries(agents.map((a) => [a, this.access(a)]))
  }

  canUse(user: string, agent: string): boolean {
    const access = this.data.access[agent]
    return !access || access.everyone || access.users.includes(user)
  }

  allowedAgents(user: string, agents: string[]): string[] {
    return agents.filter((a) => this.canUse(user, a))
  }

  setLinks(changes: Record<string, unknown>, users: LinearUser[]) {
    const next = { ...this.data.links }
    for (const [slack, linear] of Object.entries(changes)) {
      if (!SLACK_ID.test(slack)) throw new Error(`Not a Slack user ID: ${slack}`)
      if (linear === null || linear === "") {
        delete next[slack]
        continue
      }
      const user = users.find((u) => u.id === linear)
      if (!user) throw new Error("That Linear user does not exist or is no longer in the workspace")
      next[slack] = { id: user.id, name: user.name, email: user.email }
    }
    const seen = new Set<string>()
    for (const link of Object.values(next)) {
      if (seen.has(link.id)) throw new Error(`${link.name} is already linked to another Slack person`)
      seen.add(link.id)
    }
    this.data.links = next
    this.save()
  }

  setAccess(agent: string, input: unknown) {
    const value = (input ?? {}) as Record<string, unknown>
    if (typeof value.everyone !== "boolean") throw new Error("Say whether everyone may use this agent")
    const users = Array.isArray(value.users) ? value.users : []
    if (users.length > 2000 || users.some((u) => typeof u !== "string" || !SLACK_ID.test(u))) throw new Error("The people list has an invalid Slack user ID")
    this.data.access[agent] = { everyone: value.everyone, users: [...new Set(users as string[])] }
    this.save()
  }

  context(user: string, slackName: string): string {
    const lines = ["# Who you are talking to", ""]
    const me = this.data.links[user]
    lines.push(
      me
        ? `The message comes from ${slackName} in Slack (<@${user}>). Their Linear user is ${me.name} (${me.email}, id ${me.id}). When they say "me", "my" or "mine", they mean this Linear user.`
        : `The message comes from ${slackName} in Slack (<@${user}>). They have no Linear user linked, so when they say "me" or "my", ask which Linear user they mean.`,
    )
    const people = this.mentions()
    if (people) lines.push("", people)
    return lines.join("\n")
  }

  mentions(): string {
    const team = Object.entries(this.data.links)
    if (!team.length) return ""
    const lines = ["Linear users and their Slack mentions, for addressing people in Slack messages:"]
    for (const [slack, link] of team.sort(([, a], [, b]) => a.name.localeCompare(b.name))) lines.push(`- ${link.name} (${link.email}): <@${slack}>`)
    return lines.join("\n")
  }

  private save() {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
  }
}
