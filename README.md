<p align="center">
  <img src="docs/images/logo.svg" width="96" height="96" alt="Tasklane logo">
</p>

<h1 align="center">Tasklane</h1>

<p align="center">
  <strong>The self-hosted issue tracker where Claude implements the ticket and opens the pull request.</strong><br>
  An open-source alternative to Jira, with Slack and Claude built in.
</p>

<p align="center">
  <a href="https://github.com/AddApptr/Tasklane/actions/workflows/ci.yml"><img src="https://github.com/AddApptr/Tasklane/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="License: Apache 2.0"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2024-brightgreen" alt="Node 24 or newer">
  <img src="https://img.shields.io/badge/deploy-docker%20compose-2496ed" alt="Deploys with Docker Compose">
</p>

<p align="center">
  <a href="#quick-start-docker-compose">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#claude">Claude</a> ·
  <a href="#moving-off-jira">Jira import</a> ·
  <a href="docs/claude-code.md">MCP</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

![Kanban board with issues grouped by workflow state](docs/images/board.png)

| | |
|---|---|
| ![Issue page with description, Claude assist panel, details and time tracking](docs/images/issue.png) | ![Sprint board with burndown chart](docs/images/sprint.png) |
| **Issues** with a Claude panel to refine, break down, estimate and implement | **Sprints** with a burndown chart |
| ![Timeline view with draggable bars per issue](docs/images/timeline.png) | ![List view in dark mode](docs/images/list-dark.png) |
| **Timeline** to schedule work by dragging | **List** layout, in dark mode |

## Why Tasklane

- **Claude does the work, not just the writing.** Hand an issue to Claude and it implements it in an isolated git worktree, runs the tests, pushes a branch, opens a GitHub or Bitbucket PR and reports back on the issue with the cost and a live log.
- **One container, one SQLite file.** No Postgres, Redis or queue to operate. `docker compose up` and you are running; back up a single volume.
- **Migrate from Jira without losing history.** The importer brings projects, workflows, sprints, epics, story points, comments and people, and keeps your issue numbers.
- **Works where your team already is.** Slack slash commands and notifications, plus an MCP server so Claude Code, Claude Desktop and claude.ai can read and update the tracker.
- **Everything you expect from a tracker.** Boards, sprints with burndown, epics, timeline, calendar, intake triage, wiki pages, analytics, roles and private projects.

## Features

| Area | What you get |
|---|---|
| Work items | Issues with keys (`CORE-123`), per-project **issue types** (Task, Bug, Story, Epic, Sub-task, plus your own such as Research or Maintenance), configurable **workflow states** grouped into Backlog / Unstarted / Started / Completed / Cancelled, priority, multiple assignees, **labels**, **estimates** (Fibonacci, linear, T-shirt or hours), start/due dates, parent/sub-issues and epics, relations (blocks, relates, duplicates), attachments, watchers, @mentions, emoji reactions, time tracking (worklogs), activity history |
| Layouts | **List**, **Kanban board** (drag & drop across states, priorities, assignees…), **Spreadsheet**, **Calendar**, **Timeline/Gantt**; group by, order by and display options; filters |
| Planning | **Sprints (cycles)** with a backlog, drag-to-plan, start/complete (carry over unfinished work) and a **burndown** chart. **Epics** group features across sprints, with progress |
| Intake | Triage queue: requests from guests, viewers and Slack users land in Intake to be accepted, declined, snoozed or marked as duplicate |
| Docs | **Pages**: a per-project markdown wiki with nesting, private pages and autosave |
| Insight | **Analytics** by state, assignee workload, priority, labels and type, plus created vs closed trend; Home dashboard; Inbox notifications |
| People | **Google sign-in** limited to your company's Workspace domains, or password sign-in; workspace roles **owner / admin / member / guest**; project roles **admin / member / viewer**; private projects; invite links; deactivation; personal **API tokens** |
| Slack | Channel notifications, assignment DMs, `/tasklane` slash command (create with AI drafting, show, mine, search, move, assign, comment, run Claude), buttons, link unfurls, `@Tasklane` mentions |
| Claude | **AI assist**: draft from rough notes, refine description, break into sub-issues, estimate from team history, summarise a thread. **Execution**: Claude implements the issue in an isolated git worktree, runs the tests, commits, pushes a branch, opens a **GitHub or Bitbucket PR**, comments back with a summary, cost and live log, and moves the issue. Trigger it from the issue, a label, Slack, or the MCP tools |
| Integrations | **Jira Cloud importer** (projects, statuses, types, epics, sprints, story points, labels/components, links, comments, users), **MCP server** for Claude Code / Claude Desktop, signed outgoing **webhooks**, REST API |
| Forgejo | Links **branches, commits and pull requests** to issues by key, moves issues as PRs open, merge and close, creates feature branches from an issue, and runs a **Claude review** on each pull request using the author's own Claude seat. See [docs/forgejo.md](docs/forgejo.md) |
| UX | ⌘K command palette, keyboard shortcuts (`C` new issue, `G` then `B/L/C/I/M/P`), live updates over SSE, dark mode, issue peek panel |

