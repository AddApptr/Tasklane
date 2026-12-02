import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import crypto from 'node:crypto';
import { config } from './config.ts';

export const db = new DatabaseSync(process.env.TASKLANE_DB ?? config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

type Params = Record<string, SQLInputValue> | SQLInputValue[];

function bind(params?: Params): SQLInputValue[] | [Record<string, SQLInputValue>] {
  if (!params) return [];
  return Array.isArray(params) ? params : [params];
}

const cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
function stmt(sql: string) {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

export function all<T = any>(sql: string, params?: Params): T[] {
  return stmt(sql).all(...(bind(params) as SQLInputValue[])) as T[];
}
export function get<T = any>(sql: string, params?: Params): T | undefined {
  return stmt(sql).get(...(bind(params) as SQLInputValue[])) as T | undefined;
}
export function run(sql: string, params?: Params) {
  return stmt(sql).run(...(bind(params) as SQLInputValue[]));
}

let txDepth = 0;
export function tx<T>(fn: () => T): T {
  if (txDepth > 0) return fn();
  txDepth++;
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    txDepth--;
  }
}

export const id = () => crypto.randomUUID();
export const now = () => new Date().toISOString();

/** Insert a row from a plain object, returning the object. */
export function insert<T extends Record<string, any>>(table: string, row: T): T {
  const keys = Object.keys(row).filter((k) => row[k] !== undefined);
  run(
    `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((k) => '$' + k).join(',')})`,
    Object.fromEntries(keys.map((k) => [k, toSql(row[k])])),
  );
  return row;
}

/** Update whitelisted columns of a row by id. */
export function update(table: string, rowId: string, patch: Record<string, any>) {
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  run(
    `UPDATE ${table} SET ${keys.map((k) => `${k} = $${k}`).join(', ')} WHERE id = $__id`,
    { ...Object.fromEntries(keys.map((k) => [k, toSql(patch[k])])), __id: rowId },
  );
}

function toSql(v: any): SQLInputValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

const migrations: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member','guest')),
    color TEXT NOT NULL DEFAULT '#6366f1',
    slack_user_id TEXT,
    jira_account_id TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    is_bot INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL,
    last_used_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL COLLATE NOCASE,
    role TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    project_ids TEXT NOT NULL DEFAULT '[]',
    invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    expires_at TEXT NOT NULL,
    accepted_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#6366f1',
    lead_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_private INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    issue_seq INTEGER NOT NULL DEFAULT 0,
    estimate_scale TEXT NOT NULL DEFAULT 'fibonacci',
    -- Slack
    slack_webhook_url TEXT,
    slack_channel_id TEXT,
    slack_events TEXT NOT NULL DEFAULT '["issue.created","issue.state","issue.assigned","comment.created","claude.finished"]',
    -- Claude execution
    repo_url TEXT,
    repo_path TEXT,
    default_branch TEXT NOT NULL DEFAULT 'main',
    claude_instructions TEXT NOT NULL DEFAULT '',
    claude_min_role TEXT NOT NULL DEFAULT 'member',
    claude_trigger_label_id TEXT,
    claude_done_state_id TEXT,
    claude_open_pr INTEGER NOT NULL DEFAULT 1,
    intake_enabled INTEGER NOT NULL DEFAULT 1,
    auto_archive_months INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE TABLE project_members (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('admin','member','viewer')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, user_id)
  );
  CREATE TABLE states (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('backlog','unstarted','started','completed','cancelled')),
    position REAL NOT NULL
  );
  CREATE TABLE issue_types (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'task',
    color TEXT NOT NULL,
    is_epic INTEGER NOT NULL DEFAULT 0,
    is_subtask INTEGER NOT NULL DEFAULT 0,
    position REAL NOT NULL
  );
  CREATE TABLE labels (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    UNIQUE (project_id, name)
  );
  CREATE TABLE cycles (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','completed')),
    start_date TEXT,
    end_date TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE issues (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    type_id TEXT REFERENCES issue_types(id) ON DELETE SET NULL,
    state_id TEXT NOT NULL REFERENCES states(id),
    priority TEXT NOT NULL DEFAULT 'none' CHECK (priority IN ('urgent','high','medium','low','none')),
    estimate REAL,
    reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    parent_id TEXT REFERENCES issues(id) ON DELETE SET NULL,
    cycle_id TEXT REFERENCES cycles(id) ON DELETE SET NULL,
    start_date TEXT,
    due_date TEXT,
    position REAL NOT NULL DEFAULT 0,
    external_key TEXT,
    -- Intake (triage): pending issues are hidden from boards until accepted.
    intake_status TEXT CHECK (intake_status IN ('pending','accepted','declined','snoozed','duplicate')),
    intake_source TEXT,
    snoozed_until TEXT,
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    UNIQUE (project_id, number)
  );
  CREATE INDEX issues_state ON issues(project_id, state_id);
  CREATE INDEX issues_cycle ON issues(cycle_id);
  CREATE INDEX issues_parent ON issues(parent_id);
  CREATE INDEX issues_external ON issues(external_key);
  CREATE TABLE issue_assignees (
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (issue_id, user_id)
  );
  CREATE INDEX assignees_user ON issue_assignees(user_id);
  CREATE TABLE issue_labels (
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (issue_id, label_id)
  );
  CREATE TABLE issue_watchers (
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (issue_id, user_id)
  );
  CREATE TABLE issue_links (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('blocks','relates','duplicates')),
    created_at TEXT NOT NULL,
    UNIQUE (source_id, target_id, kind)
  );
  CREATE TABLE comments (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'web',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX comments_issue ON comments(issue_id, created_at);
  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    uploader_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE activities (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    field TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX activities_issue ON activities(issue_id, created_at);
  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    issue_id TEXT REFERENCES issues(id) ON DELETE CASCADE,
    actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    read_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX notifications_user ON notifications(user_id, read_at, created_at);

  CREATE TABLE claude_runs (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    triggered_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
    mode TEXT NOT NULL DEFAULT 'implement',
    extra_instructions TEXT NOT NULL DEFAULT '',
    branch TEXT,
    pr_url TEXT,
    summary TEXT,
    error TEXT,
    cost_usd REAL,
    num_turns INTEGER,
    session_id TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
  );
  CREATE INDEX claude_runs_issue ON claude_runs(issue_id, created_at);
  CREATE TABLE claude_run_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES claude_runs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX claude_run_events_run ON claude_run_events(run_id, id);

  -- Plane-style modules: feature groupings that cut across sprints.
  CREATE TABLE modules (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('backlog','planned','in_progress','paused','completed','cancelled')),
    lead_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    start_date TEXT,
    target_date TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE issue_modules (
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
    PRIMARY KEY (issue_id, module_id)
  );
  -- Saved views: a filter set + layout, private or shared with the project.
  CREATE TABLE views (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    filters TEXT NOT NULL DEFAULT '{}',
    layout TEXT NOT NULL DEFAULT 'list',
    shared INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  -- Pages: lightweight project wiki/docs in markdown.
  CREATE TABLE pages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES pages(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_private INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE TABLE worklogs (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    minutes INTEGER NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    logged_on TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE comment_reactions (
    comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    PRIMARY KEY (comment_id, user_id, emoji)
  );
  CREATE TABLE webhooks (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    events TEXT NOT NULL DEFAULT '["*"]',
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    active INTEGER NOT NULL DEFAULT 1,
    last_status INTEGER,
    last_error TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE import_jobs (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    status TEXT NOT NULL,
    progress TEXT NOT NULL DEFAULT '',
    log TEXT NOT NULL DEFAULT '',
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    finished_at TEXT
  );
  `,
  `
  ALTER TABLE users ADD COLUMN google_sub TEXT;
  CREATE UNIQUE INDEX users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL;
  `,
  `
  -- Aggregated boards: a project whose board shows the issues of other projects (JSON array of project ids).
  ALTER TABLE projects ADD COLUMN source_project_ids TEXT;
  -- The Jira "Core Management" board is an aggregate of Core and Demand Side Platform.
  UPDATE projects SET source_project_ids = json_array((SELECT id FROM projects WHERE key = 'CORE'), (SELECT id FROM projects WHERE key = 'DSP'))
   WHERE key = 'COM'
     AND NOT EXISTS (SELECT 1 FROM issues WHERE project_id = projects.id)
     AND EXISTS (SELECT 1 FROM projects WHERE key = 'CORE')
     AND EXISTS (SELECT 1 FROM projects WHERE key = 'DSP');
  `,
  `
  -- Google profile picture (from the ID token's \`picture\` claim, refreshed on every Google sign-in).
  ALTER TABLE users ADD COLUMN avatar_url TEXT;
  -- Per-user email notification preferences (JSON: { enabled: bool, kinds: { assigned: bool, ... } }); NULL = defaults.
  ALTER TABLE users ADD COLUMN email_prefs TEXT;
  `,
  `
  -- Board appearance (Jira-style project avatar + board background).
  -- icon: 'emoji:<char>' | 'lucide:<IconName>' | 'image:<asset id>' | NULL (key initials on the project colour)
  -- background: 'preset:<name>' | 'color:#rrggbb' | 'image:<asset id>' | NULL (plain)
  ALTER TABLE projects ADD COLUMN icon TEXT;
  ALTER TABLE projects ADD COLUMN background TEXT;
  CREATE TABLE project_assets (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('icon','background')),
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    uploader_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );
  `,
  `
  -- Remote MCP connector (claude.ai / Claude in Slack): OAuth 2.1 clients and the tokens issued to them.
  -- OAuth access tokens live in api_tokens (kind 'oauth') so they authenticate like personal tokens,
  -- but expire and carry a rotating refresh token.
  CREATE TABLE oauth_clients (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    redirect_uris TEXT NOT NULL,
    auth_method TEXT NOT NULL,
    secret_hash TEXT,
    created_at TEXT NOT NULL
  );
  ALTER TABLE api_tokens ADD COLUMN kind TEXT NOT NULL DEFAULT 'personal';
  ALTER TABLE api_tokens ADD COLUMN expires_at TEXT;
  ALTER TABLE api_tokens ADD COLUMN oauth_client_id TEXT REFERENCES oauth_clients(id) ON DELETE CASCADE;
  ALTER TABLE api_tokens ADD COLUMN refresh_hash TEXT;
  ALTER TABLE api_tokens ADD COLUMN refresh_expires_at TEXT;
  CREATE UNIQUE INDEX api_tokens_refresh ON api_tokens(refresh_hash) WHERE refresh_hash IS NOT NULL;
  `,
  `
  -- When an OAuth client last got tokens; clients that never did are pruned after a day (registration spam).
  ALTER TABLE oauth_clients ADD COLUMN used_at TEXT;
  UPDATE oauth_clients SET used_at = created_at WHERE id IN (SELECT oauth_client_id FROM api_tokens WHERE oauth_client_id IS NOT NULL);
  `,
  `
  -- Reporters are participants (as in Jira): they watch their issues. Backfill for imported issues filed by someone else.
  INSERT OR IGNORE INTO issue_watchers (issue_id, user_id) SELECT id, reporter_id FROM issues WHERE reporter_id IS NOT NULL;
  `,
  `
  -- Forgejo integration (services/forgejo.ts): branches, commits and pull requests linked to issues by key.
  CREATE TABLE dev_links (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('branch','commit','pr')),
    repo TEXT NOT NULL,                -- owner/name
    ref TEXT NOT NULL,                 -- branch name | commit sha | PR number
    title TEXT NOT NULL DEFAULT '',    -- branch name | commit subject | PR title
    url TEXT,
    author_name TEXT,
    author_email TEXT,
    state TEXT,                        -- PR: open | merged | closed
    head TEXT,                         -- PR source branch | branch a commit was found on
    base TEXT,                         -- PR target branch | branch a new branch was cut from
    sha TEXT,
    occurred_at TEXT,
    source TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto','manual')),
    dismissed INTEGER NOT NULL DEFAULT 0, -- removed by hand: automatic matching leaves it hidden
    extra TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (issue_id, kind, repo, ref)
  );
  CREATE INDEX dev_links_ref ON dev_links(kind, repo COLLATE NOCASE, ref);
  CREATE TABLE dev_repos (
    full_name TEXT PRIMARY KEY COLLATE NOCASE,
    html_url TEXT NOT NULL,
    default_branch TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  -- Per project: the repo "Create branch" suggests, and which state an issue moves to when its PR opens/merges/closes.
  ALTER TABLE projects ADD COLUMN dev_repo TEXT;
  ALTER TABLE projects ADD COLUMN dev_sync_states INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE projects ADD COLUMN dev_state_pr_opened_id TEXT REFERENCES states(id) ON DELETE SET NULL;
  ALTER TABLE projects ADD COLUMN dev_state_pr_merged_id TEXT REFERENCES states(id) ON DELETE SET NULL;
  ALTER TABLE projects ADD COLUMN dev_state_pr_closed_id TEXT REFERENCES states(id) ON DELETE SET NULL;
  UPDATE projects SET
    dev_state_pr_opened_id = (SELECT id FROM states s WHERE s.project_id = projects.id AND s.name = 'In Review' COLLATE NOCASE LIMIT 1),
    dev_state_pr_merged_id = (SELECT id FROM states s WHERE s.project_id = projects.id AND s.name = 'Pending' COLLATE NOCASE LIMIT 1),
    dev_state_pr_closed_id = (SELECT id FROM states s WHERE s.project_id = projects.id AND s.name = 'In Progress' COLLATE NOCASE LIMIT 1);
  `,
  `
  -- Claude seats (services/seats.ts): each person's own Claude Code token, encrypted with TASKLANE_SECRET_KEY.
  CREATE TABLE claude_seats (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token_enc TEXT NOT NULL,
    hint TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    last_used_at TEXT,
    last_error TEXT
  );
  -- Pull request reviews (services/review.ts) run as claude_runs with mode 'review'.
  ALTER TABLE claude_runs ADD COLUMN issue_ids TEXT;
  ALTER TABLE claude_runs ADD COLUMN seat_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE claude_runs ADD COLUMN pr_repo TEXT;
  ALTER TABLE claude_runs ADD COLUMN pr_number INTEGER;
  ALTER TABLE claude_runs ADD COLUMN pr_sha TEXT;
  ALTER TABLE claude_runs ADD COLUMN comment_url TEXT;
  CREATE INDEX claude_runs_pr ON claude_runs(pr_repo, pr_number) WHERE pr_repo IS NOT NULL;
  -- Per project: review newly opened pull requests automatically.
  ALTER TABLE projects ADD COLUMN dev_claude_review INTEGER NOT NULL DEFAULT 1;
  -- Per person: how reviews on their seat run. NULL = workspace default.
  CREATE TABLE claude_review_prefs (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    model TEXT,
    thinking TEXT CHECK (thinking IN ('adaptive','off')),
    effort TEXT CHECK (effort IN ('low','medium','high','xhigh','max')),
    updated_at TEXT NOT NULL
  );
  `,
  `
  -- The review's comment on the PR: posted as an "in progress" card, then edited into the review.
  ALTER TABLE claude_runs ADD COLUMN comment_id INTEGER;
  -- Branches created through the API arrived as refs/heads/<name> and were linked a second time under that name.
  DELETE FROM dev_links WHERE kind = 'branch' AND ref LIKE 'refs/heads/%';
  `,
  `
  -- An epic's own colour (#rrggbb), shown wherever its issues carry it. NULL = a colour derived from its id.
  ALTER TABLE issues ADD COLUMN color TEXT;
  `,
];

function migrate() {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const row = db.prepare('SELECT MAX(version) AS v FROM _migrations').get() as { v: number | null };
  const current = row?.v ?? 0;
  for (let i = current; i < migrations.length; i++) {
    tx(() => {
      db.exec(migrations[i]);
      run('INSERT INTO _migrations (version, applied_at) VALUES (?, ?)', [i + 1, now()]);
    });
  }
}
migrate();

export function getSetting(key: string): string | null {
  return get<{ value: string | null }>('SELECT value FROM settings WHERE key = ?', [key])?.value ?? null;
}
export function setSetting(key: string, value: string | null) {
  run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}
