import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { closeApp, expectOk, get } from './helpers.js';
import { prisma } from '../src/db.js';
import { twoOrgs, type TwoOrgs } from './helpers/two-orgs.js';

/**
 * ADR-142 (master brief §6.3): a record's history is read by people, so the ids a change carries come back
 * with the names they stand for — and only names from the reader's own organisation.
 */
let orgs: TwoOrgs;
beforeAll(async () => { orgs = await twoOrgs(); });
afterAll(async () => { await closeApp(); });

describe('History in names (ADR-142)', () => {
  it('names the people a change points at, and nothing of another organisation', async () => {
    const mine = await prisma.user.findFirstOrThrow({ where: { organizationId: orgs.a.id, email: orgs.a.full.email } });
    const theirs = await prisma.user.findFirstOrThrow({ where: { organizationId: orgs.b.id, email: orgs.b.full.email } });
    const gone = randomUUID();
    const leadId = randomUUID();
    await prisma.auditEvent.create({ data: {
      organizationId: orgs.a.id, action: 'UPDATE', entityType: 'lead', entityId: leadId, actorId: mine.id,
      before: { ownerId: null, accountOwnerId: null, members: [], name: 'سرنخ آزمایشی' },
      after: { ownerId: mine.id, accountOwnerId: theirs.id, members: [mine.id, gone], name: 'سرنخ آزمایشی' },
    } });

    const h = expectOk(await get(`/history/lead/${leadId}`, orgs.a.full.token), 'history');
    expect(h.names[mine.id]).toBe(mine.fullName);
    // Another organisation's person and an id that names nothing stay unnamed (the screen says so).
    expect(h.names[theirs.id]).toBeUndefined();
    expect(h.names[gone]).toBeUndefined();
    expect(JSON.stringify(h.names)).not.toContain(theirs.fullName);

    // The record as it stood names its people too.
    const at = expectOk(await get(`/history/lead/${leadId}/at`, orgs.a.full.token, { ts: new Date().toISOString() }), 'at');
    expect(at.known).toBe(true);
    expect(at.names[mine.id]).toBe(mine.fullName);
    expect(at.names[theirs.id]).toBeUndefined();

    // Another organisation does not reach the history at all.
    expect((await get(`/history/lead/${leadId}`, orgs.b.full.token)).status).toBe(404);
  });
});
