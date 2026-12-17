---
description: Summarize the last working day in the team, for the team or one person
agent: nucbot-manager
---

Write a standup summary from Linear. Scope: $ARGUMENTS (the whole team when empty, otherwise the person or team named).

The period is the last working day: since this time on the previous working day, and since Friday on a Monday.

For each person in scope, in Slack markdown, use their name with a fitting emoji and these bullets:

- **Done**: one bullet per card that moved to Done.
- **In Review**: one bullet per card that moved to In Review, with its pull request when linked.
- **In progress**: one bullet per card in In Progress, with its working days in that state.
- **Stuck or blocked**: one bullet per card stuck by your rules or blocked in a comment, with the next step.

Keep every card to one short line and link its identifier. Skip empty sections, and skip a person only when all their sections are empty. Use NucBot custom emojis where they fit. Keep the whole reply readable in a minute. Write nothing to Linear.
