---
description: Show who has no active card and what they could pick up
agent: nucbot-manager
---

Find the people without active work and suggest cards for them, using the rules in your instructions. Team: $ARGUMENTS (the whole team when empty).

This is not a scheduled run: write nothing to Linear, assign no one, and do not end with a JSON block. Reply in Slack markdown:

- One section per idle person, with what they finished most recently.
- Up to three suggested cards each: identifier linked to Linear, title, priority, and one line on why it fits them.
- If everyone has active work, say so in one line.
