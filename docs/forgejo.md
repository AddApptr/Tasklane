# Forgejo integration

Tasklane links Forgejo **branches, commits and pull requests** to issues by their key, moves issues through the
workflow as pull requests open, merge and close, and lets people (or Claude, through MCP) create a feature branch
from an issue. None of this uses AI.

## What gets linked

Anything on Forgejo that mentions an issue key is attached to that issue:

| Source | Linked when the key appears in |
|---|---|
| Branch | its name: `feature/CORE-977-login`, `core-977`, `CORE_977-fix` |
| Commit | its message (subject or body), on any branch of any repository |
| Pull request | its title or source branch |

Rules:

- Case-insensitive, `-` or `_` between key and number. The number must end there (`CORE-977` ≠ `CORE-9771`) and the
  key must not be the tail of a longer word (`XCORE-977` is not `CORE-977`).
- Only keys of issues that exist. Merge commits (`Merge pull request …`, `Merge branch …`) are skipped: the PR
  already says it.
- A key that appears only in a **PR description** does not link: "see also CORE-1" must not move CORE-1.
- Removing a link by hand on the issue hides it; later events and syncs do not bring it back. Linking it again by
  hand restores it.

The issue page shows them in the **Development** card (sidebar), with a checkout command per branch. `get_issue`
over MCP returns the same data.

## Workflow: pull request → issue state

Per project (Project settings → **Forgejo**). Defaults are matched by state name:

| Event | Default target |
|---|---|
| PR opened / reopened | In Review |
| PR merged | Pending (stakeholder review; someone moves it to Done by hand) |
| PR closed without merging | In Progress (only if the issue is still in the "opened" state) |

- Issues in a *completed* or *cancelled* state are never moved.
- When an issue has several pull requests, a merge only moves it once none of the others is still open.
- The change is recorded in the activity log as made by the **Forgejo** bot user, and watchers are notified as usual.
- The backfill links historical pull requests but never moves issues.

When a pull request is opened and linked, Tasklane posts **one comment** on it with links to the linked issues.

## Creating and linking branches

On the issue: **Create branch** (repository, name, base) or **Link branch** (pick an existing branch; pull requests
from it are linked too). The default repository is set per project. The suggested name is
`feature/<KEY>-<title-slug>`, keeping the key in the name so everything on that branch links automatically.

MCP: `list_repos`, `list_branches`, `create_branch`, `link_branch`.

## How data arrives

- **Live:** a Forgejo **system webhook** (all repositories) → `POST /api/webhooks/forgejo`, signed with a shared
  secret (`X-Forgejo-Signature`, HMAC-SHA256 of the body). Unsigned or wrongly signed deliveries get 401.
- **Backfill:** *Settings → Integrations → Forgejo → Sync now*, and automatically every
  `TASKLANE_FORGEJO_SYNC_HOURS` (default 6) to catch deliveries missed while Tasklane was restarting. It keeps a
  commits-only partial clone of each repository under `<data>/forgejo-mirrors` (`--filter=tree:0`: no file
  contents, ~21 MB for 66 repositories) and reads pull requests from the API. Git authenticates per command with an
  `Authorization` header; the token is never written to disk.

## Setup

1. **Bot user** on Forgejo (it never signs in; created from the CLI):

   ```bash
   docker exec -u git forgejo forgejo admin user create --username tasklane-bot \
     --email tasklane-bot@noreply.local --random-password --must-change-password=false
   docker exec -u git forgejo forgejo admin user generate-access-token --username tasklane-bot \
     --token-name tasklane --scopes "write:repository,write:issue,read:organization,read:user" --raw
   ```

   If the account was created with "must change password", every API call returns 403; clear it with
   `forgejo admin user must-change-password --unset tasklane-bot`. Give the bot **Write** (not admin) on the
   repositories through an organization team with access to all repositories.

2. **Tasklane** (`.env`, or Settings → Integrations → Forgejo):

   ```
   FORGEJO_URL=http://forgejo:3000          # as Tasklane reaches it (same Docker network)
   FORGEJO_TOKEN=<bot token>
   FORGEJO_WEBHOOK_SECRET=<openssl rand -hex 32>
   ```

3. **Forgejo** must be allowed to call Tasklane: add its host to `FORGEJO__webhook__ALLOWED_HOST_LIST`
   (e.g. `tasklane`) and restart Forgejo.

4. **System webhook:** Site administration → Integrations → System webhooks → Add webhook → Forgejo.
   Target URL `http://tasklane:8080/api/webhooks/forgejo`, POST, `application/json`, the same secret, custom events
   **Create, Delete, Push, Pull request, Pull request synchronized**, branch filter `*`.

5. **Sync now** once (Settings → Integrations → Forgejo).

## Claude pull request review

When a pull request linked to a ticket is **opened**, Claude reviews it right after the Tasklane ticket card is
posted, before anyone merges:

- **Code:** bugs, regressions, security problems, risky changes and breaks of the repo's `CLAUDE.md`, reading the
  code around the diff, not only the diff.
- **Ticket:** what the linked ticket asks versus what the PR does (✅ / ⚠️ / ❌ / ➕ not in the ticket).

The review is posted as a **comment on the Forgejo PR** and as a **comment on the ticket** with a link to it. It only
comments: it never approves, requests changes or merges. Each commit is reviewed once.

**Re-review on push:** every push to an open PR (Forgejo's `synchronized` event) queues a new review of the new head.
The reviewer gets the previous review and opens with a *Since the review of `abc1234`* list (✅ fixed / ⚠️ partly /
❌ still open per earlier finding); its Code section then holds only new or still-open findings. When it is done, the
older review comment on the PR is folded into a collapsed "outdated" block pointing at the new one. Pushes that land
while a review is running are not lost: when the running review finishes and the PR head has moved, one follow-up
review of the latest head is queued. Several quick pushes therefore cost at most two reviews.

Turn reviews off per project in
Project settings → Forgejo. Anyone can ask for another review from the ✨ button on a PR in the ticket's
Development card; that one runs on *their* seat.

**Whose Claude:** the **PR author's own Claude seat** (Team plan). Each person links it once in
**Settings → Claude seat**: Tasklane runs `claude setup-token`, shows the sign-in link, and takes the code Claude
shows back (or a pasted `sk-ant-oat…` token). Tokens are encrypted with `TASKLANE_SECRET_KEY` and only used for runs
on that person's behalf. If the author hasn't linked a seat, the PR and the ticket get a "review skipped" note.
On the same page each person picks the **model**, **thinking** (adaptive / off) and **effort** for their reviews.

**Sandbox:** the reviewer gets a checkout of the PR head and only Read / Grep / Glob inside it: no shell, no edits,
no repository `.claude` settings or hooks, symlinks that point outside the checkout are removed, and its environment
holds nothing but the seat token. Known secrets are scrubbed from what it posts. At most
`TASKLANE_REVIEW_MAX_TURNS` (40) turns.
