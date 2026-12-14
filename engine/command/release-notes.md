---
description: Draft release notes from the team's cards finished in a period
agent: nucbot-docs
---

Draft release notes for: $ARGUMENTS

1. Work out the period and scope from the request: a date range, "last week", a project, or a release. When nothing is named, use the last seven days for the whole team.
2. List the team's cards that moved to Done in that period. Leave out Canceled cards and cards that change nothing a user notices (refactors, internal tooling, tests, CI) unless the request asks for technical notes.
3. Group them into **New**, **Improved** and **Fixed**. One line per change, written for users: what they can do now or what no longer goes wrong, not how it was built. Product names keep their spelling; `nuc` is lower case.
4. Put the card identifier at the end of each line, and the period at the top.
5. Reply with the draft in Slack. Publish it as a Linear document only when the person asks for it, in the project they name.
