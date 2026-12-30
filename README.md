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

NucBot uses an [OpenCode Go](https://opencode.ai/docs/go/) subscription. Create an API key at https://opencode.ai/auth and set it in the environment or in a `.env` file in the NucBot folder:

```bash
OPENCODE_API_KEY=...
```

The default model is `opencode-go/kimi-k3.1-pro` (`opencode-go/deepseek-v4.1-flash` for titles). Choose another with `NUCBOT_MODEL` (and `NUCBOT_SMALL_MODEL`); `/models` lists what the subscription offers. An agent can have a model of its own, set with `model:` in its file in `engine/agent/` or on its page in the admin UI, which lists only the models the server's keys can reach; agents without one use the default. The same key also reaches the pay-as-you-go OpenCode Zen models, such as `NUCBOT_MODEL=opencode/claude-sonnet-5-5`, which are billed from the account's balance. With only `OPENROUTER_API_KEY` set, NucBot uses OpenRouter and `openrouter/anthropic/claude-sonnet-5.5` instead.

## Terminal

```bash
nucbot                                       # interactive session in this directory
nucbot "run the tests and fix what fails"    # single task, exits when done
git diff | nucbot "review this change"       # input from stdin
nucbot -c                                    # continue the last conversation here
nucbot -m opencode-go/<model>                # another model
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

In Slack NucBot works through three agents:

| Agent     | File                             | What it does                                                          |
| --------- | -------------------------------- | --------------------------------------------------------------------- |
| `mentor`  | `engine/agent/nucbot-manager.md` | Linear: finds stuck cards and idle people, creates and updates issues |
| `coder`   | `engine/agent/nucbot-coder.md`   | Changes code for a Linear card, pushes its branch, opens the PR       |
| `docs`    | `engine/agent/nucbot-docs.md`    | Writes technical and product documents in Linear                      |

| Message                                         | What it does                                                                                              |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `@nucbot <message>`                             | The channel's default agent answers; the thread stays with that agent                                     |
| `@nucbot coder <message>`                       | Talk to one agent directly (`mentor`, `coder`, `docs`); the thread stays with it                         |
| `@nucbot agent coder`                           | Set the channel's default agent (`agent -` resets it, `agent` shows it); anyone can                       |
| `@nucbot /stale`                                | Run a command from `engine/command/`; a command can pick its own agent                                    |
| `/nucbot stale`, `/nucbot docs …`              | The same from Slack's slash command, in DMs too; it starts a new thread with the answer                   |
| `/standup`, `/bug …`, `/schedule …`            | Each command as its own slash command, listed with its description when you type `/`: `/standup`, `/summarize`, `/stale`, `/idle`, `/bug`, `/feature`, `/ask`, `/doc`, `/product-doc`, `/release-notes`, `/doc-update` and `/schedule`. They are declared in `deploy/slack-manifest.yml`; reinstall the Slack app after changing them. Slack does not run slash commands in threads, so use `@nucbot` there |
| Side panel (Slack's agents view)                 | Open NucBot from Slack's top bar or next to a channel. Each chat is its own thread, named after its first message; it offers starter prompts, shows Slack's "is thinking…" status while it works, and knows the channel it was opened beside ("this channel" means it, and that channel's default repository is used). Needs the `assistant:write` scope and the `assistant_thread_started` and `assistant_thread_context_changed` events (in `deploy/slack-manifest.yml`; reinstall the Slack app after adding them) |
| Message shortcuts (a message's ⋯ menu)          | *Save as bug* and *Save as feature request* open a form filled with the message and file the card from its thread; *Summarize thread* and *Ask NucBot* answer in your DMs (NucBot cannot read DMs, so it cannot summarize one) |
| Global shortcuts (⚡ or the search bar)          | *Report a bug* opens a bug form and answers in your DMs; *Schedule a message* picks a channel, days, a time and optional people instead of `schedule add`; *Deploy to land* picks a repository and a branch |
| Buttons                                          | *Stop* on the progress message; *Retry* after a failed or stopped run; *Open in Linear* and *Deploy to land* in a card's thread; after `/stale` and `/idle`, each card gets *Assign to me*, *Move to In Progress* and *Give to NucBot* (assigns it to NucBot's Linear user and starts it, so the coder picks it up within a minute). *Assign to me* needs your Slack user linked on the admin's Team page |
| Approvals                                        | A tool rule set to `ask` on the admin's Agents page posts *Allow once*, *Always allow here* and *Deny* in the thread instead of being refused. The person who started the run answers; for runs nobody started (a card, a hook) anyone who may use the agent does. Unanswered after 20 minutes, or when the run ends, it is denied |
| `@nucbot commands`                              | List the commands                                                                                         |
| `@nucbot schedule add hafta içi 09:00 /standup` | Run a message on a schedule in this channel or DM; `→ @ayse @mehmet` sends it to each person's DM instead |
| `@nucbot schedule`, `@nucbot schedule rm 3`     | List this channel's schedules, remove one                                                                 |
| `@nucbot how does auth work in nuc/api?`        | Pick a repository by naming it as `owner/repo` or a GitHub link                                           |
| `@nucbot repo owner/repo`                       | Set the channel's default repository (`repo -` clears it, `repo` shows it)                                |
| `@nucbot stop`                                  | Stop the work running in the thread                                                                       |
| `@nucbot help`                                  | Help                                                                                                      |

Without a channel setting the default agent is `mentor` (`NUCBOT_SLACK_AGENT` changes it). `mentor` was called `manager` before, and `@nucbot manager …` still reaches it; its files and settings keep the id `nucbot-manager`. The `nucbot` agent is for the terminal only.

Schedules run any message or command at set times: `hafta içi 09:00`, `her gün 18:30`, `pazartesi, perşembe 14:00`, `hafta sonu 10:00`, `her saat`, or a cron expression in quotes (`"0 9 * * 1-5"`), in `NUCBOT_TZ` (default `Europe/Istanbul`). When it runs, NucBot posts the message and answers in its thread, with the agent and repository resolved when the schedule was added. A schedule may run at most every 15 minutes, and the `coder` cannot be scheduled. Anyone can add schedules, and remove them in the channel they run in. Runs missed while the service is down are skipped.

`coder` starts only from Linear and talks only in its own thread. When a card is assigned to NucBot and in progress (see below), the coder works on it in the card's thread in `NUCBOT_CODER_CHANNEL`, and people talk to it there: every message in that thread goes to the coder unless it names another agent. Asked anywhere else, `coder` answers how to start it instead. `mentor` and `docs` can be talked to anywhere. For a card the coder works in `$NUCBOT_DATA_DIR/cards/<card>`, one set of work copies per card. In those copies it creates the card's branch, commits, pushes the branch and opens the pull requests with `gh`, as NucBot's GitHub account. Copies unused for 14 days are removed.

When a Linear card is assigned to NucBot and in an In Progress status (Linear type `started`), the service starts the coder on it within a minute in the card's thread in `NUCBOT_CODER_CHANNEL` (the team's dev channel): the thread of the card's message there. When there is none yet, it waits up to two minutes for Linear's own post about the card, then opens a thread of its own. `mentor` hands work over this way: asking it to fix a card assigns the card to NucBot, moves it to In Progress and, when the conversation named the repository, writes `Repository: owner/repo` into the card. The card's work copies hold each team repository: those in `NUCBOT_CODER_REPOS`, or else every repository NucBot has cloned, plus any the card names. The coder decides from the card which ones to change and opens one pull request per repository, with the same branch name. A card starts the coder once each time it enters this state: to run it again, move the card out of In Progress and back. The first check after an upgrade starts only cards that went in progress in the last 24 hours. What has started is kept in `$NUCBOT_DATA_DIR/pickup.json`. Without `NUCBOT_CODER_CHANNEL` this is off, and the coder does not start at all.

In a card's thread, `@nucbot land` deploys the card's branch to the land environment: NucBot finds the card's branch (`gre-123-…`) in the repositories of `NUCBOT_LAND_WORKFLOWS` and runs that repository's workflow on it with `environment: land`, then writes the run's link and its result in the thread. It refuses a branch that changes anything under `.github/`, because the workflow would run that branch's version with the repository's secrets, and a card with more than one branch. When the workflow succeeds and the target names its Docker image, NucBot waits for DockMon's "Container Update" message about that image in any channel it is in (invite it to the channel DockMon posts to), then tells the person who asked, in the thread, whether the branch is live on land; after 30 minutes without one it says so. Land is shared: the branch replaces what is there until the next deploy from `main`. Anyone who may use the coder may run it.

Any branch can be deployed the same way, card or not: `@nucbot land <branch>` finds the repository of `NUCBOT_LAND_WORKFLOWS` that has it (name the repository when several do: `@nucbot land centaurai logic-add-node`, or `owner/repo:branch`), and `/land [repo] branch` does the same as a slash command. `/land` alone, or the *Deploy to land* shortcut in ⚡, opens a form with the repositories to pick from. The same checks apply: a branch that changes `.github/` is refused.

NucBot can improve itself from a feedback channel (`NUCBOT_FEEDBACK_CHANNEL`, which NucBot joins at start). Every top-level message there that does not start with `#feature` is a suggestion for NucBot. When anyone gives a suggestion a 👍, or an emoji named ok or nice (`:ok_hand:`, `:ok:`, `:nice:`, a custom `:very-nice:`), the mentor writes it up with the person who suggested it, in the suggestion's thread and in their language: it asks up to three questions when something is unclear, then shows a draft card in English with a *Create the card* button. Only the person who suggested it can press it, or say in the thread that the draft is fine; any other answer of theirs there changes the draft (others can join in with `@nucbot`). The card gets the `NucBot Feature` label (made the first time; `NUCBOT_FEEDBACK_LABEL` changes the name) and `Repository: NucleoidAI/NucBot` (`NUCBOT_FEEDBACK_REPO`), is assigned to NucBot and moved to In Progress, so the coder picks it up like any other card, in its thread in the dev channel. When its pull request is merged and NucBot runs it (after the next deploy, or a few minutes later with auto update), NucBot comes back to the suggestion's thread with a short, playful note that the feature is live. Each suggestion is written up once. A message that starts with `#feature` is a product feature request instead: it runs `/feature` in its thread. Messages that mention NucBot, replies, and bots' messages are neither. It needs the `reactions:read` scope and the `reaction_added` event (in `deploy/slack-manifest.yml`; reinstall the Slack app after adding them), the coder set up as above, and a GitHub login so NucBot sees the merge. Nothing is merged by itself: review the pull request as usual.

### Admin UI

A web page for admins shows what is running now (and can stop it), the history of runs with their tokens and cost per day and per agent, the schedules of every channel (add, pause, run now, delete), the hooks that post to Slack when something happens on GitHub or Linear, and the team (who is who in Slack and Linear, and who may use which agent), and lets them edit each agent: its description, model, temperature, prompt, built-in tools, Linear tools, shell rules, skills and commands. It listens on `127.0.0.1:8787` only, so it is not reachable from outside the VM: open it through an SSH tunnel.

```bash
ssh -L 8787:127.0.0.1:8787 <vm>
```

Then open `http://localhost:8787` and sign in with `NUCBOT_ADMIN_TOKEN` from `.env`. Run history is kept in `$NUCBOT_DATA_DIR/history.db`, readable by the service only. Channel names need the `channels:read` and `groups:read` scopes, and Team suggestions by email need `users:read.email` (in `deploy/slack-manifest.yml`; reinstall the Slack app after adding them); without them the page shows channel IDs.

The Schedules and Hooks pages can export them as JSON and import them again, to move them to another NucBot in the same Slack workspace. Import also takes an older NucBot's `$NUCBOT_DATA_DIR/state.json` (schedules) or `hooks.json` (hooks) as they are. It adds what is not there yet and skips what is; imported hooks only react to what happens after the import.

To work on the page locally, run it with demo data, without Slack or opencode:

```bash
bun run admin:dev
```

It opens on `http://127.0.0.1:8787` (sign in with the token it prints) and reloads when the page or the server code changes. The Agents tab shows the real definitions in `engine/`; edits made there go to a folder in the system temp directory, never to `engine/`. Runs and schedules are made up and reset on restart.

#### Editing agents

Changes made in the admin UI are kept on the server, not in the repository: each edited agent or command is saved to `$NUCBOT_DATA_DIR/engine/overrides/` and laid over the files in `engine/`. The service builds the configuration the engines read in `$NUCBOT_DATA_DIR/engine/live/` from both, at start and after every save. A save takes effect at once when nothing is running; otherwise it waits until the runs in progress finish, and the page says so.

An edited agent is marked "Edited on this server". "Compare with repository" shows what differs from the file in `engine/`, and "Use repository version" removes the change. When the file in the repository changes after an edit (after a `git pull`), the page warns and the server keeps using the edited copy until it is reverted. To keep a change for good, copy it from the comparison into `engine/` and commit it, then revert it on the server.

#### Team

The Team tab links each Slack person to their Linear user and sets who may use which agent.

- **Slack and Linear**: NucBot suggests links by email (this needs the `users:read.email` scope), then by name; link them one by one or all at once. Each run tells the agent who is asking and which Linear user that is, so "assign it to me" works, and gives it the list of linked people so the mentor can mention the right person in Slack.
- **Who can use which agent**: each agent is open to everyone in the workspace or only to the people ticked. The check happens in Slack when a message arrives: someone who may not use an agent gets a reply that says so and names the agents they can use. Schedules added in the admin UI are not limited; schedules added in Slack need access to their agent.

Both are kept in `$NUCBOT_DATA_DIR/team.json`, readable by the service only.

#### Hooks

A hook posts to Slack when something happens on GitHub or Linear, for example "when a pull request is opened, tell the issue's thread who opened it". The server checks GitHub and Linear every minute, so it needs no public address; a message arrives within about a minute.

- **When**: on GitHub, a pull request is opened, merged or closed, a review is requested, it is approved or changes are asked for, or its checks fail or pass. On Linear, an issue is created, changes status, is assigned or gets a comment. Timed: a pull request has waited N hours for a review, an issue has sat in a status for N days, or a card in progress has gone quiet: no change or comment in Linear, no message in its thread and no commit or pull request update for N working hours, with Saturdays and Sundays (in `NUCBOT_TZ`) not counted and nothing posted on them. Cards assigned to NucBot are left out; after a nudge, the card is nudged again only after another N quiet working hours. Filters narrow them down by repository, Linear team or status.
- **Where**: the issue's Slack thread, or a channel. An issue's thread is the thread under the message Linear's Slack integration posts about it (for example in `#dev` when it moves to In Progress); failing that, the last thread that mentioned it. NucBot learns these from the channels it is in, so invite it to the channel Linear posts in; when a hook needs a thread it has not seen, it looks back in the hook's fallback channel to a day before the card was created (at least 30 days, at most a year). When there is still no thread, the hook's first message names the card and becomes its thread. A pull request finds its issue from its branch name (`gre-123-…`), title or description. With no thread, the hook posts in its fallback channel, or skips if it has none.
- **What**: a fixed message with fields such as `{pr.link}`, `{issue.link}` or `{issue.assignee}` (shown as a Slack mention for people linked on the Team page), or a prompt for the mentor or docs agent, which gets the details of the event and answers in the thread like a normal run.

When a pull request that is not a draft opens for a card, NucBot moves the card to In Review, unless it is already there, further along the board, done or canceled.

On the pull requests NucBot opened itself, the coder answers by itself: when someone asks for changes, when Copilot reviews it, or when it conflicts with its base branch, NucBot says so in the card's thread and runs `/fix` there, which addresses the review and merges the base branch in to resolve the conflicts (never rebasing or force-pushing). It does this at most 5 times for one pull request, once for each review and once for each conflicting commit. `NUCBOT_AUTO_FIX=false` turns it off; `@nucbot /fix <pull request>` in the card's thread still works.

Messages can use Slack emoji, the workspace's own included: the editor previews them and refuses a name Slack does not know. Custom emoji need the `emoji:read` scope; without it the preview shows them as `:name:` and does not check them. Watching channels needs the `channels:history` and `groups:history` scopes and the `message.channels` and `message.groups` events (in `deploy/slack-manifest.yml`; reinstall the Slack app after adding them). Repositories are those of `NUCBOT_GITHUB_OWNERS`, or every account and organization NucBot's GitHub account belongs to. Hooks, the threads NucBot knows and the last 200 deliveries are kept in `$NUCBOT_DATA_DIR/hooks.json`, readable by the service only. The first check only takes note of where things stand, so turning NucBot on does not post about the past; after a restart it catches up on up to 6 hours.

The admin UI can widen what an agent may do (for example let the coder run more shell commands), so give the admin token only to people trusted with that.

### Setup

1. **Slack app**: create an app from `deploy/slack-manifest.yml` at https://api.slack.com/apps, install it to the workspace, then copy the bot token (`xoxb-…`) and create an app-level token with `connections:write` (`xapp-…`). The app uses Socket Mode, so the server needs no public URL.
2. **GitHub account**: NucBot reads repositories as a GitHub account of its own (e.g. `nucbot`). Add that account to the repositories or organizations it may read, then log in to it on the VM with the GitHub CLI:
   ```bash
   gh auth login --insecure-storage
   ```
   The service runs as root and reads the token with `gh auth token`, from root's login or from the login of the user who runs `sudo deploy/install.sh`. A token kept in a desktop keyring cannot be read by the service, hence `--insecure-storage`. Instead of `gh`, a token can be put in `.env` as `GH_TOKEN`.
3. **Environment**: copy `.env.example` to `.env` and fill it in. Set `NUCBOT_GITHUB_OWNERS` to the organizations and accounts NucBot may work on, e.g. `NUCBOT_GITHUB_OWNERS=org-one,org-two,your-username`.
4. **Run on the VM**: clone the repository to a directory other users can enter (not a home directory that is closed to them), fill in `.env`, and install the service:

   ```bash
   sudo git clone https://github.com/NucleoidAI/NucBot /opt/nucbot
   cd /opt/nucbot
   sudo cp .env.example .env            # fill it in
   sudo deploy/install.sh
   journalctl -u nucbot -f
   ```

   `deploy/install.sh` installs `git` and `ripgrep` if missing, runs `bun install`, creates the `nucbot-agent` user, makes `.env` readable only by its owner and root, and installs and starts the `nucbot` systemd service. It stops if the agent user can read `.env` or cannot reach `engine/` and the opencode binary. Bun must be installed (`curl -fsSL https://bun.sh/install | sudo BUN_INSTALL=/usr/local bash`), or pass its path as `BUN=/path/to/bun`.

   To update: `git pull && sudo deploy/install.sh`. To restart after editing `.env`: `sudo systemctl restart nucbot`.

   **Auto update**: with `NUCBOT_AUTO_UPDATE=true` in `.env`, `deploy/install.sh` also installs the `nucbot-update` timer, which deploys every merge to `main` (`NUCBOT_UPDATE_BRANCH`) within a few minutes. Every two minutes it fetches the branch; when it has moved, it waits until nothing is running (the admin UI's running list), runs the tests on the new commit in a separate work copy, then pulls and reinstalls. When the tests fail, or the service does not connect to Slack within two minutes, it stays on (or goes back to) the commit before and does not try that commit again. Its log: `journalctl -u nucbot-update`. Anyone who can merge to the branch can then run code on the server as root, so protect the branch with required reviews.

Without a GitHub login only public repositories can be read. With `NUCBOT_GITHUB_OWNERS` set, NucBot refuses repositories of any other owner, public ones included, even if its GitHub account can reach them.

### How it is isolated

- The service runs as root under systemd and holds the Slack tokens and the GitHub token, read from `.env` (mode `600`) and from `gh`. The opencode agent server runs as a separate user (`nucbot-agent`) with only the model provider's key (`OPENCODE_API_KEY` or `OPENROUTER_API_KEY`) in its environment, so it cannot read the service's secrets.
- Repositories are cloned by the service with the GitHub account's token passed in git's environment; the token is never stored in the clone, and the agent user cannot read `gh`'s login (`deploy/install.sh` checks this). Clones are owned by root, so the agent can read but not write them.
- Repository settings (`opencode.json`, `.opencode/`) and machine-wide skills are ignored, so a repository cannot change the agent's permissions.
- `coder` runs in a second agent server, as the same agent user, with the GitHub account's token in its environment (`GH_TOKEN`, used by `gh` and by git through `gh auth git-credential`). The other agents never get the token. Its rules let it push only branches named `gre-…` and use only `gh pr create/view/list/checks/diff/edit` and reading pull request comments; it cannot merge, approve, force-push or delete branches. A card's text could still try to talk it into misusing the token, so give NucBot's GitHub account access only to the repositories it should change, and protect their default branch (no direct pushes, approval required to merge). Without a GitHub login the coder does not start.
- Slack uses the `mentor`, `coder` and `docs` agents. Nobody approves steps in Slack, so each agent's file lists exactly what it may do, and any step it would ask for is rejected.

Anyone in the Slack workspace can ask about any repository NucBot's GitHub account can read within the allowed owners. Users from other organizations in shared (Slack Connect) channels are ignored. OpenCode Go has monthly, weekly and 5-hour usage limits; with OpenRouter or Zen, set a spending limit on the key or the workspace. The cost on the admin page is computed at each model's list price, so with Go it shows how much of the allowance a run used rather than what was charged.

## Linear

Set a Linear API key and NucBot connects to [Linear's MCP server](https://linear.app/docs/mcp) in the terminal and in Slack:

```bash
LINEAR_API_KEY=lin_api_...
```

Create the key under Linear _Settings → Security & access → Personal API keys_. NucBot acts in Linear as the key's owner, so a dedicated Linear user for NucBot keeps its changes apart from yours. A key with only the _Read_ permission, or `LINEAR_MCP_URL=https://mcp.linear.app/mcp/readonly`, limits it to reading.

```bash
nucbot "fix ENG-123"                         # reads the issue and its comments first
nucbot "summarize what is left in this cycle for the Web team"
@nucbot what does ENG-123 need in owner/repo?
@nucbot open an issue in Web for the race in src/cache.ts and assign it to me
```

| Linear action                   | Terminal (`nucbot`) | `mentor` | `coder`           | `docs`  |
| ------------------------------- | ------------------- | --------- | ----------------- | ------- |
| Read issues, comments, projects | allowed             | allowed   | allowed           | allowed |
| Create or update issues         | asks for approval   | allowed   | denied            | denied  |
| Comment                         | asks for approval   | allowed   | on its own card   | denied  |
| Delete comments, share issues   | asks for approval   | allowed   | own comments only | denied  |
| Create or update documents      | asks for approval   | denied    | denied            | allowed |
| Anything else                   | asks for approval   | denied    | denied            | denied  |

The rules live in the `linear_*` entries of each file in `engine/agent/`; each Slack agent lists the Linear tools it may use by name. Linear's server also has tools that delete issues and projects or merge pull requests: the Slack agents are not allowed them, and the terminal agent asks first. When Linear renames its tools, the names in these files must follow; at startup the service logs a warning for every allowed tool that Linear does not have. The key is passed to the agent server in its configuration, so the agent can read it, as it can read the model provider's key.

## Granola

NucBot's Slack agents can read the team's meetings recorded in [Granola](https://www.granola.ai), but only those in the Granola folders you list. The terminal agent does not get Granola.

NucBot connects to [Granola's MCP server](https://docs.granola.ai/help-center/sharing/integrations/mcp) as one Granola account, which works on every plan, Basic included. Sign that account in once on the server; NucBot keeps the session and renews it:

```bash
sudo NUCBOT_DATA_DIR=/var/lib/nucbot bun run granola:login     # prints a link and a code to confirm in any browser
sudo NUCBOT_DATA_DIR=/var/lib/nucbot bun run granola:login status
```

Then list the folders in `.env` and restart the service:

```bash
GRANOLA_FOLDERS=Standups, Customer calls
```

- Use a Granola account made for NucBot and invite it to the workspace. It has no meetings of its own, so it sees only the workspace's Team Space notes; a person's account would also expose their personal notes to the folder filter.
- `GRANOLA_FOLDERS` lists folder names or ids (`fol_...`), separated by commas. Subfolders are included. A name that matches no folder or more than one folder stops Granola until it is fixed; the server log says which. Without `GRANOLA_FOLDERS`, Granola stays off.
- The agents get three read-only tools: `list_folders`, `search_meetings` (by topic, keywords, attendee, folder or date) and `get_meetings` (AI summary, attendees, date and link). Every search is limited to the listed folders, and a meeting outside them reads as not found, even by its id. Upcoming calendar meetings, private notes, attachments and Granola's background profile of people are left out.
- The session is kept in `granola.json` in the data directory, readable only by the service. The service serves the tools on `127.0.0.1` with a token made at each start; the agent server only gets that token.
- On the Basic plan Granola returns the last 30 days, has no transcripts, and reads about 10 meetings an hour. Business lifts these limits.

```text
@nucbot what did we decide about the import in today's standup?
@nucbot open issues for the action items of the last customer call with Acme
@nucbot /summarize
@nucbot /summarize this month, only the Centaur project, in English
```

`/summarize` (mentor) sums up what happened since the last `/summarize` in the same channel or DM, or the last 7 days the first time: issues done, in review, started, new and stuck in Linear, and the decisions and action items of the meetings in that period. Anything written after it changes the period, scope or format. The service tells the agent when the command last ran there, from the run history; this works for every command. Schedule it to get it every week: `@nucbot schedule add friday 17:00 /summarize`.

| Granola action                | Terminal (`nucbot`) | `mentor` | `coder` | `docs`  |
| ----------------------------- | ------------------- | --------- | ------- | ------- |
| List folders, search meetings | denied              | allowed   | denied  | allowed |
| Read meeting summaries        | denied              | allowed   | denied  | allowed |

The rules live in the `granola_*` entries of each file in `engine/agent/` and on the Granola panel of each agent in the admin UI. An agent with no `granola_*` entry is denied.

## Slack

The mentor can read Slack: list the channels NucBot can see, read a channel's recent messages and read a thread, by link or timestamp. It cannot read direct messages and posts only its reply. Reading a public channel NucBot is not in joins it first, which needs the `channels:join` scope (in `deploy/slack-manifest.yml`; reinstall the Slack app after adding it); a private channel needs someone to invite NucBot. Anyone who talks to the mentor can ask it about any channel NucBot can see; it is told not to repeat a private channel's messages to someone outside it.

The service serves these tools on `127.0.0.1` with a token made at each start, like Granola. The rules live in the `slack_*` entries of each file in `engine/agent/` and on the Slack panel of each agent in the admin UI; only `mentor` allows them, and an agent with no `slack_*` entry is denied.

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
src/github/   GitHub account token and repository lookup
src/hooks/    hooks: GitHub and Linear watchers, issue threads, delivery to Slack
src/core/     interface-independent turn runner
src/sync/     GitHub → GitLab sync
src/engine.ts starts the bundled opencode server and listens to its events
engine/       opencode configuration: config.json, agents
deploy/       Slack app manifest, VM install script
```

## Environment

| Variable                                                    | Description                                                                                                |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `OPENCODE_API_KEY`                                          | OpenCode Go key (this or `OPENROUTER_API_KEY` is required)                                                 |
| `OPENROUTER_API_KEY`                                        | OpenRouter API key, used when `OPENCODE_API_KEY` is not set                                                |
| `NUCBOT_MODEL`                                              | Default model (`provider/model`); otherwise the provider's default                                         |
| `NUCBOT_SMALL_MODEL`                                        | Model for session titles; otherwise the provider's default                                                 |
| `NUCBOT_AGENT`                                              | Terminal agent (default `nucbot`)                                                                          |
| `NUCBOT_SERVER_URL`                                         | Terminal: connect to a running opencode server instead of starting one                                     |
| `NUCBOT_ENGINE_BIN`                                         | Path to the opencode executable                                                                            |
| `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`                        | Slack bot and app-level tokens                                                                             |
| `GH_TOKEN` (or `GITHUB_TOKEN`)                              | GitHub token; otherwise `gh auth token`                                                                    |
| `NUCBOT_GITHUB_OWNERS`                                      | Comma-separated organizations and users whose repositories NucBot may use; empty allows any                |
| `NUCBOT_DATA_DIR`                                           | Clones and thread state (VM: `/var/lib/nucbot`)                                                            |
| `NUCBOT_SLACK_AGENT`                                        | Slack default agent (default `nucbot-manager`); channels can override it                                   |
| `NUCBOT_CODER_CHANNEL`                                      | Dev channel ID: cards assigned to NucBot and in progress start the coder in their thread there                                |
| `NUCBOT_CODER_REPOS`                                        | Comma-separated `owner/repo` list the coder gets for a card; default: every repository NucBot has cloned                      |
| `NUCBOT_LAND_WORKFLOWS`                                     | `owner/repo:workflow.yml[:docker/image]` that `@nucbot land` runs on a card's branch, e.g. `NucleoidAI/nuc:nuc.yml:canmingir/nuc-land,canmingir/centaurai:centaur.yml:canmingir/centaur-land`                    |
| `NUCBOT_FEEDBACK_CHANNEL`                                   | Channel ID where a 👍, ok or nice emoji on a suggestion starts writing it up as a card for NucBot; unset turns it off           |
| `NUCBOT_FEEDBACK_REPO`, `NUCBOT_FEEDBACK_TEAM`, `NUCBOT_FEEDBACK_LABEL` | Repository the suggestions change (default `NucleoidAI/NucBot`), Linear team key of their cards (default the only team) and label (default `NucBot Feature`) |
| `NUCBOT_AUTO_UPDATE`, `NUCBOT_UPDATE_BRANCH`                            | `true` installs the timer that deploys every merge to the branch (default `main`) by itself; read by `deploy/install.sh`                                     |
| `NUCBOT_AUTO_FIX`                                                       | `false` stops NucBot from running `/fix` by itself on its pull requests that get a review or conflict                                                        |
| `NUCBOT_TZ`                                                 | Time zone for Slack schedules (default `Europe/Istanbul`)                                                  |
| `NUCBOT_AGENT_UID`, `NUCBOT_AGENT_GID`, `NUCBOT_AGENT_HOME` | User the agent server runs as (set by `deploy/install.sh`)                                                 |
| `LINEAR_API_KEY`                                            | Linear API key; enables the Linear tools                                                                   |
| `LINEAR_MCP_URL`                                            | Linear MCP endpoint (default `https://mcp.linear.app/mcp`)                                                 |
| `GRANOLA_FOLDERS`                                           | Comma-separated Granola folder names or ids the Slack agents may read; enables Granola (`granola:login`)   |
| `NUCBOT_ADMIN_TOKEN`                                        | Admin UI token, at least 24 characters; without it the admin UI is off (`deploy/install.sh` generates one) |
| `NUCBOT_ADMIN_HOST`, `NUCBOT_ADMIN_PORT`                    | Admin UI address (default `127.0.0.1:8787`)                                                                |

## Development

```bash
bun install
bun run dev                 # run the terminal agent from source
bun run serve               # run the Slack service from source
bun run lint                # type-check
```

## License

This project is licensed under the Apache License 2.0 — see the [LICENSE](LICENSE) file for details.
