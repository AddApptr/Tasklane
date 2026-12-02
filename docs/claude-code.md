# Using Tasklane from Claude Code / Claude Desktop

Tasklane ships an MCP server (`mcp/server.ts`) that exposes your issues, sprints and
Claude runs as tools. With it, Claude Code can plan sprints, pick up tickets, implement
them locally and update the tracker.

There are two ways Claude works on tickets:

| | Where it runs | Triggered by |
|---|---|---|
| **Server-side Claude** | On the Tasklane server, in a git worktree; pushes a branch and opens a PR | "Run with Claude" button, the trigger label, Slack `/tl run CORE-12`, or the `run_claude` MCP tool |
| **Local Claude Code** | On your machine, in your checkout | You, in a Claude Code session using the MCP tools below |

## 1. Create an API token

1. Open Tasklane → click your avatar → **Profile** → **API tokens**.
2. **New token**, name it (e.g. `claude-code-laptop`), copy the `tl_…` value. It is shown once.

The token acts as you: Claude can only see and change what you can.

## 2. Register the MCP server

### Claude Code

```bash
claude mcp add tasklane \
  --env TASKLANE_URL=https://tasklane.yourco.com \
  --env TASKLANE_TOKEN=tl_xxx \
  -- node /path/to/tasklane/mcp/server.ts
```

Add `--scope user` to make it available in every repository, or `--scope project` to write
it to the repo's `.mcp.json` (then keep the token out of git; see below).

Requirements: Node 24+ on the machine running Claude Code, and `npm install` in the
Tasklane checkout (the server uses `@modelcontextprotocol/sdk` and `zod`).

### `.mcp.json` / Claude Desktop

```json
{
  "mcpServers": {
    "tasklane": {
      "command": "node",
      "args": ["/path/to/tasklane/mcp/server.ts"],
      "env": {
        "TASKLANE_URL": "https://tasklane.yourco.com",
        "TASKLANE_TOKEN": "${TASKLANE_TOKEN}"
      }
    }
  }
}
```

For Claude Desktop, put the same block in `claude_desktop_config.json` (use the literal
token there, since Desktop does not expand `${…}`).

### Tools

| Tool | What it does |
|---|---|
| `list_projects` | Projects you can see |
| `get_project` | States/workflow, issue types, labels, sprints, members |
| `search_issues` | Filter by project, text, assignee (`me`), state category, labels, sprint, completion date (`completed_from` / `completed_to`, YYYY-MM-DD); rows carry `created_at`, `updated_at`, `completed_at`; `order: rank` returns the manual order, numbered |
| `completed_report` | Everything completed in a month (`november`, `2026-11`, `last month`) or date range, per developer with issue count and story points, plus overall and per-project totals; archived issues included |
| `get_issue` | Full issue: description, properties, created/updated/completed timestamps, state history, sub-issues, links, comments, Claude runs |
| `create_issue` / `update_issue` | Accepts names: type `Bug`, state `In Review`, labels, assignee emails, parent key, sprint `active` |
| `link_issues` / `unlink_issues` | Relate two issues, also across projects: `relates`, `blocks`, `blocked_by`, `duplicates`, `duplicated_by`; shown on both issues, linking twice is harmless. `create_issue` takes `links` too |
| `list_link_types` | The relation types and the label each side shows |
| `transition_issue` | Move by state name or category (`done`, `in progress`) |
| `move_issue` / `reorder_issues` | Manual order: place one issue before/after another, or put a list of keys into exactly that order in one call |
| `add_comment` | Markdown comment, `@handle` mentions |
| `list_cycles` / `get_active_sprint` | Sprints, and the active sprint grouped by state with points |
| `run_claude` / `get_claude_run` | Hand an issue to server-side Claude and poll the run |
| `log_work` | Log time on an issue |
| `list_repos` / `list_branches` | Forgejo repositories and their branches |
| `create_branch` | Create the issue's feature branch on Forgejo (`feature/<KEY>-<slug>` from the repo's default branch, unless told otherwise) and link it |
| `link_branch` | Link an existing branch (and PRs from it) to an issue |

`get_issue` also returns the issue's **development** section: Forgejo branches, commits and pull requests that
mention the key (see [forgejo.md](forgejo.md)). Claude can check it before creating a branch, so "start CORE-977"
reuses the branch someone already pushed instead of making a second one.

## 2b. Remote connector: claude.ai, Claude in Slack, mobile

The same tools are also served over Streamable HTTP at `/tasklane/mcp`, with OAuth 2.1
(dynamic client registration, PKCE S256, Google sign-in + consent). This is what claude.ai
custom connectors, Claude in Slack and the Claude apps need, since they can't run a local
stdio process.