## Quick start (Docker Compose)

```bash
cp .env.example .env              # set TASKLANE_BASE_URL and, optionally, ANTHROPIC_API_KEY and Google sign-in
docker compose up -d --build
open http://localhost:8080        # create the owner account (or sign in with Google if configured)
```

For HTTPS with automatic certificates, set `TASKLANE_DOMAIN` and `TASKLANE_SECURE_COOKIES=true` in `.env`, then run `docker compose --profile tls up -d`.

### Google sign-in

Out of the box, the first visitor creates the owner account with an email and password. To use Google instead, limit sign-in to Google Workspace accounts on `TASKLANE_GOOGLE_DOMAINS`. Personal Gmail accounts and other domains are rejected; the domain is checked against the ID token's `hd` claim, not only the email address.

1. Google Cloud Console → **APIs & Services → Credentials**: create a *Web application* OAuth client and add the redirect URI `<TASKLANE_BASE_URL>/api/auth/google/callback`.
2. In `.env`, set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TASKLANE_GOOGLE_DOMAINS=yourcompany.com` and `TASKLANE_OWNER_EMAILS=you@yourcompany.com`.
3. Colleagues sign in and are created as members (`TASKLANE_GOOGLE_DEFAULT_ROLE`). Owners and admins change roles under **Settings → Members**; deactivated people can't sign back in.
4. People outside the domain (agencies, contractors) need an **invite link**, which lets them sign in with that exact Google account as a guest.

When Google is configured, password sign-in is off. Set `TASKLANE_PASSWORD_LOGIN=true` to keep it as a fallback.

All state lives in the `tasklane-data` volume (`/data`): the SQLite database, uploads, repo clones and Claude worktrees. Back it up with:

```bash
docker compose exec tasklane node -e "require('node:sqlite').backup(new (require('node:sqlite').DatabaseSync)('/data/tasklane.db'), '/data/backup.db')"
docker compose cp tasklane:/data/backup.db ./tasklane-$(date +%F).db
```

## Moving off Jira

1. **Settings → Import → Jira**. Enter your site (`yourcompany` or `https://yourcompany.atlassian.net`), your email and an [Atlassian API token](https://id.atlassian.com/manage-profile/security/api-tokens), then pick projects.
   Or from the CLI: `docker compose exec tasklane node server/cli/import-jira.ts --site yourcompany --email you@co.com --token $JIRA_API_TOKEN --projects CORE,API`
2. Issue numbers are kept (`CORE-951` stays `CORE-951`). Statuses, issue types, epics and parents, sprints, story points, labels and components, links and comments all come across. Re-running the import is safe; it skips issues it has already imported.
3. Jira users become inactive placeholders. **Settings → Members → Invite** the same email and their history is attached to the account when they accept.

## Slack

1. **Settings → Integrations → Slack** shows a ready-to-paste Slack app manifest with your URLs filled in. Create the app from it at <https://api.slack.com/apps>, install it, and paste the **bot token** and **signing secret**.
2. Per project (**Project settings → Slack**): either an incoming-webhook URL or a channel ID for the bot, and which events to post.
3. In Slack: `/tasklane create CORE the bidder times out under load` drafts a well-formed issue with Claude; `/tasklane run CORE-12` sends it to Claude; `/tasklane help` lists everything.

Slack users are matched to Tasklane users by email, or by the Slack member ID set in the user's profile.

## Claude

Set `ANTHROPIC_API_KEY` (or add a key in **Settings → Integrations → Claude**). AI assist works straight away.

To let Claude **execute** issues, open **Project settings → Claude** and set:

