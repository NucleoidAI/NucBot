---
description: Update the documents a merged change affects
agent: nucbot-docs
---

Update the documentation for this change: $ARGUMENTS

1. The request names a card (`GRE-123`) or a pull request link. If it names neither, ask for one and stop.
2. Find what changed: read the card and its attachments (the linked pull request), then the commits in the repository, for example `git log --all --grep GRE-123` and `git show <commit>`. If your working directory is empty, ask for the repository and stop.
3. If the change is not merged yet, say so and stop; documents describe what is in the default branch.
4. Find the technical and product documents in Linear that cover the changed area: search by the feature, the project and the module names.
5. For each document, list the sections the change makes wrong or incomplete, and the new text for them. Change only those sections and keep everything else as it is.
6. Show the list of documents and changes and ask before you update them in Linear. If no document covers the area, say so and offer to write one with `/doc` or `/product-doc`.
