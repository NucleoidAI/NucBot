#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { parseArgs } from "node:util"
import { App } from "./app.ts"
import { releaseInput } from "./input.ts"
import { printBanner } from "./banner.ts"
import { defaultModel, Engine, EngineNotFound, ROOT } from "../engine.ts"
import { brand, c, gradient, println, setSpinner, stopSpinner } from "./term.ts"

const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string }

function loadDotenv(file: string) {
  if (!existsSync(file)) return
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (match && process.env[match[1]!] === undefined) process.env[match[1]!] = match[2]!.replace(/^(['"])(.*)\1$/, "$2")
  }
}

const USAGE = `${c.bold(gradient("NucBot"))} ${c.dim(`v${pkg.version}`)}
An AI coding agent that works in your terminal.

${c.bold("Usage")}
  nucbot                             start an interactive session in this directory
  nucbot "fix the failing test"      run a single task and exit
  git diff | nucbot "review this"    read input from stdin
  nucbot sync [options]              GitHub → GitLab commit sync server (see below)

${c.bold("Options")}
  -m, --model <provider/model>   model to use (default: $NUCBOT_MODEL or ${defaultModel()})
  -c, --continue                 continue the last conversation in this directory
  -s, --session <id>             open a specific conversation
  -y, --yes                      run edits and commands without asking
      --thinking                 show the model's reasoning
      --agent <name>             agent to use (default: nucbot)
  -h, --help                     show this help
  -v, --version                  show the version

${c.bold("Environment")}
  OPENCODE_API_KEY               OpenCode Go key (the default provider)
  OPENROUTER_API_KEY             OpenRouter API key
  NUCBOT_MODEL                   default model, e.g. ${defaultModel()}
  NUCBOT_AGENT                   agent to use
  NUCBOT_SERVER_URL              connect to a running server instead of starting one
  NUCBOT_ENGINE_BIN              path to the agent server executable

${c.bold("Sync")}
  Listens for GitHub push webhooks and cherry-picks each new commit onto GitLab,
  keeping the commit message and using the local git identity as author.
  nucbot sync --setup                print webhook setup instructions
  -c, --config <file>            repositories as JSON (source, target, branch, secret, ...)
  -p, --port <port>              HTTP port (default: 3002)
  -b, --branch <name>            branch to sync (default: main)
  -s, --secret <value>           GitHub webhook secret (or SYNC_WEBHOOK_SECRET)
      --github-url <url>         source GitHub repository (or SYNC_GITHUB_URL)
      --gitlab-url <url>         target GitLab repository (or SYNC_GITLAB_URL)
      --work-dir <path>          local clone path (default: .nucbot/sync-repo)
      --author-name <name>       committer name on GitLab (or SYNC_AUTHOR_NAME)
      --author-email <email>     committer email on GitLab (or SYNC_AUTHOR_EMAIL)`

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        model: { type: "string", short: "m" },
        continue: { type: "boolean", short: "c" },
        session: { type: "string", short: "s" },
        yes: { type: "boolean", short: "y" },
        thinking: { type: "boolean" },
        agent: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    })
  } catch (err) {
    console.error(c.red((err as Error).message))
    console.error(c.dim("Run `nucbot --help` for usage."))
    process.exit(2)
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return ""
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString("utf8").trim()
}

export async function main() {
  loadDotenv(path.join(ROOT, ".env"))
  const { values, positionals } = parse()
  if (values.help) {
    console.log(USAGE)
    return 0
  }
  if (values.version) {
    console.log(pkg.version)
    return 0
  }

  const cwd = process.cwd()
  const piped = await readStdin()
  const promptArg = positionals.join(" ").trim()
  const task = [promptArg, piped && `\n\`\`\`\n${piped}\n\`\`\``].filter(Boolean).join("\n").trim()
  const oneShot = Boolean(task)

  const engine = new Engine(cwd)
  const cleanup = () => engine.stop()
  process.on("exit", cleanup)
  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      stopSpinner()
      cleanup()
      process.exit(130)
    })
  }

  setSpinner("Starting…")
  let app: App
  try {
    await engine.start(process.env.NUCBOT_SERVER_URL)
    app = new App(engine, cwd, {
      model: values.model ?? process.env.NUCBOT_MODEL,
      agent: values.agent ?? process.env.NUCBOT_AGENT ?? "nucbot",
      autoApprove: Boolean(values.yes),
      thinking: Boolean(values.thinking),
      version: pkg.version,
    })
    let resumed = false
    if (values.session) {
      resumed = await app.resume(values.session)
      if (!resumed) throw new Error(`No conversation with id ${values.session}`)
    } else if (values.continue) {
      resumed = await app.continueLast()
    }
    if (!resumed) await app.newSession()
    stopSpinner()
    if (oneShot) {
      const turn = await app.send(task)
      return turn.error ? 1 : turn.aborted ? 130 : 0
    }
    if (process.stdout.isTTY) process.stdout.write("\x1b[H\x1b[2J\x1b[3J")
    printBanner(app)
    if (resumed) await app.printRecap()
    await app.repl()
    return 0
  } catch (err) {
    stopSpinner()
    if (err instanceof EngineNotFound) {
      println(c.red(`Could not start the NucBot server (${err.message}).`))
      println(`Reinstall nucbot with ${brand("bun install")}, or set NUCBOT_ENGINE_BIN.`)
      return 1
    }
    println(c.red((err as Error).message))
    return 1
  } finally {
    releaseInput()
    cleanup()
  }
}

if (process.argv[2] === "sync") {
  const { default: sync } = await import("../sync/index.ts")
  await sync(process.argv.slice(3))
} else {
  process.exit(await main())
}
