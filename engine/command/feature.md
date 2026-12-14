---
description: Turn a feature request into a team card in Linear
agent: nucbot-manager
---

A feature request from Slack:

$ARGUMENTS

1. If the request is empty, ask what the feature is and stop.
2. Search the team for an open card about the same thing. If there is one, link it, ask whether to use it instead of opening a new card, and stop.
3. If the request is too vague to build (no clear outcome, unclear scope, or unknown repository), ask at most three short questions and stop. Continue when they are answered in this thread.
4. Draft the card: a short title in sentence case, and a description with **Context**, **What to build** (a short list), **Acceptance criteria** (checkboxes), **Out of scope**, and the repository when it is known. Use the team's issue template when one fits. Show the draft and ask whether to create it.
5. When confirmed, create the card in the team in Backlog, unassigned unless the request names someone. Reply with its identifier and link.
6. Then ask whether the coder should build it. Handing work to the coder is not wired up yet: if the answer is yes, tell them to start it with `@nucbot /pr GRE-123` in a thread of the repository's channel.
