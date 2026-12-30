import { readdir } from "node:fs/promises"
import path from "node:path"

export type Action = "allow" | "ask" | "deny"
export type Rules = [string, Action][]

export const ACTIONS: Action[] = ["allow", "ask", "deny"]

export const BUILTIN_TOOLS = [
  "read",
  "grep",
  "glob",
  "list",
  "lsp",
  "edit",
  "webfetch",
  "websearch",
  "task",
  "todowrite",
  "question",
  "external_directory",
  "doom_loop",
]

export type AgentInfo = {
  id: string
  slackName?: string
  description: string
  mode: string
  model?: string
  temperature?: number
  prompt: string
  tools: Rules
  bash: Rules
  linear: { rest: Action; rules: Rules }
  granola: { rest: Action; rules: Rules }
  slack: { rest: Action; rules: Rules }
  skills: Rules
  commands: { name: string; description: string }[]
}

export type CommandInfo = { name: string; description: string; agent?: string; template: string }

export type SkillInfo = { name: string; description: string; body: string }

export type Definitions = { agents: AgentInfo[]; commands: CommandInfo[]; skills: SkillInfo[] }

export type AgentUpdate = {
  description: string
  model: string | null
  temperature: number | null
  prompt: string
  tools: Rules
  bash: Rules
  linear: { rest: Action; rules: Rules }
  granola: { rest: Action; rules: Rules }
  slack: { rest: Action; rules: Rules }
  skills: Rules
}

export type CommandUpdate = { description: string; agent: string; template: string }

export function splitFrontmatter(text: string): { data: Record<string, any>; body: string } {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) return { data: {}, body: text.trim() }
  return { data: (Bun.YAML.parse(match[1]!) as Record<string, any>) ?? {}, body: match[2]!.trim() }
}

function rules(value: unknown): Rules {
  if (typeof value === "string") return [["*", value as Action]]
  if (!value || typeof value !== "object") return []
  return Object.entries(value as Record<string, Action>)
}

async function markdownFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir).catch(() => [] as string[])
  return entries.filter((f) => f.endsWith(".md")).sort()
}

const SERVERS = { linear: { label: "Linear", rest: "ask" }, granola: { label: "Granola", rest: "deny" }, slack: { label: "Slack", rest: "deny" } } as const
type Server = keyof typeof SERVERS
const isServerKey = (k: string) => Object.keys(SERVERS).some((s) => k.startsWith(`${s}_`))

function serverRules(permission: Record<string, unknown>, server: Server): { rest: Action; rules: Rules } {
  const prefix = `${server}_`
  const entries = Object.entries(permission).filter(([k, v]) => k.startsWith(prefix) && typeof v === "string") as Rules
  return {
    rest: (entries.find(([k]) => k === `${prefix}*`)?.[1] ?? SERVERS[server].rest) as Action,
    rules: entries.filter(([k]) => k !== `${prefix}*`).map(([k, v]) => [k.slice(prefix.length), v]),
  }
}

export function parseAgent(id: string, text: string, slackAgents: Record<string, string>, commands: CommandInfo[]): AgentInfo {
  const { data, body } = splitFrontmatter(text)
  const permission = (data.permission ?? {}) as Record<string, unknown>
  return {
    id,
    slackName: Object.entries(slackAgents).find(([, v]) => v === id)?.[0],
    description: String(data.description ?? ""),
    mode: String(data.mode ?? "all"),
    model: typeof data.model === "string" && data.model ? data.model : undefined,
    temperature: typeof data.temperature === "number" ? data.temperature : undefined,
    prompt: body,
    tools: Object.entries(permission).filter(
      ([k, v]) => !isServerKey(k) && k !== "bash" && k !== "skill" && typeof v === "string",
    ) as Rules,
    bash: rules(permission.bash),
    linear: serverRules(permission, "linear"),
    granola: serverRules(permission, "granola"),
    slack: serverRules(permission, "slack"),
    skills: rules(permission.skill),
    commands: commands.filter((c) => c.agent === id).map((c) => ({ name: c.name, description: c.description })),
  }
}

