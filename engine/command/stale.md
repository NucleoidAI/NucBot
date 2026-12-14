---
description: List the team's cards that are stuck right now
agent: nucbot-manager
---

List the stuck cards now, using the rules and default thresholds in your instructions. Team: $ARGUMENTS (the whole team when empty).

This is not a scheduled run: write nothing to Linear, draft no thread messages and do not end with a JSON block. Reply in Slack markdown:

- Group the cards by status (In Progress, then In Review).
- One line per card: identifier linked to Linear, title, assignee, working days without movement, and the last activity.
- After each line, one short suggestion for the next step.
- End with the number of stuck cards, or say in one line that none is stuck.
