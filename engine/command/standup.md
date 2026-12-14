---
description: Summarize the last working day in the team, for the team or one person
agent: nucbot-manager
---

Write a standup summary from Linear. Scope: $ARGUMENTS (the whole team when empty, otherwise the person or team named).

The period is the last working day: since this time on the previous working day, and since Friday on a Monday.

For each person in scope, in Slack markdown:

- **Done**: cards that moved to Done.
- **In Review**: cards that moved to In Review, with their pull requests when linked.
- **In progress**: cards in In Progress, with how many working days each has been there.
- **Stuck or blocked**: cards that are stuck by your rules, or that a comment says are blocked.

Link every card by its identifier. Skip empty parts, and skip people with nothing in any part. Keep it short enough to read in a minute. Write nothing to Linear.
