import { existsSync, readFileSync } from "node:fs"
import { mkdir, rename, writeFile } from "node:fs/promises"
import path from "node:path"

export type ThreadState = {
  sessionID: string
  repo?: string
  repos?: string[]
  card?: string
  directory: string
  agent?: string
  updatedAt: number
}

export type Schedule = {
  id: number
  channel: string
  team?: string
  cron: string
  label: string
  text: string
  agent: string
  repo?: string
  targets: string[]
  createdBy: string
  createdAt: number
  lastRunAt?: number
  paused?: boolean
}

export type AssistantThread = {
  context?: string
  titled?: boolean
  updatedAt: number
}

export type Suggestion = {
  author: string
  approver: string
  state: "drafting" | "carded"
  draft?: { title: string; description: string; ts?: string }
  card?: string
  cardUrl?: string
  merged?: boolean
  mergeSha?: string
  mergedPr?: string
  live?: boolean
  updatedAt: number
}

type State = {
  threads: Record<string, ThreadState>
  suggestions: Record<string, Suggestion>
  assistantThreads: Record<string, AssistantThread>
  channels: Record<string, string>
  channelAgents: Record<string, string>
  schedules: Schedule[]
  nextScheduleId: number
}

const MAX_THREADS = 5000

export class Store {
  private state: State = { threads: {}, suggestions: {}, assistantThreads: {}, channels: {}, channelAgents: {}, schedules: [], nextScheduleId: 1 }
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly file: string) {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<State>
      this.state = {
        threads: parsed.threads ?? {},
        suggestions: parsed.suggestions ?? {},
        assistantThreads: parsed.assistantThreads ?? {},
        channels: parsed.channels ?? {},
        channelAgents: parsed.channelAgents ?? {},
        schedules: parsed.schedules ?? [],
        nextScheduleId: parsed.nextScheduleId ?? 1,
      }
    }
  }

  thread(key: string): ThreadState | undefined {
    return this.state.threads[key]
  }

  setThread(key: string, value: ThreadState) {
    this.state.threads[key] = value
    const keys = Object.keys(this.state.threads)
    if (keys.length > MAX_THREADS) {
      keys
        .sort((a, b) => this.state.threads[a]!.updatedAt - this.state.threads[b]!.updatedAt)
        .slice(0, keys.length - MAX_THREADS)
        .forEach((k) => delete this.state.threads[k])
    }
    this.save()
  }

  suggestion(key: string): Suggestion | undefined {
    const value = this.state.suggestions[key]
    return value ? structuredClone(value) : undefined
  }

  suggestionForCard(card: string): [string, Suggestion] | undefined {
    const found = Object.entries(this.state.suggestions).find(([, s]) => s.card === card)
    return found ? [found[0], structuredClone(found[1])] : undefined
  }

  suggestions(): [string, Suggestion][] {
    return Object.entries(this.state.suggestions).map(([key, s]) => [key, structuredClone(s)])
  }

  setSuggestion(key: string, value: Omit<Suggestion, "updatedAt">) {
    this.state.suggestions[key] = { ...value, updatedAt: Date.now() }
    this.save()
  }

  assistantThread(key: string): AssistantThread | undefined {
    return this.state.assistantThreads[key]
  }

  setAssistantThread(key: string, patch: Partial<Omit<AssistantThread, "updatedAt">>) {
    this.state.assistantThreads[key] = { ...this.state.assistantThreads[key], ...patch, updatedAt: Date.now() }
    const keys = Object.keys(this.state.assistantThreads)
    if (keys.length > MAX_THREADS) {
      keys
        .sort((a, b) => this.state.assistantThreads[a]!.updatedAt - this.state.assistantThreads[b]!.updatedAt)
        .slice(0, keys.length - MAX_THREADS)
        .forEach((k) => delete this.state.assistantThreads[k])
    }
    this.save()
  }

  channelRepo(channel: string): string | undefined {
    return this.state.channels[channel]
  }

  setChannelRepo(channel: string, repo: string | undefined) {
    if (repo) this.state.channels[channel] = repo
    else delete this.state.channels[channel]
    this.save()
  }

  channelAgent(channel: string): string | undefined {
    return this.state.channelAgents[channel]
  }

  setChannelAgent(channel: string, agent: string | undefined) {
    if (agent) this.state.channelAgents[channel] = agent
    else delete this.state.channelAgents[channel]
    this.save()
  }

  schedules(): Schedule[] {
    return [...this.state.schedules]
  }

  addSchedule(value: Omit<Schedule, "id">): Schedule {
    const schedule = { ...value, id: this.state.nextScheduleId++ }
    this.state.schedules.push(schedule)
    this.save()
    return schedule
  }

  updateSchedule(id: number, patch: Partial<Omit<Schedule, "id">>) {
    const schedule = this.state.schedules.find((s) => s.id === id)
    if (!schedule) return
    Object.assign(schedule, patch)
    this.save()
  }

  knownChannels(): string[] {
    const ids = new Set<string>()
    for (const key of Object.keys(this.state.threads)) ids.add(key.split(":")[0]!)
    for (const id of Object.keys(this.state.channels)) ids.add(id)
    for (const id of Object.keys(this.state.channelAgents)) ids.add(id)
    for (const s of this.state.schedules) ids.add(s.channel)
    return [...ids]
  }

  removeSchedule(id: number) {
    this.state.schedules = this.state.schedules.filter((s) => s.id !== id)
    this.save()
  }

  markScheduleRun(id: number, at: number) {
    const schedule = this.state.schedules.find((s) => s.id === id)
    if (!schedule) return
    schedule.lastRunAt = at
    this.save()
  }

  private save() {
    const snapshot = JSON.stringify(this.state)
    this.writing = this.writing
      .then(async () => {
        await mkdir(path.dirname(this.file), { recursive: true })
        const tmp = `${this.file}.tmp`
        await writeFile(tmp, snapshot)
        await rename(tmp, this.file)
      })
      .catch(() => {})
  }
}
