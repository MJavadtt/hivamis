/**
 * Bookings moved in from the owner's katibeh spreadsheet (ADR-161): the «معشوری» sheet names the brand on
 * each katibeh, and each brand becomes one booking of its katibehs.
 *
 * The file (format `metro-bookings/1`) is made beforehand; every word a person reads is in it. A katibeh is
 * found by the code its label begins with. Each booking goes in as the booking form would put it: under the
 * metro lock, refused if a katibeh is taken or out of service on those days, with its own code and its own
 * audit entry, and the amount the katibehs' monthly prices give. Run again, a booking already made for the
 * same client, title and days is kept, not made twice.
 */
import { metroSuggestedAmount } from '@hiva/contracts';
import { z } from 'zod';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import { nextCode } from '../lib/codes.js';
import { assertFree, day } from '../metro/bookings.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const file = z.object({
  format: z.literal('metro-bookings/1'),
  source: z.string(),
  bookings: z.array(z.object({
    clientName: z.string().min(1).max(200),
    title: z.string().min(1).max(200),
    startDate: date,
    endDate: date,
    state: z.enum(['HOLD', 'CONFIRMED']),
    notes: z.string().max(4000),
    codes: z.array(z.string().regex(/^\d{6,8}$/)).min(1).max(500),
  }).refine((b) => b.endDate >= b.startDate, { message: 'پایان رزرو پیش از آغاز آن است.' })),
});

export type BookingsResult = { commit: boolean; made: { code: string | null; client: string; katibeh: number }[]; kept: string[]; missing: string[] };

export async function importMetroBookings(actor: { id: string; organizationId: string }, raw: unknown, opts: { commit: boolean }): Promise<BookingsResult> {
  const input = file.parse(raw);
  const org = actor.organizationId;
  const wanted = [...new Set(input.bookings.flatMap((b) => b.codes))];
  const spaces = await prisma.metroAdSpace.findMany({
    where: { organizationId: org, kind: 'KATIBEH', OR: wanted.map((c) => ({ label: { startsWith: `${c} ` } })) },
    select: { id: true, label: true },
    take: 5_000,
  });
  const byCode = new Map(spaces.map((s) => [s.label!.split(' ')[0]!, s.id]));
  const missing = wanted.filter((c) => !byCode.has(c));
  if (missing.length) throw new AppError(422, 'UNKNOWN_KATIBEH', `${missing.length} کتیبه در سامانه نیست: ${missing.slice(0, 10).join('، ')}`);

  const r: BookingsResult = { commit: opts.commit, made: [], kept: [], missing };
  for (const b of input.bookings) {
    const start = day(b.startDate), end = day(b.endDate);
    const items = b.codes.map((c) => ({ spaceId: byCode.get(c)!, quantity: 1 }));
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'metro:' + org}))`;
      const same = await tx.metroBooking.findFirst({ where: { organizationId: org, clientName: b.clientName, title: b.title, startDate: start, endDate: end, state: { not: 'CANCELLED' } }, select: { code: true } });
      if (same) { r.kept.push(same.code); return; }
      const free = await assertFree(tx, org, items, start, end);
      const price = new Map(free.map((s) => [s.id, Number(s.monthlyPrice ?? 0)]));
      const amount = metroSuggestedAmount(items.map((i) => ({ quantity: 1, monthlyPrice: price.get(i.spaceId)! })), b.startDate, b.endDate);
      if (!opts.commit) { r.made.push({ code: null, client: b.clientName, katibeh: items.length }); return; }
      const made = await tx.metroBooking.create({
        data: {
          organizationId: org, code: await nextCode(tx, 'metroBooking'), title: b.title, clientName: b.clientName,
          startDate: start, endDate: end, state: b.state, amount, ownerId: actor.id, createdById: actor.id, notes: b.notes,
          items: { create: items.map((i) => ({ spaceId: i.spaceId, quantity: 1, monthlyPrice: price.get(i.spaceId)! })) },
        },
      });
      await audit({ organizationId: org, actorId: actor.id, action: 'CREATE', entityType: 'metroBooking', entityId: made.id, after: { code: made.code, items: items.length, amount, state: made.state, source: input.source } }, tx);
      r.made.push({ code: made.code, client: b.clientName, katibeh: items.length });
    }, { timeout: 60_000 });
  }
  return r;
}
