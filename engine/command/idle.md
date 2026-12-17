---
description: Show who has no active card and what they could pick up
agent: nucbot-manager
---

Find the people without active work and suggest cards for them, using the rules in your instructions. Team: $ARGUMENTS (the whole team when empty).

This is not a scheduled run: write nothing to Linear, assign no one, and do not end with a JSON block. Reply in Slack markdown:

- One short section per idle person, with a fitting emoji and their most recent finished card.
- Up to two suggested cards each, one bullet per card: linked identifier, title, priority, and a few words on why it fits.
- If everyone has active work, say so in one line with an emoji.
