import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth.ts';
import { claudeModel } from '../services/ai.ts';
import { EFFORTS, REVIEW_MODELS, finishSeatSetup, removeSeat, reviewPrefs, saveReviewPrefs, saveSeatToken, seatInfo, seatsEnabled, startSeatSetup } from '../services/seats.ts';

/** The signed-in person's own Claude seat (Profile → Claude seat). Nobody else's seat is ever readable. */
export default async function seatRoutes(app: FastifyInstance) {
  app.get('/api/me/claude-seat', async (req) => {
    const me = requireUser(req);
    return { enabled: seatsEnabled(), ...seatInfo(me.id) };
  });

  /** Start `claude setup-token`; returns the sign-in link to open. */
  app.post('/api/me/claude-seat/start', async (req) => {
    const me = requireUser(req);
    return startSeatSetup(me.id);
  });

  /** Finish with the code claude.com shows after signing in. */
  app.post('/api/me/claude-seat/finish', async (req) => {
    const me = requireUser(req);
    const body = z.object({ session: z.string().min(1), code: z.string().min(4).max(2000) }).parse(req.body);
    return { enabled: true, ...(await finishSeatSetup(me.id, body.session, body.code)) };
  });

  /** Or paste a token made with `claude setup-token` elsewhere. */
  app.put('/api/me/claude-seat', async (req) => {
    const me = requireUser(req);
    const body = z.object({ token: z.string().min(10).max(500) }).parse(req.body);
    saveSeatToken(me.id, body.token);
    return { enabled: true, ...seatInfo(me.id) };
  });

  /** How reviews on my seat run: model, thinking, effort (null = workspace default). */
  app.get('/api/me/claude-review-prefs', async (req) => {
    const me = requireUser(req);
    return { ...reviewPrefs(me.id), defaults: { model: claudeModel(), thinking: 'adaptive', effort: null }, models: REVIEW_MODELS, efforts: EFFORTS };
  });
  app.put('/api/me/claude-review-prefs', async (req) => {
    const me = requireUser(req);
    const body = z
      .object({ model: z.string().max(80).nullable(), thinking: z.enum(['adaptive', 'off']).nullable(), effort: z.enum(EFFORTS).nullable() })
      .parse(req.body);
    return saveReviewPrefs(me.id, { model: body.model || null, thinking: body.thinking, effort: body.effort });
  });

  app.delete('/api/me/claude-seat', async (req) => {
    const me = requireUser(req);
    removeSeat(me.id);
    return { enabled: seatsEnabled(), ...seatInfo(me.id) };
  });
}
