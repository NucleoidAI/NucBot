import readline from "node:readline"
import { PassThrough } from "node:stream"
import { StringDecoder } from "node:string_decoder"
import { brand, c, columns, stripAnsi } from "./term.ts"

export type ReadResult = { kind: "line"; text: string } | { kind: "interrupt" } | { kind: "eof" }

type TtyInput = PassThrough & { isTTY: boolean; setRawMode: (mode: boolean) => TtyInput; isRaw: boolean }

let consumer: ((buf: Buffer) => void) | null = null
let routing = false

function route(fn: (buf: Buffer) => void): () => void {
  const stdin = process.stdin
  if (!routing) {
    routing = true
    stdin.setRawMode(true)
    stdin.on("data", (buf: Buffer) => consumer?.(buf))
    stdin.resume()
    process.on("exit", () => {
      try {
        stdin.setRawMode(false)
      } catch {}
    })
  }
  consumer = fn
  return () => {
    if (consumer === fn) consumer = null
  }
}

export function releaseInput() {
  if (!routing) return
  consumer = null
  try {
    process.stdin.setRawMode(false)
  } catch {}
  process.stdin.pause()
}

function createLineReader(options: { onCtrlC: () => void }) {
  const input = new PassThrough() as TtyInput
  input.isTTY = true
  input.isRaw = true
  input.setRawMode = () => input
  let disposed = false
  const onData = (buf: Buffer) => {
    if (disposed) return
    const s = buf.toString("utf8")
    if (!s.includes("\x03")) return void input.write(buf)
    const [before = "", ...after] = s.split("\x03")
    if (before) input.write(before)
    options.onCtrlC()
    const rest = after.join("")
    if (rest && !disposed) input.write(rest)
  }
  const unroute = route(onData)
  const rl = readline.createInterface({
    input,
    output: process.stdout,
    terminal: true,
  } as readline.ReadLineOptions)
  const dispose = () => {
    if (disposed) return
    disposed = true
    unroute()
    rl.close()
    input.end()
  }
  return { rl, dispose }
}

export type Suggestion = { value: string; hint?: string; submit?: boolean }

export type Completer = (before: string) => { token: string; items: Suggestion[] } | null

export type InputOptions = {
  history: string[]
  completer?: Completer
  placeholder?: string
  footer?: { left: string; right?: string }
  notice?: string
}

type Row = { start: number; end: number; text: string }
type Layout = { rows: Row[]; row: number; col: number }

const width = (s: string) => Bun.stringWidth(s)

function layout(text: string, cursor: number, max: number): Layout {
  const rows: Row[] = []
  let lineStart = 0
  for (const line of text.split("\n")) {
    let segStart = lineStart
    let w = 0
    let breakAt = -1
    let i = lineStart
    const lineEnd = lineStart + line.length
    while (i < lineEnd) {
      const ch = String.fromCodePoint(text.codePointAt(i)!)
      const cw = width(ch)
      if (w + cw > max && i > segStart) {
        const cut = breakAt > segStart ? breakAt : i
        rows.push({ start: segStart, end: cut, text: text.slice(segStart, cut) })
        segStart = cut
        w = width(text.slice(segStart, i))
        breakAt = -1
      }
      w += cw
      i += ch.length
      if (ch === " ") breakAt = i
    }
    rows.push({ start: segStart, end: lineEnd, text: text.slice(segStart, lineEnd) })
    lineStart = lineEnd + 1
  }
  let row = rows.length - 1
  for (let r = 0; r < rows.length; r++) {
    const cur = rows[r]!
    const next = rows[r + 1]
    const wrapped = next !== undefined && next.start === cur.end
    if (cursor >= cur.start && (cursor < cur.end || (cursor === cur.end && !wrapped))) {
      row = r
      break
    }
  }
  const col = width(text.slice(rows[row]!.start, cursor))
  return { rows, row, col }
}

