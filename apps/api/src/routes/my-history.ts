import type { FastifyInstance } from 'fastify';
import { actorFrom } from '../lib/http.js';
import { badRequest } from '../lib/errors.js';
import { HISTORY_SECTIONS, historySection, historySummary, type HistorySection } from '../profile/history.js';

/**
 * ADR-150 (master brief Phase 8) — «سوابق من»: one's own record of work, read off the records and the audit
 * trail; a colleague's for whoever sees their records (their unit's manager, those who see everything).
 */
export default async function myHistoryRoutes(app: FastifyInstance) {
  app.get('/me/history', { preHandler: [app.authenticate] }, async (req) => {
    const q = req.query as { for?: string };
    return historySummary(actorFrom(req), q.for || undefined);
  });

  app.get('/me/history/:section', { preHandler: [app.authenticate] }, async (req) => {
    const { section } = req.params as { section: string };
    if (!(HISTORY_SECTIONS as readonly string[]).includes(section)) throw badRequest('UNKNOWN_SECTION', 'این بخش از سوابق وجود ندارد.');
    const q = req.query as { for?: string; page?: string; which?: string };
    return historySection(actorFrom(req), section as HistorySection, { forId: q.for || undefined, page: Number(q.page) || 1, which: q.which });
  });
}
