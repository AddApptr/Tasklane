import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { all, get, getSetting } from '../db.ts';
import { HttpError } from '../auth.ts';
import { config } from '../config.ts';
import { issueKey, type IssueRow, type ProjectRow } from './issues.ts';

export const anthropicApiKey = () => process.env.ANTHROPIC_API_KEY || getSetting('anthropic_api_key');
export const claudeModel = () => getSetting('claude_model') || config.claudeModel;

let cached: { key: string; client: Anthropic } | null = null;
function client(): Anthropic {
  const key = anthropicApiKey();
  if (!key) throw new HttpError(400, 'Claude is not configured: set ANTHROPIC_API_KEY or add a key in Workspace settings → Claude');
  if (cached?.key !== key) cached = { key, client: new Anthropic({ apiKey: key }) };
  return cached.client;
}

const SYSTEM = `You help a software team manage work in their issue tracker (Tasklane).
Write in clear, concise engineering language. Use GitHub-flavoured markdown for descriptions.
Never invent facts about the codebase that are not in the provided context; when something is unknown, phrase it as an open question.`;

/**
 * One structured-output call. Uses server-side refusal fallbacks so a classifier decline
 * is retried on Anthropic's recommended fallback model instead of failing the request.
 */
async function structured<T extends z.ZodType>(schema: T, prompt: string, effort: 'low' | 'medium' | 'high' = 'medium'): Promise<z.infer<T>> {
  try {
    const res = await client().beta.messages.parse({
      model: claudeModel(),
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      output_config: { effort, format: betaZodOutputFormat(schema) },
      messages: [{ role: 'user', content: prompt }],
    });
    if (res.stop_reason === 'refusal') throw new HttpError(422, 'Claude declined this request');
    if (res.parsed_output == null) throw new HttpError(502, 'Claude returned an unparseable response');
    return res.parsed_output as z.infer<T>;
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof Anthropic.AuthenticationError) throw new HttpError(400, 'The Anthropic API key is invalid');
    if (e instanceof Anthropic.RateLimitError) throw new HttpError(429, 'Claude is rate limited, try again shortly');
    if (e instanceof Anthropic.APIError) throw new HttpError(502, `Claude API error: ${e.message}`);
    throw e;
  }
}

function projectContext(p: ProjectRow) {
  const types = all<{ name: string }>('SELECT name FROM issue_types WHERE project_id = ? ORDER BY position', [p.id]).map((t) => t.name);
  const labels = all<{ name: string }>('SELECT name FROM labels WHERE project_id = ? ORDER BY name', [p.id]).map((l) => l.name);
  return `Project ${p.key} — ${p.name}${p.description ? `: ${p.description}` : ''}
Issue types: ${types.join(', ') || 'none'}
Existing labels: ${labels.join(', ') || 'none'}
Estimate scale: ${scaleHint(p.estimate_scale)}`;
}

const scaleHint = (s: string) =>
  ({ fibonacci: 'story points from 1, 2, 3, 5, 8, 13, 21', linear: 'story points 1-10', tshirt: 'T-shirt sizes mapped to 1=XS, 2=S, 3=M, 5=L, 8=XL', hours: 'hours of work' })[s] ?? 'story points';

function issueContext(issue: IssueRow) {
  const comments = all<{ body: string; name: string | null }>(
    'SELECT c.body, u.name FROM comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.issue_id = ? ORDER BY c.created_at LIMIT 30',
    [issue.id],
  );
  const children = all<{ title: string }>('SELECT title FROM issues WHERE parent_id = ? ORDER BY number', [issue.id]);
  const parent = issue.parent_id ? get<{ title: string; description: string }>('SELECT title, description FROM issues WHERE id = ?', [issue.parent_id]) : null;
  const type = issue.type_id ? get<{ name: string }>('SELECT name FROM issue_types WHERE id = ?', [issue.type_id])?.name : null;
  return [
    `<issue key="${issueKey(issue)}" type="${type ?? 'unknown'}" priority="${issue.priority}">`,
    `<title>${issue.title}</title>`,
    `<description>\n${issue.description || '(empty)'}\n</description>`,
    parent ? `<parent title="${parent.title}">\n${parent.description.slice(0, 3000)}\n</parent>` : '',
    children.length ? `<existing_sub_issues>\n${children.map((c) => `- ${c.title}`).join('\n')}\n</existing_sub_issues>` : '',
    comments.length ? `<comments>\n${comments.map((c) => `${c.name ?? 'bot'}: ${c.body}`).join('\n---\n')}\n</comments>` : '',
    '</issue>',
  ]
    .filter(Boolean)
    .join('\n');
}

