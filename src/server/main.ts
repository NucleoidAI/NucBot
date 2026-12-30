import { existsSync, readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { CONFIG_DIR, Engine, PROVIDER_KEYS, ROOT } from "../engine.ts"
import { GitHubAccount } from "../github/account.ts"
import { startGranola } from "../granola/mcp.ts"
import { startSlackTools } from "../slack/tools.ts"
import { TIMEZONE } from "../slack/schedule.ts"
import { SLACK_AGENTS, SlackBot } from "../slack/bot.ts"
import { startAdmin, type ApplyResult } from "./admin.ts"
import { coderEnv } from "./coder.ts"
import { CardPickup } from "./pickup.ts"
import { Land, parseLandTargets } from "./land.ts"
import { DefinitionStore } from "./definitions.ts"
import { History } from "./history.ts"
import { missingLinearTools } from "../core/linear.ts"
import { linearTools } from "./linear.ts"
import { RepoCache } from "./repos.ts"
import { Store } from "./store.ts"
import { linearUsers, Team } from "./team.ts"
import { Hooks } from "../hooks/service.ts"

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
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  }
  for (const key of [...PROVIDER_KEYS, "OPENROUTER_BASE_URL", "TZ", "TMPDIR", "NODE_OPTIONS"]) if (process.env[key]) env[key] = process.env[key]
  if (!PROVIDER_KEYS.some((key) => env[key])) throw new Error(`Set ${PROVIDER_KEYS.join(" or ")} in .env`)
  return env
}

const WORK_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000
const WORK_PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000

