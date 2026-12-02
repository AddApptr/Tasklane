import path from 'node:path';
import fs from 'node:fs';

// Minimal .env loader so a bare `npm start` picks up local config.
// Skipped under `node --test` so a developer's local .env can't change what the tests exercise.
const envFile = path.resolve('.env');
if (!process.env.NODE_TEST_CONTEXT && fs.existsSync(envFile) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envFile);
}

const env = process.env;
const dataDir = path.resolve(env.TASKLANE_DATA_DIR ?? 'data');
fs.mkdirSync(dataDir, { recursive: true });

export const config = {
  port: Number(env.PORT ?? 8080),
  host: env.HOST ?? '0.0.0.0',
  /** Public URL used in Slack messages, invite links and PR descriptions. */
  baseUrl: (env.TASKLANE_BASE_URL ?? `http://localhost:${env.PORT ?? 8080}`).replace(/\/$/, ''),
  dataDir,
  dbPath: path.join(dataDir, 'tasklane.db'),
  uploadsDir: path.join(dataDir, 'uploads'),
  reposDir: path.join(dataDir, 'repos'),
  worktreesDir: path.join(dataDir, 'worktrees'),
  secureCookies: env.TASKLANE_SECURE_COOKIES === 'true',
  /** Model used for AI assist and for Claude execution runs. */
  claudeModel: env.TASKLANE_CLAUDE_MODEL ?? 'claude-opus-5-5',
  /** Max Claude execution runs in parallel across the instance. */
  claudeConcurrency: Number(env.TASKLANE_CLAUDE_CONCURRENCY ?? 2),
  /** Hard USD cap per Claude execution run (passed to the Agent SDK). */
  claudeMaxBudgetUsd: Number(env.TASKLANE_CLAUDE_MAX_BUDGET_USD ?? 10),
  claudeMaxTurns: Number(env.TASKLANE_CLAUDE_MAX_TURNS ?? 200),
};

for (const dir of [config.uploadsDir, config.reposDir, config.worktreesDir]) {
  fs.mkdirSync(dir, { recursive: true });
}
