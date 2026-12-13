import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';
import { actorFrom, parse } from '../lib/http.js';
import { badRequest } from '../lib/errors.js';
import { hasPermission } from '../auth/plugin.js';
import { UPDATE_KINDS, projectUpdates, type UpdateKind } from '../projects/updates.js';

/**
 * ADR-147 (master brief Phase 15) — the latest updates in the reader's projects, and the day's summary shown
 * once after signing in. That the summary was shown is kept here, on the server, per person and per Tehran
 * day, so it is not shown again on a refresh, on another device, or after signing in a second time that day.
 */
const tehranDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayOf = (d: Date) => tehranDay.format(d);
const DAY = 24 * 60 * 60 * 1000;

const prefsSchema = z.object({
  dailySummary: z.boolean(),
  summaryKinds: z.array(z.enum(UPDATE_KINDS)).max(UPDATE_KINDS.length).default([]),
});

async function prefsOf(userId: string) {
  const p = await prisma.userPreference.findUnique({ where: { userId } });
  return { dailySummary: p?.dailySummary ?? true, summaryKinds: (p?.summaryKinds ?? []) as UpdateKind[] };
}

export default async function projectUpdateRoutes(app: FastifyInstance): Promise<void> {
  app.get('/project-updates', { preHandler: [app.authenticate, app.requirePermissions('project.read')] }, async (req) => {
    const actor = actorFrom(req);
    const q = req.query as { days?: string; kind?: string; projectId?: string; mine?: string };
    const days = Math.min(Math.max(Number(q.days ?? 7) || 7, 1), 90);
    const kinds = (q.kind ?? '').split(',').filter(Boolean);
    if (kinds.some((k) => !(UPDATE_KINDS as readonly string[]).includes(k))) throw badRequest('UPDATE_KIND', 'نوع به‌روزرسانی شناخته نیست.', { kind: q.kind });
    const since = new Date(Date.now() - days * DAY);
    const out = await projectUpdates(actor, { since, kinds: kinds as UpdateKind[], projectId: q.projectId, includeOwn: q.mine === 'include', limit: 300 });
    return { ...out, since, days };
  });

  /** The day's summary: due if not yet shown today, wanted, and something happened since the last one. */
  app.get('/me/daily-summary', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const now = new Date();
    const day = dayOf(now);
    const prefs = await prefsOf(actor.id);
    if (!hasPermission(req, 'project.read')) return { day, due: false, enabled: prefs.dailySummary, reason: 'NO_PROJECTS' };
    const [today, last] = await Promise.all([
      prisma.dailySummary.findUnique({ where: { userId_day: { userId: actor.id, day } } }),
      prisma.dailySummary.findFirst({ where: { userId: actor.id, day: { not: day } }, orderBy: { shownAt: 'desc' }, select: { shownAt: true } }),
    ]);
    // Since the last summary — at most a week back, at least the last day.
    const since = new Date(Math.max(Math.min(last?.shownAt.getTime() ?? 0, now.getTime() - DAY), now.getTime() - 7 * DAY));
    const updates = await projectUpdates(actor, { since, kinds: prefs.summaryKinds, limit: 8 });
    return {
      day, since, enabled: prefs.dailySummary, shownAt: today?.shownAt ?? null,
      due: prefs.dailySummary && !today && updates.total > 0,
      ...updates,
    };
  });

  /** Recorded when the summary is put on the screen: it is not shown again that day. */
  app.post('/me/daily-summary/seen', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const { total } = (req.body ?? {}) as { total?: number };
    const day = dayOf(new Date());
    const row = await prisma.dailySummary.upsert({
      where: { userId_day: { userId: actor.id, day } },
      create: { organizationId: actor.organizationId, userId: actor.id, day, total: Number.isInteger(total) && total! >= 0 ? Math.min(total!, 100000) : 0 },
      update: {},
    });
    return { day, shownAt: row.shownAt };
  });

  app.get('/me/preferences/daily-summary', { preHandler: [app.authenticate] }, async (req) => ({
    ...(await prefsOf(actorFrom(req).id)), kinds: UPDATE_KINDS,
  }));

  app.put('/me/preferences/daily-summary', { preHandler: [app.authenticate] }, async (req) => {
    const actor = actorFrom(req);
    const input = parse(prefsSchema, req.body);
    const row = await prisma.userPreference.upsert({
      where: { userId: actor.id },
      create: { userId: actor.id, organizationId: actor.organizationId, ...input },
      update: input,
    });
    return { dailySummary: row.dailySummary, summaryKinds: row.summaryKinds, kinds: UPDATE_KINDS };
  });
}
