const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function linearAction(tool: string): string {
  return tool
    .replace(/^linear_/, "")
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
}

function names(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(names)
  if (value && typeof value === "object") return names((value as Record<string, unknown>).id)
  return typeof value === "string" && value.trim() && !UUID.test(value.trim()) ? [value.trim()] : []
}

export function linearSubject(input: Record<string, unknown>): string {
  for (const key of ["issue", "issues", "entities", "document", "project", "queries", "query", "title", "name"]) {
    const found = names(input[key])
    if (found.length) return found.join(", ").replace(/\s+/g, " ").slice(0, 80)
  }
  return ""
}

export function missingLinearTools(agents: { id: string; linear: { rules: [string, string][] } }[], tools: { name: string }[]): { agent: string; names: string[] }[] {
  const matches = (rule: string) => {
    const pattern = new RegExp(`^${rule.split("*").map((part) => part.replace(/[^A-Za-z0-9_]/g, "\\$&")).join(".*")}$`)
    return tools.some((t) => pattern.test(t.name))
  }
  return agents
    .map((a) => ({ agent: a.id, names: a.linear.rules.filter(([rule, action]) => action === "allow" && !matches(rule)).map(([rule]) => rule) }))
    .filter((a) => a.names.length)
}
