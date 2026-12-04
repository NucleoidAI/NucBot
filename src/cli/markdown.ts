import { brand, c, gradient } from "./term.ts"

function inline(text: string): string {
  const codes: string[] = []
  let s = text.replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(brand(code))
    return `\u0000${codes.length - 1}\u0000`
  })
  s = s
    .replace(/\*\*([^*]+)\*\*/g, (_, t: string) => c.bold(t))
    .replace(/__([^_]+)__/g, (_, t: string) => c.bold(t))
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\*)/g, (_, pre: string, t: string) => pre + c.italic(t))
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label: string, url: string) => `${c.underline(label)} ${c.dim(`(${url})`)}`)
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[Number(i)]!)
}

export class MarkdownLines {
  private inCode = false

  render(line: string): string {
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/)
    if (fence) {
      this.inCode = !this.inCode
      return c.dim(this.inCode ? `╭─ ${fence[2] || "code"}` : "╰─")
    }
    if (this.inCode) return `${c.dim("│")} ${line}`
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) return heading[1]!.length === 1 ? c.bold(gradient(heading[2]!)) : c.bold(inline(heading[2]!))
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return c.dim("─".repeat(40))
    const bullet = line.match(/^(\s*)[-*+]\s+(\[[ xX]\]\s+)?(.*)$/)
    if (bullet) {
      const box = bullet[2] ? (/x/i.test(bullet[2]) ? c.green("☑ ") : "☐ ") : ""
      return `${bullet[1]}${brand("•")} ${box}${inline(bullet[3]!)}`
    }
    const quote = line.match(/^\s*>\s?(.*)$/)
    if (quote) return `${c.dim("▎")} ${c.italic(inline(quote[1]!))}`
    return inline(line)
  }

  reset() {
    this.inCode = false
  }
}
