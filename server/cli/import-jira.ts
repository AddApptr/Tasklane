// Usage: node server/cli/import-jira.ts --site acme --email you@acme.com --token $JIRA_TOKEN --projects CORE,DSP [--skip-done] [--update]
// --update also refreshes issues imported earlier that changed in Jira since (Jira wins unless edited in Tasklane later).
import { parseArgs } from 'node:util';
import { get, id, insert, now } from '../db.ts';
import type { User } from '../auth.ts';
import { normalizeJiraSite, runJiraImport } from '../services/jira.ts';

const { values } = parseArgs({
  options: {
    site: { type: 'string' },
    email: { type: 'string' },
    token: { type: 'string', default: process.env.JIRA_API_TOKEN },
    projects: { type: 'string' },
    'skip-done': { type: 'boolean', default: false },
    update: { type: 'boolean', default: false },
  },
});

if (!values.site || !values.email || !values.token || !values.projects) {
  console.error('Usage: node server/cli/import-jira.ts --site <site> --email <email> --token <api token> --projects KEY1,KEY2 [--skip-done] [--update]');
  process.exit(1);
}

const owner = get<User>(`SELECT * FROM users WHERE role = 'owner' AND active = 1 AND is_bot = 0 ORDER BY created_at LIMIT 1`);
if (!owner) {
  console.error('No workspace owner yet: start the server and complete the first-run setup first.');
  process.exit(1);
}

const site = normalizeJiraSite(values.site);
const projectKeys = values.projects.split(',').map((k) => k.trim()).filter(Boolean);
const jobId = id();
insert('import_jobs', { id: jobId, source: `jira:${site} ${projectKeys.join(',')}`, status: 'queued', created_by: owner.id, created_at: now() });

let lastProgress = '';
let lastLogLen = 0;
const timer = setInterval(() => {
  const job = get<{ progress: string; log: string }>('SELECT progress, log FROM import_jobs WHERE id = ?', [jobId]);
  if (!job) return;
  if (job.log.length > lastLogLen) {
    process.stdout.write(job.log.slice(lastLogLen ? lastLogLen + 1 : 0) + '\n');
    lastLogLen = job.log.length;
  }
  if (job.progress !== lastProgress) {
    console.log(`… ${job.progress}`);
    lastProgress = job.progress;
  }
}, 1000);

await runJiraImport(jobId, { site, email: values.email, apiToken: values.token, projectKeys, includeDone: !values['skip-done'], updateExisting: values.update, createdBy: owner });
clearInterval(timer);
const job = get<{ status: string; log: string }>('SELECT status, log FROM import_jobs WHERE id = ?', [jobId])!;
if (job.log.length > lastLogLen) console.log(job.log.slice(lastLogLen ? lastLogLen + 1 : 0));
console.log(`Import ${job.status}`);
process.exit(job.status === 'succeeded' ? 0 : 1);
