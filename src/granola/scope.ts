export type Folder = { id: string; name: string; parent_folder_id: string | null }
export type Scope = { roots: Folder[]; folders: Folder[]; allowed: Set<string> }

export function parseFolderList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
}

export function resolveScope(all: Folder[], wanted: string[]): Scope {
  if (!wanted.length) throw new Error("No Granola folders are set: list them in GRANOLA_FOLDERS")
  const byId = new Map(all.map((f) => [f.id, f]))
  const picked: Folder[] = []
  for (const w of wanted) {
    const hits = /^fol_/i.test(w) ? all.filter((f) => f.id === w) : all.filter((f) => f.name.trim().toLowerCase() === w.toLowerCase())
    if (!hits.length) throw new Error(`Granola folder "${w}" was not found, or the signed-in account cannot see it`)
    if (hits.length > 1) throw new Error(`More than one Granola folder is named "${w}": use its id instead (${hits.map((f) => f.id).join(", ")})`)
    if (!picked.some((f) => f.id === hits[0]!.id)) picked.push(hits[0]!)
  }
  const pickedIds = new Set(picked.map((f) => f.id))
  const under = (f: Folder, ids: Set<string>) => {
    const seen = new Set<string>()
    for (let p = f.parent_folder_id; p && !seen.has(p); p = byId.get(p)?.parent_folder_id ?? null) {
      if (ids.has(p)) return true
      seen.add(p)
    }
    return false
  }
  const roots = picked.filter((f) => !under(f, pickedIds))
  const allowed = new Set(all.filter((f) => pickedIds.has(f.id) || under(f, pickedIds)).map((f) => f.id))
  return { roots, folders: all.filter((f) => allowed.has(f.id)).sort((a, b) => a.name.localeCompare(b.name)), allowed }
}
