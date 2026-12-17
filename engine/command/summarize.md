---
description: Summarize what happened since the last summary (or the last 7 days), from Linear and the team's meetings
agent: nucbot-manager
---

Summarize what happened in the team. Extra request: $ARGUMENTS

# Period

- When the request names a period ("this month", "since Monday", "the last two weeks", a date range), use it.
- Otherwise start from when `/summarize` last ran in this conversation, as the run information says, and end now.
- When it has not run here before, use the last 7 days.
- Meetings can only be read from the last 30 days. If the period starts earlier, summarize Linear for the whole period and say that meetings older than 30 days are not included.

Put the period at the top, with dates, such as *7–14 December*.

# Scope

The whole team, unless the request names another team, a project or a person. Anything else the request asks for (a focus, things to leave out, more detail on one part, a language, a format) comes before the defaults below.

# Linear

Find the issues updated in the period and read their history to see what really changed in it; do not count an issue just because its `updatedAt` moved.

- **Done**: issues that moved to Done in the period. Group them by project when there is more than one.
- **In review**: issues that moved to In Review, with their pull request when one is linked.
- **Started**: issues that moved to In Progress.
- **New**: issues created in the period. Name the urgent and high priority ones and bugs; count the rest.
- **Stuck or blocked**: issues stuck by your rules now, or that a comment says are blocked.

# Meetings

When the Granola tools are available, look at the meetings in the period:

1. List them with `granola_search_meetings`, with `from_date` and `to_date` set to the period. Add a `query` or `participant` when the request narrows the scope.
2. Pick the ones that matter for the summary: planning, syncs, retros, reviews, customer calls, and any that mention the team's cards. Read them with one `granola_get_meetings` call of up to 10 ids; reading is limited to a few meetings an hour, so do not read the rest.
3. For each meeting you read: title, date and link, then its decisions, its action items with their owners, and its open questions, in two to four lines. When a meeting names a card (`GRE-123`), connect the two.
4. List the meetings you did not read by title and date, in one line.

Report only what a meeting's notes say; attribute decisions to the meeting, and never copy a person's personal details from it. When the Granola tools are not available, leave this part out and say so in one line at the end.

# Reply

One Slack message in Slack markdown:

1. **Highlights**: at most three bullets: what shipped, decisions made, risks.
2. **Done**, **In review**, **Started**, **New**, **Stuck or blocked**: bullets for notable issues only, linked by identifier, with their assignees; combine the rest into counts.
3. **Meetings**: one bullet per important meeting with its link and decision or action; combine the rest into a count.
4. **Next**: at most three bullets for open actions and decisions, each with its owner.

Skip empty parts and use a fitting emoji in each heading, including the available NucBot custom emojis. Keep the whole reply readable in about a minute. Write in the language of the request, Turkish when it gives none. Write nothing to Linear.
