import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, get, id, insert, now } from '../db.ts';
import { HttpError, requireOrgAdmin } from '../auth.ts';
import { listJiraProjects, normalizeJiraSite, runJiraImport } from '../services/jira.ts';

const credentials = z.object({ site: z.string().min(1), email: z.string().min(3), apiToken: z.string().min(1) });

export default async function importRoutes(app: FastifyInstance) {
  /** List the Jira projects visible to the given credentials so the UI can offer checkboxes. */
  app.post('/api/import/jira/projects', async (req) => {
    requireOrgAdmin(req);
    const body = credentials.parse(req.body);
    try {
      return await listJiraProjects(body.site, body.email, body.apiToken);
    } catch (e: any) {
      throw new HttpError(400, e?.message ?? 'Could not reach Jira');
    }
  });

  app.post('/api/import/jira', async (req) => {
    const me = requireOrgAdmin(req);
    const body = credentials.extend({ projectKeys: z.array(z.string().min(1)).min(1), includeDone: z.boolean().default(true) }).parse(req.body);
    const site = normalizeJiraSite(body.site);
    if (get(`SELECT 1 FROM import_jobs WHERE status IN ('queued','running')`)) throw new HttpError(409, 'An import is already running');
    const jobId = id();
    // The API token lives only in memory for the duration of the job.
    insert('import_jobs', { id: jobId, source: `jira:${site} ${body.projectKeys.join(',')}`, status: 'queued', created_by: me.id, created_at: now() });
    void runJiraImport(jobId, { site, email: body.email, apiToken: body.apiToken, projectKeys: body.projectKeys, includeDone: body.includeDone, createdBy: me });
    return { jobId };
  });

  app.get('/api/import/jobs', async (req) => {
    requireOrgAdmin(req);
    return all('SELECT id, source, status, progress, created_by, created_at, finished_at FROM import_jobs ORDER BY created_at DESC LIMIT 50');
  });

  app.get<{ Params: { id: string } }>('/api/import/jobs/:id', async (req) => {
    requireOrgAdmin(req);
    const job = get('SELECT * FROM import_jobs WHERE id = ?', [req.params.id]);
    if (!job) throw new HttpError(404, 'Import job not found');
    return job;
  });
}
