/**
 * The katibeh inventory moved in from the owner's spreadsheet (ADR-160): every train, wagon and
 * katibeh of the metro lines, one space per katibeh so each keeps its own code.
 *
 * The file is made from the spreadsheet beforehand (format `metro-katibeh/1`); every word a person
 * reads — labels, notes — is already in it, so this only places the records. A train is found by its
 * line and code, a wagon by its number, a katibeh by the code its label begins with. Run again, it
 * makes nothing twice: what changed is updated, and nothing is ever deleted.
 */
import { z } from 'zod';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';

const space = z.object({ code: z.string().regex(/^\d{6,8}$/), label: z.string().min(1).max(200), notes: z.string().max(1000), isActive: z.boolean() });
const file = z.object({
  format: z.literal('metro-katibeh/1'),
  source: z.string(),
  sourceDate: z.string(),
  trains: z.array(z.object({
    line: z.number().int().min(1).max(20),
    code: z.string().regex(/^[A-Z]{2}\d{3}$/),
    notes: z.string().max(1000),
    isActive: z.boolean(),
    wagons: z.array(z.object({ number: z.number().int().min(1).max(20), spaces: z.array(space) })),
  })),
});

export type KatibehResult = {
  commit: boolean; trains: { made: number; updated: number; kept: number }; wagons: { made: number; kept: number };
  katibeh: { made: number; updated: number; kept: number }; notInFile: number; unknownLines: number[];
};

const KATIBEH = 'KATIBEH';
const codeOf = (label: string | null) => label?.match(/^(\d{6,8}) /)?.[1] ?? null;

export async function importMetroKatibeh(actor: { id: string; organizationId: string }, raw: unknown, opts: { commit: boolean }): Promise<KatibehResult> {
  const input = file.parse(raw);
  const org = actor.organizationId;
  const lines = await prisma.metroLine.findMany({ where: { organizationId: org }, select: { id: true, number: true } });
  const lineId = new Map(lines.map((l) => [l.number, l.id]));
  const unknownLines = [...new Set(input.trains.map((t) => t.line).filter((n) => !lineId.has(n)))];
  if (unknownLines.length) throw new AppError(400, 'UNKNOWN_LINE', `خط ${unknownLines.join('، ')} در سامانه نیست.`);

  const r: KatibehResult = { commit: opts.commit, trains: { made: 0, updated: 0, kept: 0 }, wagons: { made: 0, kept: 0 }, katibeh: { made: 0, updated: 0, kept: 0 }, notInFile: 0, unknownLines };
  const seen = new Set<string>();

  for (const t of input.trains) {
    const lid = lineId.get(t.line)!;
    // One train per transaction: a long file is not one long lock, and a stop part-way leaves whole trains.
    await prisma.$transaction(async (tx) => {
      let train = await tx.metroTrain.findFirst({ where: { organizationId: org, lineId: lid, code: t.code }, select: { id: true, notes: true, isActive: true } });
      if (!train) {
        r.trains.made++;
        if (!opts.commit) return countNew(t, r, seen);
        train = await tx.metroTrain.create({ data: { organizationId: org, lineId: lid, code: t.code, notes: t.notes || null, isActive: t.isActive }, select: { id: true, notes: true, isActive: true } });
      } else if ((train.notes ?? '') !== t.notes || train.isActive !== t.isActive) {
        r.trains.updated++;
        if (opts.commit) await tx.metroTrain.update({ where: { id: train.id }, data: { notes: t.notes || null, isActive: t.isActive } });
      } else r.trains.kept++;

      const wagons = await tx.metroWagon.findMany({ where: { trainId: train.id }, select: { id: true, number: true } });
      const wagonId = new Map(wagons.map((w) => [w.number, w.id]));
      for (const w of t.wagons) {
        let wid = wagonId.get(w.number);
        if (!wid) {
          r.wagons.made++;
          if (!opts.commit) { r.katibeh.made += w.spaces.length; w.spaces.forEach((s) => seen.add(s.code)); continue; }
          wid = (await tx.metroWagon.create({ data: { organizationId: org, trainId: train.id, number: w.number }, select: { id: true } })).id;
        } else r.wagons.kept++;
        const have = await tx.metroAdSpace.findMany({ where: { wagonId: wid, kind: KATIBEH }, select: { id: true, label: true, notes: true, isActive: true } });
        const byCode = new Map(have.map((s) => [codeOf(s.label), s]));
        const fresh = [];
        for (const s of w.spaces) {
          seen.add(s.code);
          const old = byCode.get(s.code);
          if (!old) { r.katibeh.made++; fresh.push({ organizationId: org, wagonId: wid, kind: KATIBEH, label: s.label, notes: s.notes || null, isActive: s.isActive, quantity: 1 }); continue; }
          if (old.label === s.label && (old.notes ?? '') === s.notes && old.isActive === s.isActive) { r.katibeh.kept++; continue; }
          r.katibeh.updated++;
          if (opts.commit) await tx.metroAdSpace.update({ where: { id: old.id }, data: { label: s.label, notes: s.notes || null, isActive: s.isActive } });
        }
        if (opts.commit && fresh.length) await tx.metroAdSpace.createMany({ data: fresh });
      }
    }, { timeout: 60_000 });
  }

  // Katibehs already in the system that the file does not name: told, never removed.
  const all = await prisma.metroAdSpace.findMany({ where: { organizationId: org, kind: KATIBEH }, select: { label: true }, take: 100_000 });
  r.notInFile = all.filter((s) => { const c = codeOf(s.label); return !c || !seen.has(c); }).length;

  if (opts.commit) {
    await audit({
      organizationId: org, actorId: actor.id, action: 'BULK_IMPORT', entityType: 'metroLine', entityId: null,
      after: { source: input.source, sourceDate: input.sourceDate, trains: r.trains, wagons: r.wagons, katibeh: r.katibeh },
    });
  }
  return r;
}

/** A dry run's count for a train not yet in the system: its wagons and katibehs would all be new. */
function countNew(t: z.infer<typeof file>['trains'][number], r: KatibehResult, seen: Set<string>) {
  r.wagons.made += t.wagons.length;
  for (const w of t.wagons) for (const s of w.spaces) seen.add(s.code);
  r.katibeh.made += t.wagons.reduce((n, w) => n + w.spaces.length, 0);
}
