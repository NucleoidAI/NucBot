import { existsSync, readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Engine, ROOT } from "../engine.ts"
import { GitHubApp } from "../github/app.ts"
import { SlackBot } from "../slack/bot.ts"
import { RepoCache } from "./repos.ts"
import { Store } from "./store.ts"

function loadDotenv(file: string) {
  if (!existsSync(file)) return
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (match && process.env[match[1]!] === undefined) process.env[match[1]!] = match[2]!.replace(/^(['"])(.*)\1$/, "$2")
  }
}

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

function optionalNumber(name: string): number | undefined {
  const value = process.env[name]
  return value ? Number(value) : undefined
}

function parseModel(value: string | undefined) {
  if (!value) return undefined
  const i = value.indexOf("/")
  if (i <= 0) throw new Error(`NUCBOT_MODEL "${value}" must be provider/model`)
  return { providerID: value.slice(0, i), modelID: value.slice(i + 1) }
}

function agentEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.NUCBOT_AGENT_HOME ?? process.env.HOME ?? os.homedir(),
    LANG: process.env.LANG ?? "C.UTF-8",
    OPENROUTER_API_KEY: required("OPENROUTER_API_KEY"),
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  }
  for (const key of ["OPENROUTER_BASE_URL", "TZ", "TMPDIR"]) if (process.env[key]) env[key] = process.env[key]
  return env
}

async function main() {
  loadDotenv(path.join(ROOT, ".env"))
  const botToken = required("SLACK_BOT_TOKEN")
  const appToken = required("SLACK_APP_TOKEN")
  const env = agentEnv()
  const model = parseModel(process.env.NUCBOT_MODEL)
  const dataDir = process.env.NUCBOT_DATA_DIR ?? path.join(os.homedir(), ".nucbot-server")
  const workspaces = path.join(dataDir, "workspaces")

  const github = new GitHubApp()
  if (!github.configured) console.warn("GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY not set: only public repositories can be read")
  if (github.owners.length) console.log(`Repositories limited to: ${github.owners.join(", ")}`)
  else console.warn("NUCBOT_GITHUB_OWNERS not set: any repository NucBot can reach may be used")
  if (github.configured && github.owners.length) {
    const stray = await github.installations().then(
      (list) => list.filter((i) => !github.allows(i.account)),
      (err: unknown) => {
        console.warn(`Could not list GitHub App installations: ${err instanceof Error ? err.message : err}`)
        return []
      },
    )
    for (const i of stray) console.warn(`GitHub App is installed on ${i.account} (installation ${i.id}), which is not in NUCBOT_GITHUB_OWNERS; it is ignored`)
  }

  const repos = new RepoCache(workspaces, github)
  await repos.scratch()

  const engine = new Engine(workspaces, {
    env,
    uid: optionalNumber("NUCBOT_AGENT_UID"),
    gid: optionalNumber("NUCBOT_AGENT_GID"),
  })
  await engine.start()

  const bot = new SlackBot({
    botToken,
    appToken,
    engine,
    repos,
    store: new Store(path.join(dataDir, "state.json")),
    agent: process.env.NUCBOT_SLACK_AGENT ?? "nucbot-readonly",
    model,
  })
  await bot.start()
  console.log(`NucBot connected to Slack · workspaces at ${workspaces}`)

  const shutdown = async () => {
    await bot.stop().catch(() => {})
    engine.stop()
    process.exit(0)
  }
  process.on("SIGTERM", shutdown)
  process.on("SIGINT", shutdown)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
