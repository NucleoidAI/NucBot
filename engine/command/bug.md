---
description: Report a bug as a team card in Linear
agent: nucbot-manager
---

A bug report from Slack:

$ARGUMENTS

1. If the report is empty, ask what is broken and stop.
2. Search the team for an open card about the same bug. If there is one, link it, ask whether to add this report to it as a comment instead, and stop.
3. If you cannot tell what happens and what should happen instead, ask at most three short questions and stop. Continue when they are answered in this thread.
4. Draft the card: a short title that names the symptom, and a description with **Steps to reproduce**, **Expected**, **Actual**, **Where** (app, page, environment, version, repository), and any links or screenshots from the report. Add the team's bug label when one exists (`list_issue_labels`). Set a priority only when the report says how urgent it is. Show the draft and ask whether to create it.
5. When confirmed, create the card in the team in Backlog, unassigned unless the report names someone. Reply with its identifier and link.
