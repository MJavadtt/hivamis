import { prisma } from '../db.js';
import { notify } from '../mail/notify.js';

/**
 * ADR-162 — a note past its deadline and not done: its writer and everyone mentioned on it are warned, once
 * for each deadline. The warning is claimed on the note (`overdueNoticeAt`) before it is sent, so a second
 * server or a repeated run sends nothing twice; moving the deadline clears the claim.
 */
export async function runNoteReminders(now = new Date()): Promise<{ overdue: number; told: number }> {
  const out = { overdue: 0, told: 0 };
  const due = await prisma.comment.findMany({
    where: { deadlineAt: { lte: now }, doneAt: null, overdueNoticeAt: null, author: { isActive: true } },
    select: { id: true, entityType: true, entityId: true, body: true, confidential: true, deadlineAt: true, authorId: true, author: { select: { fullName: true } }, people: { where: { mentioned: true }, select: { userId: true } } },
    orderBy: { deadlineAt: 'asc' }, take: 500,
  });
  for (const n of due) {
    const claimed = await prisma.comment.updateMany({ where: { id: n.id, overdueNoticeAt: null, doneAt: null }, data: { overdueNoticeAt: now } });
    if (!claimed.count) continue;
    out.overdue += 1;
    const gist = n.confidential ? 'یادداشت محرمانه — آن را در سامانه بخوانید' : n.body ? (n.body.length > 120 ? `${n.body.slice(0, 120)}…` : n.body) : 'یادداشت همراه فایل';
    for (const userId of new Set([n.authorId, ...n.people.map((p) => p.userId)])) {
      await notify({
        userId, kind: 'NOTE_OVERDUE', severity: 'WARNING', entityType: n.entityType, entityId: n.entityId,
        title: `مهلت یادداشت ${n.author.fullName} گذشته است و هنوز انجام نشده`, body: gist,
      });
      out.told += 1;
    }
  }
  return out;
}