export async function readDefinitions(configDir: string, slackAgents: Record<string, string>): Promise<Definitions> {
  const commands: CommandInfo[] = []
  for (const file of await markdownFiles(path.join(configDir, "command"))) {
    const { data, body } = splitFrontmatter(await Bun.file(path.join(configDir, "command", file)).text())
    commands.push({ name: file.slice(0, -3), description: String(data.description ?? ""), agent: data.agent, template: body })
  }

  const skills: SkillInfo[] = []
  for (const dir of (await readdir(path.join(configDir, "skill")).catch(() => [] as string[])).sort()) {
    const file = Bun.file(path.join(configDir, "skill", dir, "SKILL.md"))
    if (!(await file.exists())) continue
    const { data, body } = splitFrontmatter(await file.text())
    skills.push({ name: String(data.name ?? dir), description: String(data.description ?? ""), body })
  }

  const agents: AgentInfo[] = []
  for (const file of await markdownFiles(path.join(configDir, "agent"))) {
    const text = await Bun.file(path.join(configDir, "agent", file)).text()
    agents.push(parseAgent(file.slice(0, -3), text, slackAgents, commands))
  }

  return { agents, commands, skills }
}

function isAction(value: unknown): value is Action {
  return typeof value === "string" && (ACTIONS as string[]).includes(value)
}

function checkRules(value: unknown, label: string, pattern: RegExp): Rules {
  if (!Array.isArray(value)) throw new Error(`${label}: send a list of [pattern, action] pairs`)
  if (value.length > 300) throw new Error(`${label}: at most 300 rules`)
  return value.map((pair, i) => {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error(`${label}, rule ${i + 1}: send [pattern, action]`)
    const [key, action] = pair
    if (typeof key !== "string" || !key.trim() || key.length > 300 || !pattern.test(key))
      throw new Error(`${label}, rule ${i + 1}: "${String(key).slice(0, 40)}" is not a valid pattern`)
    if (!isAction(action)) throw new Error(`${label}, rule ${i + 1}: the action must be allow, ask or deny`)
    const first = value.findIndex((p) => Array.isArray(p) && p[0] === key)
    if (first < i) throw new Error(`${label}, rule ${i + 1}: "${key}" is already rule ${first + 1}. Keep one of them`)
    return [key, action]
  })
}

function checkServer(value: unknown, server: Server): { rest: Action; rules: Rules } {
  const { label, rest } = SERVERS[server]
  if (value === undefined && server !== "linear") return { rest, rules: [] }
  const input = (value ?? {}) as Record<string, unknown>
  if (!isAction(input.rest)) throw new Error(`${label}: pick allow, ask or deny for the tools not listed`)
  const rules = checkRules(input.rules, label, /^[A-Za-z0-9_*]+$/)
  if (rules.some(([k]) => k === "*")) throw new Error(`${label}: set * with the choice for tools not listed, not as a rule`)
  return { rest: input.rest, rules }
}

export function checkAgentUpdate(input: unknown): AgentUpdate {
  const u = (input ?? {}) as Record<string, any>
  const description = typeof u.description === "string" ? u.description.trim() : ""
  if (!description) throw new Error("Write a description: Slack and the agent list show it")
  if (description.length > 300 || description.includes("\n"))
    throw new Error("Keep the description to one line of at most 300 characters")
  const prompt = typeof u.prompt === "string" ? u.prompt.replace(/\r\n/g, "\n").trim() : ""
  if (!prompt) throw new Error("The prompt is empty")
  if (prompt.length > 60_000) throw new Error("The prompt is longer than 60,000 characters")
  let model: string | null = null
  if (typeof u.model === "string" && u.model.trim()) {
    model = u.model.trim()
    if (model.length > 200 || !MODEL.test(model)) throw new Error(`"${model.slice(0, 60)}" is not a model: write provider/model`)
  } else if (u.model !== null && u.model !== undefined && u.model !== "") throw new Error("The model must be text")
  let temperature: number | null = null
  if (u.temperature !== null && u.temperature !== undefined && u.temperature !== "") {
    temperature = Number(u.temperature)
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 1) throw new Error("Temperature goes from 0 to 1")
  }
  const tools = checkRules(u.tools, "Tools", /^[a-z_]+$/)
  for (const [name] of tools) if (!BUILTIN_TOOLS.includes(name)) throw new Error(`Unknown tool: ${name}`)
  return {
    description,
    model,
    temperature,
    prompt,
    tools,
    bash: checkRules(u.bash, "Shell rules", /^[^\n\r]+$/),
    linear: checkServer(u.linear, "linear"),
    granola: checkServer(u.granola, "granola"),
    slack: checkServer(u.slack, "slack"),
    skills: checkRules(u.skills, "Skills", /^[a-z0-9_*-]+$/),
  }
}

