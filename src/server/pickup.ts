import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import { linearQuery } from "../hooks/linear.ts"

export type Card = { id: string; identifier: string; title: string; url: string; description: string; links: string[]; startedAt: string | null }

export type PickupState = { seeded: boolean; active: string[] }

export type PickupOptions = {
  key: string
  file: string
  start: (card: Card) => Promise<void>
  intervalMs?: number
}

const FIRST_RUN_WINDOW_MS = 24 * 60 * 60_000

export function pickNew(state: PickupState, cards: Card[], now: number): { start: Card[]; state: PickupState } {
  const active = new Set(state.active)
  const fresh = (card: Card) => card.startedAt !== null && now - Date.parse(card.startedAt) < FIRST_RUN_WINDOW_MS
  const start = cards.filter((card) => !active.has(card.id) && (state.seeded || fresh(card)))
  return { start, state: { seeded: true, active: cards.map((card) => card.id) } }
}

const CARD_FIELDS = "id identifier title url description startedAt attachments { nodes { url } }"

type CardNode = Omit<Card, "description" | "links"> & { description: string | null; attachments?: { nodes: { url: string }[] } }

function toCard({ attachments, ...n }: CardNode): Card {
  return { ...n, description: n.description ?? "", links: (attachments?.nodes ?? []).map((a) => a.url) }
}

export async function cardsInProgress(key: string): Promise<Card[]> {
  const data = await linearQuery<{ issues: { nodes: CardNode[] } }>(
    key,
    `query {
      issues(filter: { assignee: { isMe: { eq: true } }, state: { type: { eq: "started" } } }, first: 100) { nodes { ${CARD_FIELDS} } }
    }`,
    {},
  )
  return data.issues.nodes.map(toCard)
}

export async function cardByIdentifier(key: string, identifier: string): Promise<Card | undefined> {
  const data = await linearQuery<{ issue?: CardNode | null }>(key, `query($id: String!) { issue(id: $id) { ${CARD_FIELDS} } }`, { id: identifier }).catch(
    () => undefined,
  )
  return data?.issue ? toCard(data.issue) : undefined
}

export class CardPickup {
  private state: PickupState = { seeded: false, active: [] }
  private timer?: ReturnType<typeof setInterval>
  private busy = false

  constructor(private readonly options: PickupOptions) {
    if (existsSync(options.file)) Object.assign(this.state, JSON.parse(readFileSync(options.file, "utf8")) as Partial<PickupState>)
  }

  start() {
    void this.poll()
    this.timer = setInterval(() => void this.poll(), this.options.intervalMs ?? 60_000)
  }

  stop() {
    clearInterval(this.timer)
  }

  async poll() {
    if (this.busy) return
    this.busy = true
    try {
      const { start, state } = pickNew(this.state, await cardsInProgress(this.options.key), Date.now())
      this.state = state
      this.save()
      for (const card of start) {
        console.log(`${card.identifier} is assigned to NucBot and in progress: starting the coder`)
        await this.options.start(card).catch((err: unknown) => console.warn(`Could not start the coder on ${card.identifier}: ${err instanceof Error ? err.message : err}`))
      }
    } catch (err) {
      console.warn(`Card pickup: ${err instanceof Error ? err.message : err}`)
    } finally {
      this.busy = false
    }
  }

  private save() {
    mkdirSync(path.dirname(this.options.file), { recursive: true })
    const tmp = `${this.options.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 })
    renameSync(tmp, this.options.file)
    chmodSync(this.options.file, 0o600)
  }
}
