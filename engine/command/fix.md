---
description: Address the review comments on a pull request and push the fixes
agent: nucbot-coder
---

Address the review comments on this pull request, and bring it up to date with its base branch when it conflicts: $ARGUMENTS

1. If no pull request is named, stop and ask for its link or number.
2. Read the pull request with `gh pr view <pr> --json number,title,body,headRefName,baseRefName,mergeable,reviews,comments`, and its line comments with `gh api repos/<owner>/<repo>/pulls/<number>/comments`. Include Copilot's review.
3. The branch must start with the team's issue code (`gre-123-…`); otherwise stop and say so, because you may push only such branches. Fetch it and switch to it: `git fetch origin <branch>` and `git switch <branch>`.
4. Read the card named in the branch, so you know what the change is for.
5. When `mergeable` is `CONFLICTING`, or the request asks for it: `git fetch origin <base>`, then `git merge origin/<base>`. Resolve each conflict by keeping what both sides meant: read the commits on the base branch that touched the file (`git log origin/<base> -- <file>`) before you choose. Never rebase or force-push. When a conflict cannot be resolved without a decision from the team, run `git merge --abort` and ask.
6. Go through every comment that asks for a change. Fix it when it is right and within the card. When it is wrong or out of scope, leave the code as it is and note why. Ignore comments that are only praise or questions already answered.
7. Verify with the project's own checks, commit, and push to the same branch with `git push origin <branch>`. Do not open a new pull request.
8. In your final message, link this pull request and list what you fixed, which conflicts you resolved and how, and what you left and why, so the reviewers can follow.