const DraftSchema = z.object({
  title: z.string().describe('Short imperative title, max ~80 chars'),
  description: z.string().describe('Markdown description with context and acceptance criteria'),
  type: z.string().nullable().describe('One of the project issue types, or null'),
  priority: z.enum(['urgent', 'high', 'medium', 'low', 'none']),
  labels: z.array(z.string()).describe('Only labels from the existing list'),
  estimate: z.number().nullable(),
});
export type IssueDraft = z.infer<typeof DraftSchema>;

/** Turn free text (a Slack message, a quick note) into a structured issue draft. */
export function draftIssue(p: ProjectRow, text: string): Promise<IssueDraft> {
  return structured(
    DraftSchema,
    `${projectContext(p)}

Turn this request into a well-formed issue. Keep the reporter's intent; add acceptance criteria when they are implied.

<request>
${text}
</request>`,
    'low',
  );
}

const RefineSchema = z.object({
  title: z.string(),
  description: z.string().describe('Improved markdown description: Context, Goal, Acceptance criteria, Notes/Open questions'),
});
export function refineIssue(p: ProjectRow, issue: IssueRow) {
  return structured(
    RefineSchema,
    `${projectContext(p)}

Rewrite this issue so an engineer (or a coding agent) can pick it up without further clarification.
Keep every fact from the original; do not drop links or code blocks. Improve the title only if it is unclear.

${issueContext(issue)}`,
  );
}

const BreakdownSchema = z.object({
  sub_issues: z
    .array(z.object({ title: z.string(), description: z.string(), estimate: z.number().nullable() }))
    .describe('3-8 independently shippable sub-issues, in a sensible implementation order'),
});
export function breakdownIssue(p: ProjectRow, issue: IssueRow) {
  return structured(
    BreakdownSchema,
    `${projectContext(p)}

Split this issue into sub-issues. Each should be small, testable and independently mergeable. Do not repeat existing sub-issues.

${issueContext(issue)}`,
  );
}

const EstimateSchema = z.object({ estimate: z.number(), confidence: z.enum(['low', 'medium', 'high']), reasoning: z.string() });
export function estimateIssue(p: ProjectRow, issue: IssueRow) {
  const examples = all<{ title: string; estimate: number }>(
    `SELECT i.title, i.estimate FROM issues i JOIN states s ON s.id = i.state_id
      WHERE i.project_id = ? AND i.estimate IS NOT NULL AND s.category = 'completed' ORDER BY i.completed_at DESC LIMIT 40`,
    [p.id],
  );
  return structured(
    EstimateSchema,
    `${projectContext(p)}

Estimate this issue on the project's scale. Calibrate against the team's past completed issues.
<past_estimates>
${examples.map((e) => `${e.estimate}\t${e.title}`).join('\n') || '(none yet)'}
</past_estimates>

${issueContext(issue)}`,
    'low',
  );
}

const SummarySchema = z.object({ summary: z.string().describe('Markdown: current status, decisions made, open questions, next steps') });
export function summarizeIssue(p: ProjectRow, issue: IssueRow) {
  return structured(SummarySchema, `${projectContext(p)}\n\nSummarize the discussion on this issue for someone catching up.\n\n${issueContext(issue)}`, 'low');
}
