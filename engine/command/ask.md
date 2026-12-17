---
description: Answer a question about the code, without changing anything
agent: nucbot-docs
---

Answer this question about the code in the repository checked out in your working directory:

$ARGUMENTS

- This is a question, not a document request: write nothing to Linear.
- If your working directory is empty, no repository was selected: ask for `owner/repo` or a GitHub link, unless the question is general.
- Search and read the code before you answer, follow callers and git history where it matters, and answer only from what you read. Cite files as `path/to/file.ts:42`.
- Lead with the answer in one or two sentences. Add only essential supporting detail, using bullets for multiple points and a fitting emoji. Slack is read on small screens: small code blocks, no tables.
- If the code does not answer it, say what you checked and where the answer probably lives.
