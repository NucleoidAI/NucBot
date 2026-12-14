import { Database } from "bun:sqlite"
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

export type RunStatus = "running" | "done" | "error" | "stopped" | "interrupted"

export type RunRecord = {
  id: number
  startedAt: number
  finishedAt: number | null
  scheduleId: number | null
  channel: string
  threadTs: string
  user: string
  agent: string
  repo: string | null
  command: string | null
  text: string
  status: RunStatus
  error: string | null
  model: string | null
  inputTokens: number
  outputTokens: number
  cost: number
  seconds: number
  steps: number
}

export type RunStart = {
  scheduleId?: number
  channel: string
  threadTs: string
  user: string
  agent: string
  repo?: string
  command?: string
  text: string
  startedAt?: number
}

export type RunFinish = {
  status: Exclude<RunStatus, "running" | "interrupted">
  error?: string
  model?: string
  inputTokens: number
  outputTokens: number
  cost: number
  seconds: number
  steps: number
}

export type RunFilter = { agent?: string; since?: number; status?: RunStatus; limit?: number; before?: number }

export type DailyCost = { day: string; agent: string; runs: number; cost: number; inputTokens: number; outputTokens: number }

const COLUMNS = `id, started_at AS startedAt, finished_at AS finishedAt, schedule_id AS scheduleId, channel, thread_ts AS threadTs,
  user, agent, repo, command, text, status, error, model, input_tokens AS inputTokens, output_tokens AS outputTokens,
  cost, seconds, steps`

export class History {
  private db: Database

  constructor(file: string) {
    if (file !== ":memory:") {
      mkdirSync(path.dirname(file), { recursive: true })
      if (existsSync(file)) chmodSync(file, 0o600)
      else writeFileSync(file, "", { mode: 0o600 })
    }
    this.db = new Database(file, { create: true })
    this.db.run("PRAGMA journal_mode = WAL")
    this.db.run(`CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      schedule_id INTEGER,
      channel TEXT NOT NULL,
      thread_ts TEXT NOT NULL,
      user TEXT NOT NULL,
      agent TEXT NOT NULL,
      repo TEXT,
      command TEXT,
      text TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      model TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0,
      seconds INTEGER NOT NULL DEFAULT 0,
      steps INTEGER NOT NULL DEFAULT 0
    )`)
    this.db.run("CREATE INDEX IF NOT EXISTS runs_started ON runs (started_at)")
    this.db.run("UPDATE runs SET status = 'interrupted', finished_at = started_at WHERE status = 'running'")
  }

  start(run: RunStart): number {
    const result = this.db
      .query(
        `INSERT INTO runs (started_at, schedule_id, channel, thread_ts, user, agent, repo, command, text, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running')`,
      )
      .run(
        run.startedAt ?? Date.now(),
        run.scheduleId ?? null,
        run.channel,
        run.threadTs,
        run.user,
        run.agent,
        run.repo ?? null,
        run.command ?? null,
        run.text.slice(0, 500),
      )
    return Number(result.lastInsertRowid)
  }

  finish(id: number, done: RunFinish) {
    this.db
      .query(
        `UPDATE runs SET finished_at = ?, status = ?, error = ?, model = ?, input_tokens = ?, output_tokens = ?,
         cost = ?, seconds = ?, steps = ? WHERE id = ?`,
      )
      .run(
        Date.now(),
        done.status,
        done.error ?? null,
        done.model ?? null,
        done.inputTokens,
        done.outputTokens,
        done.cost,
        done.seconds,
        done.steps,
        id,
      )
  }

  list(filter: RunFilter = {}): RunRecord[] {
    const where: string[] = []
    const params: (string | number)[] = []
    if (filter.agent) {
      where.push("agent = ?")
      params.push(filter.agent)
    }
    if (filter.status) {
      where.push("status = ?")
      params.push(filter.status)
    }
    if (filter.since) {
      where.push("started_at >= ?")
      params.push(filter.since)
    }
    if (filter.before) {
      where.push("id < ?")
      params.push(filter.before)
    }
    const sql = `SELECT ${COLUMNS} FROM runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`
    params.push(Math.min(Math.max(filter.limit ?? 50, 1), 500))
    return this.db.query(sql).all(...params) as RunRecord[]
  }

  lastCommand(command: string, channel: string): number | undefined {
    const row = this.db
      .query("SELECT started_at AS startedAt FROM runs WHERE command = ? AND channel = ? AND status = 'done' ORDER BY started_at DESC LIMIT 1")
      .get(command, channel) as { startedAt: number } | null
    return row?.startedAt
  }

  daily(since: number, timeZoneOffsetMinutes: number): DailyCost[] {
    return this.db
      .query(
        `SELECT strftime('%Y-%m-%d', (started_at / 1000) + ? * 60, 'unixepoch') AS day, agent,
           COUNT(*) AS runs, SUM(cost) AS cost, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens
         FROM runs WHERE started_at >= ? GROUP BY day, agent ORDER BY day`,
      )
      .all(timeZoneOffsetMinutes, since) as DailyCost[]
  }

  close() {
    this.db.close()
  }
}