async function main() {
  loadDotenv(path.join(ROOT, ".env"))
  const botToken = required("SLACK_BOT_TOKEN")
  const appToken = required("SLACK_APP_TOKEN")
  const env = agentEnv()
  parseModel(process.env.NUCBOT_MODEL)
  const dataDir = process.env.NUCBOT_DATA_DIR ?? path.join(os.homedir(), ".nucbot-server")
  const workspaces = path.join(dataDir, "workspaces")
  const work = path.join(dataDir, "work")
  const uid = optionalNumber("NUCBOT_AGENT_UID")
  const gid = optionalNumber("NUCBOT_AGENT_GID")

  const github = new GitHubAccount()
  try {
    const login = await github.login()
    if (login) console.log(`GitHub account: ${login}`)
    else console.warn("Not logged in to GitHub (gh auth login, or GH_TOKEN in .env): only public repositories can be read")
  } catch (err) {
    console.warn(`Could not check the GitHub account: ${err instanceof Error ? err.message : err}`)
  }
  if (github.owners.length) console.log(`Repositories limited to: ${github.owners.join(", ")}`)
  else console.warn("NUCBOT_GITHUB_OWNERS not set: any repository NucBot can reach may be used")

  const repos = new RepoCache(workspaces, github, work, uid !== undefined && gid !== undefined ? { uid, gid } : undefined)
  await repos.scratch()
  await mkdir(work, { recursive: true })

  const definitions = new DefinitionStore(CONFIG_DIR, path.join(dataDir, "engine"), SLACK_AGENTS)
  definitions.build()

  if (process.env.LINEAR_API_KEY)
    void Promise.all([definitions.read(), linearTools()])
      .then(([defs, tools]) => {
        if (!tools.length) return console.warn("Linear: its MCP server lists no tools, so agents cannot use Linear")
        for (const { agent, names } of missingLinearTools(defs.agents, tools))
          console.warn(`Linear: ${agent} is allowed tools that Linear does not have: ${names.join(", ")}. Update its Linear tools in engine/agent or the admin UI`)
      })
      .catch((err: unknown) => console.warn(`Linear: could not check the agents' tools: ${err instanceof Error ? err.message : err}`))

  const granola = startGranola()
  if (granola)
    await granola.tools
      .currentScope()
      .then((scope) => console.log(`Granola: agents may read meetings in ${scope.folders.map((f) => f.name).join(", ")}`))
      .catch((err: unknown) => console.warn(`Granola: ${err instanceof Error ? err.message : err}`))
  const mcp = granola ? { url: granola.url, token: granola.token } : undefined

  const slackTools = startSlackTools(botToken, TIMEZONE)
  const slackMcp = slackTools ? { url: slackTools.url, token: slackTools.token } : undefined

  const engine = new Engine(workspaces, { env, uid, gid, configDir: definitions.liveDir, granola: mcp, slack: slackMcp })
  await engine.start()

  let coderEngine: Engine | undefined
  const forCoder = await coderEnv(env, github)
  if (forCoder) {
    coderEngine = new Engine(work, { env: forCoder, uid, gid, configDir: definitions.liveDir, granola: mcp })
    await coderEngine.start()
    console.log(`Coder can push and open pull requests as ${forCoder.GIT_AUTHOR_NAME ?? "the GitHub account"} · work copies at ${work}`)
  } else console.warn("No GitHub login: the coder cannot push or open pull requests")

  const prune = () =>
    repos
      .pruneWork(WORK_MAX_AGE_MS)
      .then((n) => n && console.log(`Removed ${n} work copies unused for 14 days`))
      .catch((err: unknown) => console.warn(`Could not prune work copies: ${err instanceof Error ? err.message : err}`))
  void prune()
  const pruneTimer = setInterval(prune, WORK_PRUNE_INTERVAL_MS)

  const history = new History(path.join(dataDir, "history.db"))
  const team = new Team(path.join(dataDir, "team.json"))

  const bot = new SlackBot({
    botToken,
    appToken,
    engine,
    coderEngine,
    repos,
    store: new Store(path.join(dataDir, "state.json")),
    history,
    team,
    agent: process.env.NUCBOT_SLACK_AGENT ?? "nucbot-manager",
    coderRepos: (process.env.NUCBOT_CODER_REPOS ?? "")
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean),
    coderChannel: process.env.NUCBOT_CODER_CHANNEL || undefined,
    linearKey: process.env.LINEAR_API_KEY || undefined,
    land: new Land(parseLandTargets(process.env.NUCBOT_LAND_WORKFLOWS), () => github.token()),
    deployedHas: async (sha) =>
      /^[0-9a-f]{7,40}$/.test(sha) && (await Bun.$`git -C ${ROOT} merge-base --is-ancestor ${sha} HEAD`.nothrow().quiet()).exitCode === 0,
    cardThread: (id, search): Promise<{ ts: string } | undefined> =>
      process.env.NUCBOT_CODER_CHANNEL ? hooks.threadIn(process.env.NUCBOT_CODER_CHANNEL, id, search) : Promise.resolve(undefined),
    claimThread: (id, channel, ts) => hooks.claimThread(channel, id, ts),
    feedbackChannel: process.env.NUCBOT_FEEDBACK_CHANNEL || undefined,
    feedbackRepo: process.env.NUCBOT_FEEDBACK_REPO || undefined,
    feedbackTeam: process.env.NUCBOT_FEEDBACK_TEAM || undefined,
    feedbackLabel: process.env.NUCBOT_FEEDBACK_LABEL || undefined,
  })
  await bot.start()

  const hookAgents = [SLACK_AGENTS.mentor!, SLACK_AGENTS.docs!]
  const hooks: Hooks = new Hooks({ file: path.join(dataDir, "hooks.json"), bot, github, team, agents: hookAgents, onEvent: (event) => bot.githubEvent(event),
    fix: coderEngine && process.env.NUCBOT_CODER_CHANNEL && process.env.LINEAR_API_KEY && process.env.NUCBOT_AUTO_FIX !== "false" ? (request) => bot.fixPullRequest(request) : undefined,
  })
  bot.watchChannels((channel, message) => hooks.observe(channel, message))
  hooks.start()

  const linearKey = process.env.LINEAR_API_KEY
  const coderChannel = process.env.NUCBOT_CODER_CHANNEL
  const pickup =
    linearKey && coderEngine && coderChannel
      ? new CardPickup({
          key: linearKey,
          file: path.join(dataDir, "pickup.json"),
          start: (card) => bot.startCard(card),
        })
      : undefined
  pickup?.start()
  if (!pickup) console.log("Card pickup is off: it needs LINEAR_API_KEY, a GitHub login for the coder and NUCBOT_CODER_CHANNEL")

  let pendingApply = false
  let applyTimer: ReturnType<typeof setInterval> | undefined
  const reloadEngines = () => Promise.all([engine.reload(), coderEngine?.reload()])
  const apply = async (): Promise<ApplyResult> => {
    if (!bot.runningRuns().length) {
      await reloadEngines()
      pendingApply = false
      return "now"
    }
    pendingApply = true
    applyTimer ??= setInterval(() => {
      if (bot.runningRuns().length) return
      clearInterval(applyTimer)
      applyTimer = undefined
      reloadEngines()
        .then(() => {
          pendingApply = false
          console.log("Applied the agent changes made in the admin UI")
        })
        .catch((err: unknown) => console.warn(`Could not apply agent changes: ${err instanceof Error ? err.message : err}`))
    }, 2000)
    return "queued"
  }

  const adminToken = process.env.NUCBOT_ADMIN_TOKEN
  let admin: ReturnType<typeof startAdmin> | undefined
  if (adminToken && adminToken.length >= 24) {
    admin = startAdmin({
      bot,
      history,
      definitions,
      apply,
      pendingApply: () => pendingApply,
      linearTools: () => linearTools(),
      granola: granola !== undefined,
      slackTools: slackTools !== undefined,
      models: () => engine.models(),
      team,
      linearUsers: () => linearUsers(),
      hooks,
      hookAgents,
      token: adminToken,
      host: process.env.NUCBOT_ADMIN_HOST || "127.0.0.1",
      port: Number(process.env.NUCBOT_ADMIN_PORT || 8787),
    })
    console.log(`Admin UI at ${admin.url}`)
  } else if (adminToken) console.warn("NUCBOT_ADMIN_TOKEN is shorter than 24 characters: admin UI not started")
  else console.log("NUCBOT_ADMIN_TOKEN not set: admin UI not started")
  console.log(`NucBot connected to Slack · workspaces at ${workspaces}`)

  const shutdown = async () => {
    clearInterval(pruneTimer)
    clearInterval(applyTimer)
    admin?.stop()
    hooks.stop()
    pickup?.stop()
    await bot.stop().catch(() => {})
    engine.stop()
    coderEngine?.stop()
    history.close()
    granola?.stop()
    slackTools?.stop()
    process.exit(0)
  }
  process.on("SIGTERM", shutdown)
  process.on("SIGINT", shutdown)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