- **Repository**: an `https://` or `git@` URL. Tasklane clones it into `/data/repos`. Alternatively, an absolute path to a checkout mounted into the container.
- **Git credentials**: a GitHub token, or a Bitbucket email + API token (**Settings → Integrations → Git hosting**), used to push and open PRs. For `git@` remotes, mount an SSH key (see `docker-compose.yml`).
- **Optional settings**: project instructions (a CLAUDE.md addendum), who may run Claude, a **trigger label** that auto-starts a run, and the state to move the issue to once the PR is open.

Each run gets its own git worktree on a `tasklane/<key>-<slug>` branch. Re-running an issue continues on the same branch and PR, so you can iterate by adding comments and clicking **Implement** again. **Plan only** mode is read-only and posts an implementation plan instead. Runs are capped by `TASKLANE_CLAUDE_MAX_BUDGET_USD` and `TASKLANE_CLAUDE_MAX_TURNS`, and concurrency by `TASKLANE_CLAUDE_CONCURRENCY`.

> **Security:** implement-mode runs execute with permission prompts disabled, because nobody is there to answer them. They can run any command inside the container, with your repo credentials. Keep the container unprivileged (the image runs as `node`), use tokens scoped to the repos Claude should touch, restrict **who can run Claude** per project, and review every PR before merging.

### Claude Code / MCP

`mcp/server.ts` exposes Tasklane to Claude Code and Claude Desktop: search, get, create, update and transition issues, comment, sprints, run Claude, and log work. See [docs/claude-code.md](docs/claude-code.md), which also covers porting Jira-based skills, and [docs/skills/tasklane-implement/SKILL.md](docs/skills/tasklane-implement/SKILL.md).

```bash
claude mcp add tasklane --env TASKLANE_URL=https://tasklane.yourco.com --env TASKLANE_TOKEN=tl_xxx -- node /path/to/tasklane/mcp/server.ts
```

The same tools are also served as a **remote OAuth connector** at `/tasklane/mcp` for claude.ai, Claude in Slack and the Claude apps. All its routes live under that one prefix, so you can keep Tasklane on a private network and publish only the connector through a reverse proxy (see [docs/claude-code.md](docs/claude-code.md#2b-remote-connector-claudeai-claude-in-slack-mobile)).

## Email notifications

Every Inbox notification can also be emailed, with per-user switches under **Settings → Email notifications**. Tasklane hands messages to an HTTP mail relay you run: set `MAILER_URL`, `MAILER_API_KEY` and `TASKLANE_EMAIL_USERS` (see `.env.example` for the request format). Native SMTP is not supported yet.

## API & webhooks

Every UI action goes through the JSON API under `/api`. Authenticate with a personal token (**Profile → API tokens**) as `Authorization: Bearer tl_…`. Useful endpoints:

- `GET /api/issues?project=CORE&assignee=me&category=started&label=<id>&cycle=active&q=text`
- `POST /api/projects/CORE/issues`, `PATCH /api/issues/CORE-12`, `POST /api/issues/CORE-12/comments`
- `POST /api/issues/CORE-12/claude/runs {"mode":"implement"}`

Outgoing webhooks (**Settings → Integrations → Webhooks**) POST every event as JSON. Each request is signed with `X-Tasklane-Signature: sha256=<HMAC-SHA256(body, secret)>`.

## Development

```bash
npm install
npm run dev          # API on :8080 (node --watch) + Vite on :5173 with /api proxied
npm test             # ignores your local .env; API, permissions, Slack signature, Jira ADF and Claude runner pipeline tests
npm run typecheck
```

Stack: Node 26 (runs TypeScript natively), Fastify, built-in `node:sqlite` (WAL), React 19 + Vite + Tailwind 4, TanStack Query, dnd-kit, the Anthropic TypeScript SDK (AI assist, structured outputs) and the Claude Agent SDK (execution).

| Path | Contents |
|---|---|
| `server/db.ts` | Schema, migrations and SQL helpers |
| `server/auth.ts` | Sessions, API tokens, roles and permissions |
| `server/services/issues.ts` | Issue domain logic: activity, notifications, events |
| `server/services/{ai,runner,slack,jira,git,webhooks}.ts` | Integrations |
| `server/routes/*` | HTTP API |
| `web/src` | SPA: `App.tsx` shell, `pages/*`, `components/*` |
| `mcp/server.ts` | MCP server |

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

Tasklane depends on the Claude Agent SDK and the Anthropic SDK, which are distributed under Anthropic's own terms.

## License

[Apache License 2.0](LICENSE).

---

Built and maintained by [Gravite](https://gravite.net).
