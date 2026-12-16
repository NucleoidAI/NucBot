import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { GitHubAccount } from "../github/account.ts"
import { RepoCache } from "./repos.ts"

test("cachedRepos lists the cloned repositories and skips scratch and non-repositories", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "nucbot-repos-"))
  try {
    mkdirSync(path.join(root, "nucleoidai", "nuc", ".git"), { recursive: true })
    mkdirSync(path.join(root, "canmingir", "link", ".git"), { recursive: true })
    mkdirSync(path.join(root, "canmingir", "half-cloned"), { recursive: true })
    mkdirSync(path.join(root, "_scratch", "x", ".git"), { recursive: true })
    const cache = new RepoCache(root, {} as GitHubAccount, path.join(root, "..", "work"))
    const found = (await cache.cachedRepos()).map((r) => `${r.owner}/${r.repo}`).sort()
    expect(found).toEqual(["canmingir/link", "nucleoidai/nuc"])
    expect(cache.cardsRoot).toBe(path.join(path.dirname(root), "cards"))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
