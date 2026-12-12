import { prisma } from '../db.js';

/**
 * The morning reminder of overdue work (ADR-138). Once a day for each person, by the organisation's own
 * clock: a second run of the job the same day (a restart, a retried job, two API replicas) tells nobody
 * twice. It counts the tasks each person is accountable for and the ones they share as a co-assignee.
 */
const OPEN = { notIn: ['APPROVED', 'CLOSED', 'CANCELLED'] };

/** Midnight of `now`'s calendar day in `timeZone`, as an instant. */
export function startOfDayIn(timeZone: string, now = new Date()): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(now).map((p) => [p.type, p.value]),
  );
  // The wall clock there, read as if it were UTC, differs from the real instant by the zone's offset.
  const wall = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  const offset = wall - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!) - offset);
}

export async function sendOverdueDigest(now = new Date()): Promise<{ users: number; tasks: number; skipped: number }> {
  const orgs = await prisma.organization.findMany({ select: { id: true, timezone: true } });
  let users = 0; let tasks = 0; let skipped = 0;
  for (const org of orgs) {
    const overdue = await prisma.task.findMany({
      where: { organizationId: org.id, dueDate: { lt: now }, state: OPEN },
      select: { id: true, assigneeId: true, members: { select: { userId: true } } },
    });
    if (!overdue.length) continue;
    const perUser = new Map<string, number>();
    for (const t of overdue) {
      const people = new Set([t.assigneeId, ...t.members.map((m) => m.userId)].filter((x): x is string => !!x));
      for (const u of people) perUser.set(u, (perUser.get(u) ?? 0) + 1);
    }
    const since = startOfDayIn(org.timezone || 'Asia/Tehran', now);
    const told = new Set((await prisma.notification.findMany({
      where: { userId: { in: [...perUser.keys()] }, kind: 'OVERDUE_DIGEST', createdAt: { gte: since } },
      select: { userId: true },
    })).map((n) => n.userId));
    for (const [userId, count] of perUser) {
      if (told.has(userId)) { skipped++; continue; }
      await prisma.notification.create({
        data: {
          userId, kind: 'OVERDUE_DIGEST',
          title: `${count.toLocaleString('fa-IR')} وظیفه سررسید گذشته دارید`,
          body: 'برای مشاهده فهرست وظایف کلیک کنید.',
          severity: 'WARNING',
        },
      }).catch(() => undefined);
      users++; tasks += count;
    }
  }
  return { users, tasks, skipped };
}
