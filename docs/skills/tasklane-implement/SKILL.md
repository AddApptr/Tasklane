---
name: tasklane-implement
description: Implement a Tasklane ticket end-to-end on the local machine. Use when the user types "/tasklane-implement CORE-12", "implement ticket CORE-12", "work on API-287" or otherwise asks to take a Tasklane issue to a committed, pushed branch with a PR. Uses the tasklane MCP tools (get_issue, add_comment, transition_issue) and local git.
---

# Implement a Tasklane ticket locally

Input: an issue key such as `CORE-12`. If none was given, ask for it. Do not guess.

## 1. Load the ticket

- Call `get_issue(key)`. Read the description, acceptance criteria, sub-issues, links and
  every comment. Earlier Claude runs and review feedback are in the comments.
- If the issue is in a closed state (Done/Cancelled), stop and tell the user.
- If it is blocked by an open issue (a "blocks (inverse)" link), tell the user and ask
  whether to continue.
- If the description is too vague to implement safely, list your questions, post them
  with `add_comment`, and stop.

## 2. Find the repository

- Use the current working directory if it is a git repo that matches the ticket.
- Otherwise call `get_project(<project key>)`: its **Repo** line names the repository.
  Ask the user where their checkout is if it is not the current directory.
- Make sure the working tree is clean (`git status --porcelain`). If not, ask before
  touching anything.

## 3. Branch

```bash
git fetch origin
git switch -c <key-lowercase>-<short-slug> origin/<default branch>
```

Example: `core-12-retry-failed-webhooks`. If a branch for this key already exists
(locally or on origin), reuse it instead of creating a new one.

Move the ticket to in-progress: `transition_issue(key, "in progress")`.

## 4. Implement

- Read CLAUDE.md, README and CONTRIBUTING first and follow the repository's conventions.
- Keep the diff focused on the ticket. Note unrelated problems you find; do not fix them.
- Run the relevant tests, linters and type checks. Fix failures you caused.
- Commit in logical steps with messages prefixed by the key: `CORE-12: retry failed webhooks with backoff`.

## 5. Push and open the PR

```bash
git push -u origin HEAD
```

Open the pull request with the host's CLI if installed (`gh pr create` for GitHub;
for Bitbucket, use its REST API or print the "create pull request" URL that `git push`
returns). Title: `<KEY>: <issue title>`. Body: a summary of the change, how it was
verified, and a link to the ticket (`<TASKLANE_URL>/issue/<KEY>`).

## 6. Update the ticket

- `add_comment(key, "**Pull request:** <url>\n\n<summary: what changed, how it was verified, follow-ups>")`
- `transition_issue(key, "In Review")`. If the project has no state with that name, use
  the next `started`-category state after the current one, and tell the user which you picked.
- Optional: `log_work(key, minutes)` if the user asked to track time.

## 7. Report

Reply with the PR link first, then the branch name, the new ticket state and any open
questions or follow-ups.