const MODEL = /^[a-z0-9][a-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._:\/-]*$/

export function checkCommandUpdate(input: unknown, agents: string[]): CommandUpdate {
  const u = (input ?? {}) as Record<string, any>
  const description = typeof u.description === "string" ? u.description.trim() : ""
  if (!description || description.length > 300 || description.includes("\n"))
    throw new Error("Write a one-line description of at most 300 characters")
  const agent = typeof u.agent === "string" ? u.agent : ""
  if (agent && !agents.includes(agent)) throw new Error(`Unknown agent: ${agent}`)
  const template = typeof u.template === "string" ? u.template.replace(/\r\n/g, "\n").trim() : ""
  if (!template) throw new Error("The command text is empty")
  if (template.length > 30_000) throw new Error("The command text is longer than 30,000 characters")
  return { description, agent, template }
}

const PLAIN = /^[A-Za-z0-9][^\n#]*$/

function scalar(value: string): string {
  return PLAIN.test(value) && !/: |:$|^(true|false|null|yes|no|on|off)$/i.test(value) && value === value.trim()
    ? value
    : JSON.stringify(value)
}

function key(name: string): string {
  return /^[a-z_]+$/.test(name) ? name : JSON.stringify(name)
}

function block(rules: Rules, indent: string): string[] {
  return rules.map(([k, v]) => `${indent}${key(k)}: ${v}`)
}

function extra(data: Record<string, unknown>, skip: string[]): string[] {
  const rest = Object.fromEntries(Object.entries(data).filter(([k]) => !skip.includes(k)))
  if (!Object.keys(rest).length) return []
  return Bun.YAML.stringify(rest, null, 2).trimEnd().split("\n")
}

export function renderAgent(current: string, update: AgentUpdate): string {
  const { data } = splitFrontmatter(current)
  const lines = [`description: ${scalar(update.description)}`, `mode: ${scalar(String(data.mode ?? "primary"))}`]
  if (update.model) lines.push(`model: ${scalar(update.model)}`)
  if (update.temperature !== null) lines.push(`temperature: ${update.temperature}`)
  lines.push(...extra(data, ["description", "mode", "model", "temperature", "permission"]))
  lines.push("permission:")
  lines.push(...block(update.tools, "  "))
  if (update.bash.length) lines.push("  bash:", ...block(update.bash, "    "))
  if (update.skills.length === 1 && update.skills[0]![0] === "*") lines.push(`  skill: ${update.skills[0]![1]}`)
  else if (update.skills.length) lines.push("  skill:", ...block(update.skills, "    "))
  for (const server of Object.keys(SERVERS) as Server[]) {
    const { rest, rules } = update[server]
    lines.push(`  "${server}_*": ${rest}`)
    lines.push(...block(rules.map(([k, v]) => [`${server}_${k}`, v]), "  "))
  }
  return `---\n${lines.join("\n")}\n---\n\n${update.prompt}\n`
}

export function renderCommand(current: string, update: CommandUpdate): string {
  const { data } = splitFrontmatter(current)
  const lines = [`description: ${scalar(update.description)}`]
  if (update.agent) lines.push(`agent: ${update.agent}`)
  lines.push(...extra(data, ["description", "agent"]))
  return `---\n${lines.join("\n")}\n---\n\n${update.template}\n`
}
