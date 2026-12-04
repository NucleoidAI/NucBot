<h1 align="center">NucBot</h1>

<p align="center">
  <a href="https://www.apache.org/licenses/LICENSE-2.0">
    <img src="https://img.shields.io/badge/Apache-2.0-yellow?style=for-the-badge&logo=apache" alt="License" />
  </a>
  <a href="https://www.npmjs.com/package/nucbot">
    <img src="https://img.shields.io/badge/NPM-red?style=for-the-badge&logo=npm" alt="NPM" />
  </a>
  <a href="https://discord.com/invite/eWXFCCuU5y">
    <img src="https://img.shields.io/badge/Discord-lightgrey?style=for-the-badge&logo=discord" alt="Discord" />
  </a>
</p>

![Banner](.github/media/banner.gif)

<p align="center">
  01010111 01101101 01011001 00111110
</p>

<br/>

## Installation

```bash
bun install -g nucbot
```

NucBot runs on [Bun](https://bun.com). The opencode agent server it uses is installed with it; nothing else to install.

Set your OpenRouter API key in the environment or in a `.env` file in the NucBot folder:

```bash
OPENROUTER_API_KEY=sk-or-...
```

## Terminal

```bash
nucbot                                       # interactive session in this directory
nucbot "run the tests and fix what fails"    # single task, exits when done
git diff | nucbot "review this change"       # input from stdin
nucbot -c                                    # continue the last conversation here
nucbot -m openrouter/<model>                 # another OpenRouter model
nucbot -y                                    # run edits and commands without asking
```

In an interactive session:

| Input                                         | What it does                                            |
| --------------------------------------------- | ------------------------------------------------------- |
| `@path/to/file.ts`                            | Attach a file to the message (Tab completes)            |
| `!git status`                                 | Run a shell command and share its output with the agent |
| `/help`                                       | List commands                                           |
| `/new`                                        | New conversation                                        |
| `/sessions`, `/resume <n>`                    | Earlier conversations                                   |
| `/model <provider/model>`, `/models [filter]` | Change or list models                                   |
| `/diff`                                       | Files changed in this conversation                      |
| `/compact`                                    | Summarize the conversation to free up context           |
| `/init`                                       | Analyze the project and write `AGENTS.md`               |
| `/auto`                                       | Toggle auto-approve                                     |
| `/thinking`                                   | Show or hide the model's reasoning                      |
| `esc` / `ctrl+c`                              | Stop the running task                                   |
| `ctrl+c` twice, `ctrl+d`, `/exit`             | Quit                                                    |

Edits are shown as a diff and need approval (`y` yes, `a` always, `n` no; anything else rejects the step and is passed to the agent as an instruction). Shell commands need approval except read-only ones such as `git status/diff/log`, `ls`, `cat`, `rg` and `grep`. `-y` or `/auto` approves everything; when not interactive, steps that need approval are rejected unless `-y` is set. The rules live in `engine/agent/nucbot.md`.

## Slack

Mention `@nucbot` in a channel or send it a direct message. It answers in a thread; keep writing in the thread to continue the same conversation.

| Message                                  | What it does                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| `@nucbot how does auth work in nuc/api?` | Answer about a repository named as `owner/repo` or a GitHub link           |
| `@nucbot repo owner/repo`                | Set the channel's default repository (`repo -` clears it, `repo` shows it) |
| `@nucbot stop`                           | Stop the work running in the thread                                        |
| `@nucbot help`                           | Help                                                                       |

For now Slack is read-only: NucBot reads, searches and explains code and git history, and does not change files or run builds. Branches and pull requests come next.

### Setup

1. **Slack app**: create an app from `deploy/slack-manifest.yml` at https://api.slack.com/apps, install it to the workspace, then copy the bot token (`xoxb-…`) and create an app-level token with `connections:write` (`xapp-…`). The app uses Socket Mode, so the server needs no public URL.
2. **GitHub App**: create a GitHub App with repository permissions _Contents: read_ and _Metadata: read_, no webhook for now. Make it **public** so it can be installed on other organizations and personal accounts; each owner installs it on the repositories NucBot may read. Download its private key.
3. **Environment**: copy `.env.example` to `.env` and fill it in. Set `NUCBOT_GITHUB_OWNERS` to the organizations and accounts NucBot may work on, e.g. `NUCBOT_GITHUB_OWNERS=org-one,org-two,your-username`. Put the private key on one line with `\n` for line breaks:
   ```bash
   awk 'NF {sub(/\r/, ""); printf "%s\\n", $0}' nucbot.private-key.pem
   ```
4. **Run on the VM**:
   ```bash
   docker compose up -d --build
   docker compose logs -f
   ```
   Without Docker: `bun run serve`.

Without GitHub App settings only public repositories can be read. With `NUCBOT_GITHUB_OWNERS` set, NucBot refuses repositories of any other owner, public ones included, and an installation of the App on any other account is ignored and reported in the log at startup.

### How it is isolated

- The service runs as root inside the container and holds the Slack tokens and the GitHub App key. The opencode agent server runs as a separate user (`agent`, uid 10001) with only `OPENROUTER_API_KEY` in its environment, so it cannot read the service's secrets.
- Repositories are cloned by the service with short-lived, read-only installation tokens passed in git's environment; the token is never stored in the clone. Clones are owned by root, so the agent can read but not write them.
- Repository settings (`opencode.json`, `.opencode/`) and machine-wide skills are ignored, so a repository cannot change the agent's permissions.
- The Slack agent (`engine/agent/nucbot-readonly.md`) cannot edit files, and may only run read-only `git`, `ls`, `rg`, `grep` and `wc` commands.

Anyone in the Slack workspace can ask about any repository the GitHub App is installed on within the allowed owners. Users from other organizations in shared (Slack Connect) channels are ignored. Set a spending limit on the OpenRouter key.

## Sync: GitHub → GitLab

Listens for GitHub push webhooks and cherry-picks each new commit onto GitLab, keeping the commit message and using the local git identity as author.

```bash
nucbot sync --setup                          # webhook setup instructions
nucbot sync --config repos.json              # several repositories from a JSON file
nucbot sync --github-url https://github.com/org/repo.git --gitlab-url https://oauth2:TOKEN@gitlab.com/org/repo.git
```

Options and environment variables (`SYNC_GITHUB_URL`, `SYNC_GITLAB_URL`, `SYNC_WEBHOOK_SECRET`, `SYNC_AUTHOR_NAME`, `SYNC_AUTHOR_EMAIL`) are listed in `nucbot --help`.

## Layout

```
src/cli/      terminal interface (entry point src/cli/index.ts)
src/slack/    Slack bot (Bolt, Socket Mode)
src/server/   Slack service entry point, repository cache, thread state
src/github/   GitHub App installation tokens
src/core/     interface-independent turn runner
src/sync/     GitHub → GitLab sync
src/engine.ts starts the bundled opencode server and listens to its events
engine/       opencode configuration: config.json, agents
deploy/       Slack app manifest
```

## Environment

| Variable                                                                     | Description                                                                                 |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `OPENROUTER_API_KEY`                                                         | OpenRouter API key (required)                                                               |
| `NUCBOT_MODEL`                                                               | Default model (`provider/model`); otherwise `engine/config.json`                            |
| `NUCBOT_AGENT`                                                               | Terminal agent (default `nucbot`)                                                           |
| `NUCBOT_SERVER_URL`                                                          | Terminal: connect to a running opencode server instead of starting one                      |
| `NUCBOT_ENGINE_BIN`                                                          | Path to the opencode executable                                                             |
| `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`                                         | Slack bot and app-level tokens                                                              |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (or `GITHUB_APP_PRIVATE_KEY_PATH`) | GitHub App credentials                                                                      |
| `NUCBOT_GITHUB_OWNERS`                                                       | Comma-separated organizations and users whose repositories NucBot may use; empty allows any |
| `NUCBOT_DATA_DIR`                                                            | Clones and thread state (container: `/data`)                                                |
| `NUCBOT_SLACK_AGENT`                                                         | Slack agent (default `nucbot-readonly`)                                                     |
| `NUCBOT_AGENT_UID`, `NUCBOT_AGENT_GID`, `NUCBOT_AGENT_HOME`                  | User the agent server runs as (set in the container)                                        |

## Development

```bash
bun install
bun run dev                 # run the terminal agent from source
bun run serve               # run the Slack service from source
bun run lint                # type-check
```

## License

This project is licensed under the Apache License 2.0 — see the [LICENSE](LICENSE) file for details.
