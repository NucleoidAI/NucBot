import type { OpencodeClient } from "@opencode-ai/sdk/v2"
import type { Engine, EngineEvent } from "../engine.ts"

export type ToolStep = {
  id: string
  tool: string
  status: "pending" | "running" | "completed" | "error"
  title?: string
  input: Record<string, any>
  error?: string
}

export type PermissionRequest = {
  id: string
  permission: string
  patterns: string[]
  metadata: Record<string, any>
}

export type PermissionReply = "once" | "always" | "reject"

export type TurnHandlers = {
  onText?: (delta: string) => void
  onTool?: (step: ToolStep) => void
  onPermission?: (request: PermissionRequest) => Promise<PermissionReply>
}

export type TurnInput = {
  sessionID: string
  text: string
  command?: { name: string; arguments: string }
  agent?: string
  model?: { providerID: string; modelID: string }
  timeoutMs?: number
  acceptMs?: number
  context?: string
}

export type TurnResult = {
  text: string
  error?: string
  aborted: boolean
  modelID?: string
  tokens: { input: number; output: number }
  cost: number
  seconds: number
}

type AssistantInfo = {
  id: string
  role: string
  modelID?: string
  cost?: number
  tokens?: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
  error?: { name?: string; data?: { message?: string } }
}

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000

function errorMessage(error: unknown): string {
  if (!error) return "Unknown error"
  if (typeof error === "string") return error
  const e = error as { name?: string; message?: string; data?: { message?: string } }
  return e.data?.message ?? e.message ?? e.name ?? JSON.stringify(error)
}

export async function runTurn(
  engine: Engine,
  client: OpencodeClient,
  input: TurnInput,
  handlers: TurnHandlers = {},
): Promise<TurnResult> {
  const started = Date.now()
  const messages = new Map<string, AssistantInfo>()
  const pendingParts = new Map<string, any[]>()
  const texts = new Map<string, string>()
  const textOrder: string[] = []
  let error: string | undefined
  let aborted = false

  let finish!: () => void
  const done = new Promise<void>((resolve) => (finish = resolve))

  const emitText = (partID: string, full: string) => {
    if (!texts.has(partID)) {
      texts.set(partID, "")
      textOrder.push(partID)
      if (textOrder.length > 1) handlers.onText?.("\n\n")
    }
    const seen = texts.get(partID)!
    if (full.length > seen.length && full.startsWith(seen)) {
      texts.set(partID, full)
      handlers.onText?.(full.slice(seen.length))
    }
  }

  const onPart = (part: any) => {
    const message = messages.get(part.messageID)
    if (!message) {
      const list = pendingParts.get(part.messageID) ?? []
      list.push(part)
      pendingParts.set(part.messageID, list)
      return
    }
    if (message.role !== "assistant") return
    if (part.type === "text" && !part.synthetic && !part.ignored) emitText(part.id, part.text ?? "")
    if (part.type === "tool") {
      const state = part.state ?? {}
      handlers.onTool?.({
        id: part.id,
        tool: part.tool,
        status: state.status,
        title: state.title,
        input: state.input ?? {},
        error: state.status === "error" ? String(state.error ?? "") : undefined,
      })
    }
  }

  const onEvent = (event: EngineEvent) => {
    const p = event.properties
    const sid = p.sessionID ?? p.info?.sessionID ?? p.part?.sessionID
    if (sid !== input.sessionID) return
    switch (event.type) {
      case "message.updated": {
        const info = p.info as AssistantInfo
        messages.set(info.id, { ...messages.get(info.id), ...info })
        const stashed = pendingParts.get(info.id)
        pendingParts.delete(info.id)
        for (const part of stashed ?? []) onPart(part)
        if (info.role === "assistant" && info.error) {
          if (info.error.name === "MessageAbortedError") aborted = true
          else error ??= errorMessage(info.error)
        }
        return
      }
      case "message.part.updated":
        return onPart(p.part)
      case "message.part.delta": {
        if (p.field !== "text" || !texts.has(p.partID)) return
        emitText(p.partID, texts.get(p.partID)! + p.delta)
        return
      }
      case "permission.asked": {
        const request = p as PermissionRequest
        const decide = handlers.onPermission ?? (async () => "reject" as const)
        decide(request)
          .catch(() => "reject" as const)
          .then((reply) => client.permission.reply({ requestID: request.id, reply }))
          .catch(() => {})
        return
      }
      case "question.asked":
        client.question.reject({ requestID: p.id }).catch(() => {})
        return
      case "session.error":
        if (p.error?.name === "MessageAbortedError") aborted = true
        else if (p.error) error ??= errorMessage(p.error)
        return
      case "session.idle":
        return finish()
      case "session.status":
        if (p.status?.type === "idle") finish()
        return
    }
  }

  const unsubscribe = engine.on(onEvent)
  const timer = setTimeout(() => {
    error ??= `Task did not finish within ${Math.round((input.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 60000)} minutes and was stopped`
    client.session.abort({ sessionID: input.sessionID }).catch(() => {})
    setTimeout(finish, 5000)
  }, input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  let accepted: ReturnType<typeof setTimeout> | undefined

  try {
    if (input.command && input.context) {
      const note = await client.session.prompt({
        sessionID: input.sessionID,
        noReply: true,
        ...(input.agent ? { agent: input.agent } : {}),
        parts: [{ type: "text", text: input.context, synthetic: true }],
      })
      if (note.error) throw note.error
    }
    const res = input.command
      ? await client.session.command({
          sessionID: input.sessionID,
          ...(input.agent ? { agent: input.agent } : {}),
          ...(input.model ? { model: `${input.model.providerID}/${input.model.modelID}` } : {}),
          command: input.command.name,
          arguments: input.command.arguments,
        })
      : await client.session.promptAsync({
          sessionID: input.sessionID,
          ...(input.agent ? { agent: input.agent } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.context ? { system: input.context } : {}),
          parts: [{ type: "text", text: input.text }],
        })
    if (res.error) {
      error = errorMessage(res.error)
      finish()
    } else if (!input.command) {
      accepted = setTimeout(async () => {
        const list = await client.session.messages({ sessionID: input.sessionID }).catch(() => undefined)
        if (!list || list.error || list.data?.length) return
        error ??= "The agent server dropped the message without starting: its log says why"
        finish()
      }, input.acceptMs ?? 20_000)
    }
    await done
  } catch (err) {
    error ??= errorMessage(err)
  } finally {
    clearTimeout(timer)
    clearTimeout(accepted)
    unsubscribe()
  }

  let output = 0
  let inputTokens = 0
  let cost = 0
  let modelID: string | undefined
  for (const m of messages.values()) {
    if (m.role !== "assistant") continue
    cost += m.cost ?? 0
    if (m.modelID) modelID = m.modelID
    if (!m.tokens) continue
    output += m.tokens.output + m.tokens.reasoning
    const context = m.tokens.input + m.tokens.cache.read + m.tokens.cache.write
    if (context) inputTokens = context
  }

  return {
    text: textOrder.map((id) => texts.get(id) ?? "").join("\n\n").trim(),
    error,
    aborted,
    modelID,
    tokens: { input: inputTokens, output },
    cost,
    seconds: Math.round((Date.now() - started) / 1000),
  }
}
