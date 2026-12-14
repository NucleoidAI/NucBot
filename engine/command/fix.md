---
description: Address the review comments on a pull request and push the fixes
agent: nucbot-coder
---

Address the review comments on this pull request: $ARGUMENTS

1. If no pull request is named, report `blocked` and ask for its link or number.
2. Read the pull request with `gh pr view <pr> --json number,title,body,headRefName,reviews,comments`, and its line comments with `gh api repos/<owner>/<repo>/pulls/<number>/comments`. Include Copilot's review.
3. The branch must start with the team's issue code (`gre-123-…`); otherwise report `blocked`, because you may push only such branches. Fetch it and switch to it: `git fetch origin <branch>` and `git switch <branch>`.
4. Read the card named in the branch, so you know what the change is for.
5. Go through every comment that asks for a change. Fix it when it is right and within the card. When it is wrong or out of scope, leave the code as it is and note why. Ignore comments that are only praise or questions already answered.
6. Verify with the project's own checks, commit, and push to the same branch with `git push origin <branch>`. Do not open a new pull request.
7. In your final report, `pr_url` is this pull request, and `thread` lists what you fixed and what you left and why, so the reviewers can follow.
