import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import {
  checkAgentUpdate,
  checkCommandUpdate,
  parseAgent,
  readDefinitions,
  renderAgent,
  renderCommand,
  splitFrontmatter,
  type Definitions,
} from "./agents.ts"

export type Kind = "agent" | "command"

export type EditState = { edited: boolean; repoChanged: boolean }

export type LiveDefinitions = Definitions & { edits: Record<string, EditState> }

const NAME = /^[a-z0-9][a-z0-9-]*$/

export class DefinitionStore {
  readonly liveDir: string
  private readonly overrides: string

  constructor(
    readonly repoDir: string,
    root: string,
    private readonly slackAgents: Record<string, string>,
  ) {
    this.liveDir = path.join(root, "live")
    this.overrides = path.join(root, "overrides")
  }

  build() {
    rmSync(this.liveDir, { recursive: true, force: true })
    mkdirSync(this.liveDir, { recursive: true, mode: 0o755 })
    for (const entry of ["config.json", "agent", "command", "skill"]) {
      const from = path.join(this.repoDir, entry)
      if (existsSync(from)) cpSync(from, path.join(this.liveDir, entry), { recursive: true })
    }
    for (const kind of ["agent", "command"] as Kind[]) {
      const dir = path.join(this.overrides, kind)
      if (!existsSync(dir)) continue
      mkdirSync(path.join(this.liveDir, kind), { recursive: true, mode: 0o755 })
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".md")))
        cpSync(path.join(dir, file), path.join(this.liveDir, kind, file))
    }
  }

  private file(root: string, kind: Kind, name: string) {
    if (!NAME.test(name)) throw new Error(`Not a valid name: ${name}`)
    return path.join(root, kind, `${name}.md`)
  }

  private async text(file: string): Promise<string | undefined> {
    const f = Bun.file(file)
    return (await f.exists()) ? f.text() : undefined
  }

  async state(kind: Kind, name: string): Promise<EditState> {
    const override = await this.text(this.file(this.overrides, kind, name))
    if (override === undefined) return { edited: false, repoChanged: false }
    const base = await this.text(`${this.file(this.overrides, kind, name)}.base`)
    const repo = await this.text(this.file(this.repoDir, kind, name))
    return { edited: true, repoChanged: base !== repo }
  }

  async read(): Promise<LiveDefinitions> {
    const defs = await readDefinitions(this.liveDir, this.slackAgents)
    const edits: Record<string, EditState> = {}
    for (const a of defs.agents) edits[`agent:${a.id}`] = await this.state("agent", a.id)
    for (const c of defs.commands) edits[`command:${c.name}`] = await this.state("command", c.name)
    return { ...defs, edits }
  }

  async source(kind: Kind, name: string): Promise<{ live: string; repo?: string }> {
    const live = await this.text(this.file(this.liveDir, kind, name))
    if (live === undefined) throw new Error(`No ${kind} named ${name}`)
    return { live, repo: await this.text(this.file(this.repoDir, kind, name)) }
  }

  async compare(kind: Kind, name: string): Promise<{ live: string; repo?: string }> {
    const { live, repo } = await this.source(kind, name)
    if (repo === undefined) return { live }
    try {
      if (kind === "agent") {
        const a = parseAgent(name, repo, {}, [])
        const update = { description: a.description, model: a.model ?? null, temperature: a.temperature ?? null, prompt: a.prompt, tools: a.tools, bash: a.bash, linear: a.linear, granola: a.granola, slack: a.slack, skills: a.skills }
        return { live, repo: renderAgent(repo, checkAgentUpdate(update)) }
      }
      const { data, body } = splitFrontmatter(repo)
      const update = { description: String(data.description ?? ""), agent: typeof data.agent === "string" ? data.agent : "", template: body }
      return { live, repo: renderCommand(repo, checkCommandUpdate(update, update.agent ? [update.agent] : [])) }
    } catch {
      return { live, repo }
    }
  }

  private async write(kind: Kind, name: string, content: string) {
    const override = this.file(this.overrides, kind, name)
    mkdirSync(path.dirname(override), { recursive: true, mode: 0o700 })
    if (!existsSync(override)) writeFileSync(`${override}.base`, (await this.text(this.file(this.repoDir, kind, name))) ?? "")
    writeFileSync(override, content)
    mkdirSync(path.join(this.liveDir, kind), { recursive: true, mode: 0o755 })
    writeFileSync(this.file(this.liveDir, kind, name), content, { mode: 0o644 })
  }

  async saveAgent(name: string, input: unknown) {
    const { live } = await this.source("agent", name)
    await this.write("agent", name, renderAgent(live, checkAgentUpdate(input)))
  }

  async saveCommand(name: string, input: unknown) {
    const { live } = await this.source("command", name)
    const agents = (await readDefinitions(this.liveDir, this.slackAgents)).agents.map((a) => a.id)
    await this.write("command", name, renderCommand(live, checkCommandUpdate(input, agents)))
  }

  async revert(kind: Kind, name: string) {
    const override = this.file(this.overrides, kind, name)
    if (!existsSync(override)) throw new Error(`${name} has no changes to undo`)
    rmSync(override, { force: true })
    rmSync(`${override}.base`, { force: true })
    const repo = this.file(this.repoDir, kind, name)
    const live = this.file(this.liveDir, kind, name)
    if (existsSync(repo)) cpSync(repo, live)
    else rmSync(live, { force: true })
  }
}
