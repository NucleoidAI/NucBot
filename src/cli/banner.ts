import { execFileSync } from "node:child_process"
import os from "node:os"
import { brand, c, colorLevel, gradient, println, stripAnsi, truncate, columns } from "./term.ts"

type BannerInfo = { cwd: string; modelLabel: string; options: { version: string; autoApprove: boolean } }

function gitBranch(cwd: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim()
  } catch {
    return ""
  }
}

const visible = (s: string) => Bun.stringWidth(stripAnsi(s))

export function printBanner(app: BannerInfo) {
  const home = os.homedir()
  const dir = app.cwd.startsWith(home) ? "~" + app.cwd.slice(home.length) : app.cwd
  const branch = gitBranch(app.cwd)
  const width = columns()
  const textWidth = Math.max(20, width - 6)
  const label = (s: string) => c.dim(s.padEnd(7))
  const branchW = branch ? branch.length + 3 : 0
  const body = [
    `${brand("✻")} ${c.bold(gradient("NucBot"))} ${c.dim(`v${app.options.version}`)}`,
    "",
    `${label("model")}${brand(truncate(app.modelLabel, textWidth - 7))}`,
    `${label("dir")}${truncate(dir, Math.max(10, textWidth - 7 - branchW))}${branch ? c.dim(` (${branch})`) : ""}`,
    "",
    app.options.autoApprove
      ? c.yellow(truncate("auto-approve on: edits and commands run without asking", textWidth))
      : c.dim(truncate("/help commands · @ attach file · esc stops", textWidth)),
  ]
  if (!colorLevel) {
    println()
    for (const line of body) if (stripAnsi(line).trim()) println(stripAnsi(`  ${line}`))
    println()
    return
  }
  const inner = Math.min(width - 6, Math.max(...body.map(visible)))
  const border = (s: string) => brand(s)
  println(border(`╭${"─".repeat(inner + 4)}╮`))
  for (const line of ["", ...body, ""]) {
    const pad = Math.max(0, inner - visible(line))
    println(`${border("│")}  ${line}${" ".repeat(pad)}  ${border("│")}`)
  }
  println(border(`╰${"─".repeat(inner + 4)}╯`))
}
