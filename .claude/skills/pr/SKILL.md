---
name: pr
description: Open a pull request for the Elysius IDE repo (branch, test, commit, push, gh pr create). Use when the user says "pr", "/pr", "pr this", "open a pull request", "send this for review", or wants local changes on GitHub without pushing straight to main.
---

# Open a pull request for Elysius IDE

Repo: `ElysiusIDE/Elysius-IDE` on GitHub, base branch `main`. Asking for a PR covers committing, pushing the branch and opening the PR. It does not cover merging, force-pushing or pushing to `main`.

If the user added words after `/pr`, treat them as what the PR is about or which changes to include.

## 1. See what there is to send

```bash
git fetch origin
git status --short
git log --oneline origin/main..HEAD
git diff origin/main --stat
```

If there are no changes and no commits ahead of `origin/main`, say so and stop.

If an open PR already exists for the current branch (`gh pr view --json url,state`), push the new commits to it and report its link instead of opening a second one.

## 2. Branch

On `main`, create a branch named after the change, for example `fix/snap-offscreen` or `feat/light-mode`:

```bash
git switch -c <branch>
```

Uncommitted changes come along. If local `main` already has commits that are not on `origin/main`, the new branch carries them too, which is what you want; tell the user their local `main` is still ahead.

## 3. Check the changes

Read the diff before committing. The repo is public, so look for tokens, keys, personal paths, email addresses and stray scratch files (`untitled*.txt`, logs, build output). Leave those out and mention them.

Run the tests. Each takes a while, so allow several minutes:

```bash
npm test
npm run test:collab
npm run test:tailscale
npm run test:funnel
```

If something fails, show the failure and ask before opening the PR. If the user wants it anyway, open it as a draft (`--draft`) and name the failing test in the body.

## 4. Commit and push

Stage the files that belong to this change by name, not with `git add -A`, so unrelated files in the folder stay out. Write a short imperative subject line and a few lines on what changed and why.

```bash
git add <files>
git commit -F <message-file>
git push -u origin <branch>
```

If the push is rejected for lack of access, report it. Do not fork or change the remote without asking.

## 5. Open the PR

Write the body to a temporary file outside the repo, so quoting and non-English paths survive:

```bash
gh pr create --repo ElysiusIDE/Elysius-IDE --base main --head <branch> --title "<title>" --body-file <body-file>
```

Body:

```markdown
## What changed
- one bullet per user-visible change

## Why
One or two sentences.

## Testing
Which commands ran and their results, and what was not tried.
```

Write only what you checked. Keep any attribution lines your session asks for at the end of commit messages and PR bodies.

## 6. Report

Give the PR link, the branch name, the test results and anything you left out of the commit. Do not merge.