function indexAtColumn(row: Row, col: number): number {
  let acc = 0
  let i = row.start
  for (const ch of row.text) {
    const cw = width(ch)
    if (acc + cw > col) return i
    acc += cw
    i += ch.length
  }
  return row.end
}

function cleanPaste(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
}

function fit(s: string, max: number): string {
  if (width(s) <= max) return s
  let out = ""
  for (const ch of s) {
    if (width(out + ch) > max - 1) break
    out += ch
  }
  return out + "…"
}

export function readInput(options: InputOptions): Promise<ReadResult> {
  return new Promise((resolve) => {
    const out = process.stdout
    let text = ""
    let cursor = 0
    let histIndex = -1
    let draft = ""
    let selected = 0
    let dismissed = false
    let scrollTop = 0
    let cursorLine = 0
    let paste: string | null = null
    let settled = false
    let anchor: number | null = null
    let positioning = false
    let positionTimer: ReturnType<typeof setTimeout> | undefined
    const decoder = new StringDecoder("utf8")

    const textWidth = () => Math.max(10, columns() - 6)
    const currentLayout = () => layout(text, cursor, textWidth())

    const suggestions = () => {
      if (dismissed || !options.completer) return null
      const res = options.completer(text.slice(0, cursor))
      if (!res?.items.length) return null
      if (selected >= res.items.length) selected = res.items.length - 1
      return res
    }

    const erase = () => {
      if (anchor !== null) out.write(`\x1b[${anchor};1H\x1b[J`)
      else out.write((cursorLine > 0 ? `\x1b[${cursorLine}A` : "") + "\r\x1b[J")
      cursorLine = 0
    }

    const render = () => {
      if (settled || positioning) return
      const cols = Math.max(24, columns())
      const tw = cols - 6
      const L = layout(text, cursor, tw)
      const maxRows = Math.max(3, (out.rows || 24) - 10)
      if (L.row < scrollTop) scrollTop = L.row
      if (L.row >= scrollTop + maxRows) scrollTop = L.row - maxRows + 1
      scrollTop = Math.max(0, Math.min(scrollTop, L.rows.length - maxRows))
      const visible = L.rows.slice(scrollTop, scrollTop + maxRows)
      const below = L.rows.length - scrollTop - visible.length

      const rule = (left: string, right: string, label: string) => {
        const fill = Math.max(0, cols - 2 - width(label))
        return c.gray(left) + (label ? c.gray("─") + c.dim(label) + c.gray("─".repeat(Math.max(0, fill - 1))) : c.gray("─".repeat(fill))) + c.gray(right)
      }

      const lines: string[] = []
      lines.push(rule("╭", "╮", scrollTop ? ` ↑ ${scrollTop} more lines ` : ""))
      visible.forEach((row, i) => {
        const first = scrollTop + i === 0
        const prefix = first ? `${brand("›")} ` : "  "
        const body = !text && first && options.placeholder ? c.dim(fit(options.placeholder, tw)) : row.text
        const pad = " ".repeat(Math.max(0, tw - width(!text && first && options.placeholder ? fit(options.placeholder, tw) : row.text)))
        lines.push(`${c.gray("│")} ${prefix}${body}${pad} ${c.gray("│")}`)
      })
      lines.push(rule("╰", "╯", below ? ` ↓ ${below} more lines ` : ""))

      const sugg = suggestions()
      if (sugg) {
        const max = 8
        const from = Math.max(0, Math.min(selected - Math.floor(max / 2), sugg.items.length - max))
        const shown = sugg.items.slice(from, from + max)
        const labelW = Math.min(Math.max(...shown.map((s) => width(s.value))), Math.floor(cols / 2))
        shown.forEach((item, i) => {
          const active = from + i === selected
          const label = fit(item.value, labelW)
          const padded = label + " ".repeat(Math.max(0, labelW - width(label)))
          const hint = item.hint ? fit(item.hint, Math.max(0, cols - labelW - 8)) : ""
          lines.push(active ? `  ${brand("›")} ${c.bold(brand(padded))}  ${hint}` : `    ${padded}  ${c.dim(hint)}`)
        })
      } else if (options.notice) {
        lines.push(`  ${c.yellow(options.notice)}`)
      } else if (options.footer) {
        const left = options.footer.left
        const right = options.footer.right ?? ""
        const lw = width(stripAnsi(left))
        const rw = width(stripAnsi(right))
        lines.push(lw + rw + 6 <= cols ? `  ${left}${" ".repeat(cols - lw - rw - 3)}${right}` : `  ${left}`)
      }

      const target = 1 + (L.row - scrollTop)
      if (anchor !== null) {
        const rows = out.rows || 24
        anchor = Math.min(anchor, rows)
        let seq = `\x1b[?2026h\x1b[?25l\x1b[${anchor};1H\x1b[J`
        const overflow = Math.min(lines.length - (rows - anchor + 1), anchor - 1)
        if (overflow > 0) {
          seq += `\x1b[${rows};1H` + "\n".repeat(overflow)
          anchor -= overflow
        }
        const top = Math.max(anchor, rows - lines.length + 1)
        out.write(seq + `\x1b[${top};1H` + lines.join("\r\n") + `\x1b[${top + target};${5 + L.col}H\x1b[?25h\x1b[?2026l`)
        return
      }
      const up = lines.length - 1 - target
      out.write(
        "\x1b[?2026h\x1b[?25l" +
          (cursorLine > 0 ? `\x1b[${cursorLine}A` : "") +
          "\r\x1b[J" +
          lines.join("\r\n") +
          (up > 0 ? `\x1b[${up}A` : "") +
          `\r\x1b[${4 + L.col}C` +
          "\x1b[?25h\x1b[?2026l",
      )
      cursorLine = target
    }

    const finish = (result: ReadResult) => {
      if (settled) return
      clearTimeout(positionTimer)
      erase()
      settled = true
      out.write("\x1b[?2004l")
      out.off("resize", render)
      unroute()
      if (result.kind === "line") {
        const lines = result.text.split("\n")
        out.write(lines.map((l, i) => `${i === 0 ? brand("›") : " "} ${c.dim(l)}`).join("\n") + "\n")
      }
      resolve(result)
    }

    const edited = () => {
      dismissed = false
      selected = 0
    }

    const insert = (s: string) => {
      if (!s) return
      text = text.slice(0, cursor) + s + text.slice(cursor)
      cursor += s.length
      edited()
    }

    const setText = (value: string) => {
      text = value
      cursor = value.length
      edited()
    }

    const prevIndex = (i: number) => (i > 1 && /[\udc00-\udfff]/.test(text[i - 1]!) ? i - 2 : Math.max(0, i - 1))
    const nextIndex = (i: number) => (/[\ud800-\udbff]/.test(text[i] ?? "") ? i + 2 : Math.min(text.length, i + 1))
    const lineStart = () => text.lastIndexOf("\n", cursor - 1) + 1
    const lineEnd = () => {
      const i = text.indexOf("\n", cursor)
      return i === -1 ? text.length : i
    }
    const wordLeft = () => {
      let i = cursor
      while (i > 0 && /\s/.test(text[i - 1]!)) i--
      while (i > 0 && !/\s/.test(text[i - 1]!)) i--
      return i
    }
    const wordRight = () => {
      let i = cursor
      while (i < text.length && /\s/.test(text[i]!)) i++
      while (i < text.length && !/\s/.test(text[i]!)) i++
      return i
    }
    const remove = (from: number, to: number) => {
      if (from === to) return
      text = text.slice(0, from) + text.slice(to)
      cursor = from
      edited()
    }

    const accept = (item: Suggestion, token: string) => {
      const start = cursor - token.length
      const after = text.slice(cursor)
      const space = after.startsWith(" ") ? "" : " "
      text = text.slice(0, start) + item.value + space + after
      cursor = start + item.value.length + 1
      edited()
      dismissed = true
    }

    const submit = () => {
      const value = text.replace(/\s+$/, "")
      if (value.trim() && options.history[0] !== value) options.history.unshift(value)
      finish({ kind: "line", text: value })
    }

    const moveVertical = (dir: -1 | 1) => {
      const L = currentLayout()
      const target = L.row + dir
      if (target < 0 || target >= L.rows.length) return false
      const row = L.rows[target]!
      const index = indexAtColumn(row, L.col)
      cursor = index === row.end && L.rows[target + 1]?.start === row.end ? prevIndex(index) : index
      return true
    }

    const key = (name: string) => {
      const sugg = suggestions()
      switch (name) {
        case "enter":
          if (sugg) {
            const item = sugg.items[selected]!
            accept(item, sugg.token)
            if (item.submit) return submit()
            return
          }
          if (cursor === text.length && text.endsWith("\\")) {
            text = text.slice(0, -1)
            cursor = text.length
            insert("\n")
            return
          }
          return submit()
        case "newline":
          return insert("\n")
        case "tab":
          if (sugg) accept(sugg.items[selected]!, sugg.token)
          return
        case "up":
          if (sugg) {
            selected = (selected - 1 + sugg.items.length) % sugg.items.length
            return
          }
          if (moveVertical(-1)) return
          if (histIndex + 1 < options.history.length) {
            if (histIndex === -1) draft = text
            histIndex++
            setText(options.history[histIndex]!)
            dismissed = true
          }
          return
        case "down":
          if (sugg) {
            selected = (selected + 1) % sugg.items.length
            return
          }
          if (moveVertical(1)) return
          if (histIndex > -1) {
            histIndex--
            setText(histIndex === -1 ? draft : options.history[histIndex]!)
            dismissed = true
          }
          return
        case "left":
          cursor = prevIndex(cursor)
          return
        case "right":
          cursor = nextIndex(cursor)
          return
        case "wordleft":
          cursor = wordLeft()
          return
        case "wordright":
          cursor = wordRight()
          return
        case "home":
          cursor = lineStart()
          return
        case "end":
          cursor = lineEnd()
          return
        case "backspace":
          return remove(prevIndex(cursor), cursor)
        case "delete":
          return remove(cursor, nextIndex(cursor))
        case "killword":
          return remove(wordLeft(), cursor)
        case "killwordright":
          return remove(cursor, wordRight())
        case "killstart":
          return remove(lineStart() === cursor && cursor > 0 ? cursor - 1 : lineStart(), cursor)
        case "killend":
          return remove(cursor, lineEnd() === cursor && cursor < text.length ? cursor + 1 : lineEnd())
        case "escape":
          if (sugg) dismissed = true
          return
        case "ctrl+c":
          if (text) {
            setText("")
            histIndex = -1
            return
          }
          return finish({ kind: "interrupt" })
        case "ctrl+d":
          if (!text) return finish({ kind: "eof" })
          return remove(cursor, nextIndex(cursor))
        case "ctrl+l":
          out.write("\x1b[2J\x1b[H")
          cursorLine = 0
          if (anchor !== null) anchor = 1
          return
      }
    }

    const CSI: Record<string, string> = {
      "\x1b[A": "up",
      "\x1b[B": "down",
      "\x1b[C": "right",
      "\x1b[D": "left",
      "\x1b[H": "home",
      "\x1b[F": "end",
      "\x1b[1~": "home",
      "\x1b[7~": "home",
      "\x1b[4~": "end",
      "\x1b[8~": "end",
      "\x1b[3~": "delete",
      "\x1bOA": "up",
      "\x1bOB": "down",
      "\x1bOC": "right",
      "\x1bOD": "left",
      "\x1bOH": "home",
      "\x1bOF": "end",
      "\x1b[13;2u": "newline",
      "\x1b[27;2;13~": "newline",
      "\x1b[Z": "",
    }
    const ALT: Record<string, string> = {
      b: "wordleft",
      f: "wordright",
      d: "killwordright",
      "\x7f": "killword",
      "\r": "newline",
    }
    const CTRL: Record<string, string> = {
      "\r": "enter",
      "\n": "newline",
      "\t": "tab",
      "\x7f": "backspace",
      "\x08": "backspace",
      "\x01": "home",
      "\x05": "end",
      "\x02": "left",
      "\x06": "right",
      "\x10": "up",
      "\x0e": "down",
      "\x0b": "killend",
      "\x15": "killstart",
      "\x17": "killword",
      "\x03": "ctrl+c",
      "\x04": "ctrl+d",
      "\x0c": "ctrl+l",
    }

    const onData = (buf: Buffer) => {
      if (settled) return
      const s = decoder.write(buf)
      let i = 0
      while (i < s.length && !settled) {
        if (paste !== null) {
          const end = s.indexOf("\x1b[201~", i)
          if (end === -1) {
            paste += s.slice(i)
            break
          }
          paste += s.slice(i, end)
          insert(cleanPaste(paste))
          paste = null
          i = end + 6
          continue
        }
        if (s.startsWith("\x1b[200~", i)) {
          paste = ""
          i += 6
          continue
        }
        const ch = s[i]!
        if (ch === "\x1b") {
          if (i + 1 >= s.length) {
            key("escape")
            i++
            continue
          }
          const next = s[i + 1]!
          if (next === "[" || next === "O") {
            const m = s.slice(i).match(next === "[" ? /^\x1b\[[0-9;?]*[ -\/]*[@-~]/ : /^\x1bO./)
            const seq = m?.[0] ?? s.slice(i, i + 2)
            const mod = seq.match(/^\x1b\[1;(\d+)([CD])$/)
            const report = positioning ? seq.match(/^\x1b\[(\d+);\d+R$/) : null
            if (report) {
              clearTimeout(positionTimer)
              anchor = Number(report[1])
              positioning = false
            } else if (mod) key(mod[2] === "C" ? "wordright" : "wordleft")
            else if (CSI[seq]) key(CSI[seq]!)
            i += seq.length
            continue
          }
          if (ALT[next]) key(ALT[next]!)
          i += 2
          continue
        }
        if (ch === "\r" && i + 1 < s.length && !s.startsWith("\x1b", i + 1)) {
          insert("\n")
          i += s[i + 1] === "\n" ? 2 : 1
          continue
        }
        if (CTRL[ch]) {
          key(CTRL[ch]!)
          i++
          continue
        }
        let j = i
        while (j < s.length && s[j]! >= " " && s[j] !== "\x7f" && s[j] !== "\x1b") j++
        if (j === i) {
          i++
          continue
        }
        insert(s.slice(i, j))
        i = j
      }
      if (!settled) render()
    }

    const unroute = route(onData)
    out.write("\x1b[?2004h")
    out.on("resize", render)
    if (out.isTTY) {
      positioning = true
      positionTimer = setTimeout(() => {
        positioning = false
        render()
      }, 250)
      out.write("\x1b[6n")
    } else render()
  })
}

export function ask(question: string): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      dispose()
      resolve(value)
    }
    const { rl, dispose } = createLineReader({
      onCtrlC: () => {
        process.stdout.write("\n")
        finish(null)
      },
    })
    rl.on("close", () => finish(null))
    rl.question(question, (answer) => finish(answer))
  })
}

export function watchInterrupt(onInterrupt: () => void): () => void {
  const stdin = process.stdin
  if (!stdin.isTTY) {
    const handler = () => onInterrupt()
    process.on("SIGINT", handler)
    return () => process.off("SIGINT", handler)
  }
  return route((buf) => {
    const s = buf.toString()
    if (s === "\x03" || s === "\x1b") onInterrupt()
  })
}
