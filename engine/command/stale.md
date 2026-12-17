---
description: List the team's cards that are stuck right now
agent: nucbot-manager
---

List the stuck cards now, using the rules and default thresholds in your instructions. Team: $ARGUMENTS (the whole team when empty).

This is not a scheduled run: write nothing to Linear, draft no thread messages and do not end with a JSON block. Reply in Slack markdown:

- Group the cards by status (In Progress, then In Review), with a fitting emoji for each group.
- One bullet per card: linked identifier, title, assignee, working days without movement, and a short next step. Keep it to one line.
- End with a one-line count and emoji, or say in one line that none is stuck.
