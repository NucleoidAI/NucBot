---
name: team-git
description: The team's rules for branches, commits, pull requests and Linear cards. Load it before creating a branch, committing, pushing or opening a pull request for a Linear card (issue codes like GRE-123), and before writing a pull request title or description.
---

# Team branches, pull requests and Linear cards

## 1. Start from a Linear card

- Work from a card in the team in Linear. Each card has an issue code such as `GRE-123`.
- Without a card, do not create a branch. Ask for the card, or, when the developer asks for it, create one in the team first.
- Read the card, its comments and linked cards before you start. The card is the specification.
- When a card moves to In Progress, a thread for it opens in Slack `#dev`. Status updates belong in that thread.

## 2. Name the branch with the issue code

- Format: the issue code in lower case, then a short kebab-case description: `gre-123-short-description`.
- Examples: `gre-86-add-schedule`, `gre-112-devtools`.
- Lowercase ASCII letters, digits and hyphens only, at most 60 characters.
- No prefix: `feat/add-something`, `fix/gre-123-x` and `nucbot/gre-123-x` are wrong. Linear links the pull request to the card only when the code is in the branch or title.
- Do not use Linear's suggested branch name (`gitBranchName`) unless it already has this format.
- Branch from the repository's default branch, up to date with the remote. Never commit to `main` or `master`.

Check the current branch:

```bash
git rev-parse --abbrev-ref HEAD | grep -E '^gre-[0-9]+-[a-z0-9]+(-[a-z0-9]+)*$'
```

No output means the name is wrong: rename it with `git branch -m <new-name>` before you push.

## 3. Commits

- The guide sets no format for commits. Follow the style of the repository's recent commits (`git log --oneline -20`).
- English, imperative, first line at most 72 characters. Add a body when the reason is not obvious from the diff.
- Never commit `.env` files, credentials, build output, or lockfile changes the task did not need.

## 4. Pull request

Title: `[GRE-123]`, a space, then one of two styles:

- Sentence case, a short verb phrase in simple tense: `[GRE-123] Add security patch and config`
- Title Case, every word capitalised except small words like "and", "or", "of", "to": `[GRE-123] Security Patch and Config`

Pick one style per title. Product and company names keep their own spelling (Microsoft, HubSpot, GitHub). `nuc` is always lower case, also at the start: `[GRE-123] nuc Syntax for Loops`.

Check a title:

```bash
printf '%s\n' '[GRE-123] Add security patch and config' | grep -E '^\[GRE-[0-9]+\] [^ ]'
```

The code in the title must be the same as in the branch.

Description: follow `.github/pull_request_template.md` when the repository has one. Otherwise:

```markdown
## Summary
What changed and why, in two or three sentences.

## Changes
- `path/to/file.ts`: what changed

## How it was tested
- Commands run and their result

Closes GRE-123
```

Use `Closes GRE-123` when the pull request fully resolves the card, `Part of GRE-123` otherwise.

Review: nobody approves their own pull request. Someone else approves it, and a Copilot review is requested in the card's `#dev` thread.

## 5. Move the card

- Team statuses: Backlog, Planned, In Progress, In Review, Done, Canceled.
- Once the pull request is open, the card belongs in In Review. With the code in the branch or title, Linear usually moves it there when the pull request opens and to Done when it merges. Check the card anyway, and move it to In Review if it did not move.

## 6. Keep the thread updated

- Post the pull request link and status updates in the card's Slack thread in `#dev`, and ask for a Copilot review there.

## How to apply it where you run

**In the terminal with a developer**: commit, push and open the pull request only when the developer asks for it. Then:

1. `git switch -c gre-123-short-description` from the up-to-date default branch.
2. Commit, then run the branch check above.
3. `git push -u origin <branch>`.
4. `gh pr create --title "[GRE-123] ..." --body-file <file>` with the description above.
5. Check the card's status in Linear; if it is not In Review, offer to move it.
6. You cannot post to Slack: give the developer the pull request link and a one-line update to paste in the card's `#dev` thread, asking for a Copilot review.

**Unattended (NucBot Coder)**: nobody approves your steps.

1. `git switch -c gre-123-short-description` from the default branch as checked out.
2. Commit, then run the branch check above.
3. `git push -u origin <branch>`: only your own branch, never with force.
4. Run the title check, then `gh pr create --title "[GRE-123] ..." --body "..."` with the description above.
5. Read the card in Linear and report whether it is In Review; you cannot move it yourself.
6. You cannot post to Slack: put the `#dev` thread update, with the pull request link and a request for a Copilot review, in your final report.

## Checklist

1. The card exists in Linear.
2. The branch name starts with the issue code: `gre-123-short-description`.
3. The title is `[GRE-123] Add something` or `[GRE-123] Something in Title Case`.
4. The pull request link and status updates are in the card's `#dev` thread, with a Copilot review requested.
5. The card is In Review once the pull request is open.
