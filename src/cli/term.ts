const env = process.env
const out = process.stdout

export const isTTY = Boolean(out.isTTY)

const TRUECOLOR_TERMS = ["WarpTerminal", "iTerm.app", "vscode", "WezTerm", "ghostty", "Hyper", "Tabby"]

export const colorLevel: 0 | 2 | 3 =
  !isTTY || env.NO_COLOR || env.TERM === "dumb"
    ? 0
    : env.COLORTERM === "truecolor" ||
        env.COLORTERM === "24bit" ||
        TRUECOLOR_TERMS.includes(env.TERM_PROGRAM ?? "") ||
        (env.TERM ?? "").includes("kitty")
      ? 3
      : 2

const wrap = (open: string, close: string) => (s: string) => (colorLevel ? `\x1b[${open}m${s}\x1b[${close}m` : s)

export const c = {
  bold: wrap("1", "22"),
  dim: wrap("2", "22"),
  italic: wrap("3", "23"),
  underline: wrap("4", "24"),
  red: wrap("31", "39"),
  green: wrap("32", "39"),
  yellow: wrap("33", "39"),
  blue: wrap("34", "39"),
  magenta: wrap("35", "39"),
  cyan: wrap("36", "39"),
  gray: wrap("90", "39"),
}

export type RGB = [number, number, number]

function to256([r, g, b]: RGB): number {
  const q = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)))
  return 16 + 36 * q(r) + 6 * q(g) + q(b)
}

export function fgCode(rgb: RGB): string {
  return colorLevel === 3 ? `38;2;${rgb.join(";")}` : `38;5;${to256(rgb)}`
}

export function bgCode(rgb: RGB): string {
  return colorLevel === 3 ? `48;2;${rgb.join(";")}` : `48;5;${to256(rgb)}`
}

export function rgb(color: RGB, s: string): string {
  return colorLevel ? `\x1b[${fgCode(color)}m${s}\x1b[39m` : s
}

export const BRAND_FROM: RGB = [232, 121, 249]
export const BRAND_TO: RGB = [139, 92, 246]
export const BRAND_MID: RGB = [192, 132, 252]

export function gradient(text: string, from: RGB = BRAND_FROM, to: RGB = BRAND_TO): string {
  if (!colorLevel) return text
  const chars = [...text]
  const n = Math.max(1, chars.length - 1)
  return (
    chars
      .map((ch, i) => {
        if (ch === " ") return ch
        const t = i / n
        const col = from.map((v, k) => Math.round(v + (to[k]! - v) * t)) as RGB
        return `\x1b[${fgCode(col)}m${ch}`
      })
      .join("") + "\x1b[39m"
  )
}

export const brand = (s: string) => rgb(BRAND_MID, s)

export function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
}

export function columns(): number {
  return out.columns || 100
}

export function truncate(s: string, max: number): string {
  const single = s.replace(/\s*\n\s*/g, " ⏎ ")
  return single.length > max ? single.slice(0, Math.max(0, max - 1)) + "…" : single
}

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

class Spinner {
  private timer?: ReturnType<typeof setInterval>
  private frame = 0
  private label = ""
  private started = 0
  private visible = false

  get active() {
    return this.timer !== undefined
  }

  start(label: string) {
    this.label = label
    if (!isTTY) return
    if (!this.timer) {
      this.started = Date.now()
      out.write("\x1b[?25l")
      this.timer = setInterval(() => this.draw(), 80)
    }
    this.draw()
  }

  set(label: string) {
    this.label = label
    if (this.timer) this.draw()
  }

  private draw() {
    this.frame = (this.frame + 1) % FRAMES.length
    const secs = Math.floor((Date.now() - this.started) / 1000)
    const hint = c.dim(` (${secs}s · esc to stop)`)
    const label = truncate(this.label, Math.max(10, columns() - 30))
    out.write(`\r\x1b[2K${brand(FRAMES[this.frame]!)} ${label}${hint}`)
    this.visible = true
  }

  clear() {
    if (this.visible) {
      out.write("\r\x1b[2K")
      this.visible = false
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.clear()
    if (isTTY) out.write("\x1b[?25h")
  }
}

export const spinner = new Spinner()

let held: string[] | null = null

export function hold() {
  held ??= []
}

export function release() {
  const lines = held ?? []
  held = null
  for (const line of lines) println(line)
}

export function println(s = "") {
  if (held) {
    held.push(s)
    return
  }
  const wasActive = spinner.active
  spinner.clear()
  out.write(s + "\n")
  if (wasActive) spinner.set(spinnerLabel())
}

let currentLabel = ""
export function setSpinner(label: string) {
  currentLabel = label
  if (spinner.active) spinner.set(label)
  else spinner.start(label)
}
function spinnerLabel() {
  return currentLabel
}

export function stopSpinner() {
  spinner.stop()
}

export function relTime(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n)
}
