import { existsSync, readFileSync } from "node:fs"
import { mkdir, rename, writeFile } from "node:fs/promises"
import path from "node:path"

export type ThreadState = {
  sessionID: string
  repo?: string
  directory: string
  updatedAt: number
}

type State = {
  threads: Record<string, ThreadState>
  channels: Record<string, string>
}

const MAX_THREADS = 5000

export class Store {
  private state: State = { threads: {}, channels: {} }
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly file: string) {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<State>
      this.state = { threads: parsed.threads ?? {}, channels: parsed.channels ?? {} }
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

  channelRepo(channel: string): string | undefined {
    return this.state.channels[channel]
  }

  setChannelRepo(channel: string, repo: string | undefined) {
    if (repo) this.state.channels[channel] = repo
    else delete this.state.channels[channel]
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