If Tasklane runs on a private network, a public reverse proxy only needs to forward the connector paths:

| Public path | Purpose |
|---|---|
| `/tasklane/mcp` | MCP JSON-RPC. Accepts **connector (OAuth) tokens only**, never personal `tl_` tokens |
| `/tasklane/mcp/*` | `register`, `authorize`, `google/callback`, `authorize/approve`, `token` |
| `/.well-known/oauth-protected-resource/tasklane/mcp` | RFC 9728 metadata |
| `/.well-known/oauth-authorization-server/tasklane/mcp` | RFC 8414 metadata |

**Add it in claude.ai:** Settings → Connectors → Add custom connector →
`https://<public host>/tasklane/mcp`. Claude sends you to Google; sign in with your company
account, then approve on the consent page. The connector then appears in Claude in Slack too.

Rules:

- Only **existing, active** Tasklane users from `TASKLANE_GOOGLE_DOMAINS` can connect (sign in to
  Tasklane itself once first). The connector acts as you, with your project permissions.
- `run_claude` is **not** offered over the connector: Claude in claude.ai/Slack reads untrusted text, and a
  prompt injection must not be able to start a server-side run. Start runs from the issue page, the trigger
  label, `/tasklane run` in Slack, or the stdio server. `get_claude_run` is available.
- Tasklane does not rate-limit these routes itself. Do it at your proxy; a reasonable starting point is
  20 requests/minute per IP on `/tasklane/mcp/*` (register, sign-in, token) and 20 requests/second on
  `/tasklane/mcp`. Registered clients that never complete a sign-in are deleted after a day.
- Access tokens last 1 hour; refresh tokens last 30 days and rotate on every use.
- Clients may only register redirect URIs on `TASKLANE_MCP_REDIRECT_HOSTS`
  (default `claude.ai,claude.com,localhost,127.0.0.1`).
- Connected apps are listed under **Profile → API tokens** with a *connector* badge. Revoke one to
  disconnect it.
- The Google OAuth client must list `https://<public host>/tasklane/mcp/google/callback` as an
  authorized redirect URI.

## 3. Example prompts

- "Plan the active CORE sprint: list what's left, flag anything unestimated or unassigned, and suggest an order."
- "Implement CORE-12 locally, open a PR, then move it to In Review and comment the PR link."
- "Create a Bug in API: checkout requests time out above 2s under load, priority high, labels backend and performance, assign it to me, put it in the active sprint."
- "Break CORE-800 into sub-issues with estimates and create them under it."
- "Hand API-287 to server Claude in plan mode and show me the plan when it's done."
- "What did I finish this week? Log 90 minutes on WEB-694 for code review."

## 4. Porting Jira-based skills to Tasklane

If you have Claude skills that call the Atlassian MCP tools, swap the tool calls one for one; the
workflow logic (dependency ordering, approval gates, branch/PR flow) stays the same.

| Atlassian MCP tool | Tasklane MCP tool |
|---|---|
| `getVisibleJiraProjects` | `list_projects` |
| `getJiraProjectIssueTypesMetadata`, `getTransitionsForJiraIssue` | `get_project` (types + states) |
| `searchJiraIssuesUsingJql` | `search_issues` (or `get_active_sprint` for "sprint in openSprints()") |
| `getJiraIssue` | `get_issue` |
| `createJiraIssue` | `create_issue` |
| `editJiraIssue` | `update_issue` |
| `transitionJiraIssue` | `transition_issue` |
| `addCommentToJiraIssue` | `add_comment` |
| `addWorklogToJiraIssue` | `log_work` |
| `lookupJiraAccountId` | not needed: pass emails or `me` |

Notes when porting:

- **No `cloudId`.** Drop every `getAccessibleAtlassianResources` step.
- **JQL becomes structured filters.** `assignee = currentUser() AND statusCategory != Done`
  becomes `search_issues(assignee: "me", state_category: "backlog,unstarted,started")`.
  `labels = backend` becomes `label: ["backend"]` with `project`.
- **Descriptions are markdown**, not ADF. No `getContentFormatGuide` step.
- **Story points** are the `estimate` field. **Epics** are parents: set `parent: "CORE-800"`.
- **Skills that implement on a remote dev server** can call `run_claude` instead:
  server Claude clones the project's configured repo, works in a worktree, pushes a
  branch and opens the Bitbucket/GitHub PR itself.

A ready-made local implementation skill is in
[`docs/skills/tasklane-implement/SKILL.md`](skills/tasklane-implement/SKILL.md). Install it:

```bash
mkdir -p ~/.claude/skills && cp -r docs/skills/tasklane-implement ~/.claude/skills/
```

Then in any repo: `/tasklane-implement CORE-12`.
