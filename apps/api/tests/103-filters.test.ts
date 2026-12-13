import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { call, closeApp, expectOk, get, login, post } from './helpers.js';
import { prisma } from '../src/db.js';
import { nextCode } from '../src/lib/codes.js';

/**
 * ADR-146 (master brief Phase 12): every list filters on its own fields on the server — partial and exact
 * text, pick-from-list, date and number ranges, "has none", a person's department — all together, within
 * what the reader may see, sorted and paged; and filters saved under a name.
 */
let manager: string;
let rep: string;
let org: string;
let repId: string;
let managerId: string;
const mark = `FLT${Date.now().toString(36)}`;
const ids: Record<string, string> = {};

beforeAll(async () => {
  manager = await login('sales.manager@hiva.local');
  rep = await login('sales@hiva.local');
  const r = await prisma.user.findFirstOrThrow({ where: { email: 'sales@hiva.local' } });
  const m = await prisma.user.findFirstOrThrow({ where: { email: 'sales.manager@hiva.local' } });
  org = r.organizationId; repId = r.id; managerId = m.id;
  const make = async (key: string, data: Record<string, unknown>) => {
    const lead = await prisma.lead.create({ data: {
      organizationId: org, code: await nextCode(prisma, 'lead'), companyName: `شرکت ${mark}`, source: 'DIRECT', sourceChannel: 'PHONE',
      name: `${mark} ${key}`, ...data,
    } });
    ids[key] = lead.id;
  };
  await make('a', { state: 'NEW', ownerId: repId, estimatedValue: 1_000_000, createdAt: new Date('2026-12-01T08:00:00Z') });
  await make('b', { state: 'QUALIFIED', ownerId: repId, estimatedValue: 5_000_000, createdAt: new Date('2026-12-05T08:00:00Z') });
  await make('c', { state: 'NEW', ownerId: managerId, estimatedValue: 9_000_000, createdAt: new Date('2026-12-10T08:00:00Z') });
  await make('d', { state: 'DISQUALIFIED', ownerId: null, estimatedValue: null, createdAt: new Date('2026-12-12T08:00:00Z') });
});
afterAll(async () => {
  await prisma.savedFilter.deleteMany({ where: { name: { startsWith: mark } } });
  await closeApp();
});

const names = (body: any) => (body.items as { name: string }[]).map((l) => l.name.replace(`${mark} `, '')).sort();

describe('Filters on every list (ADR-146)', () => {
  it('offers the model\'s own fields, and nothing secret or internal', async () => {
    const f = expectOk(await get('/leads/filter-fields', manager), 'fields');
    const by = Object.fromEntries((f.fields as { key: string; kind: string }[]).map((x) => [x.key, x.kind]));
    expect(by).toMatchObject({ name: 'text', state: 'enum', source: 'enum', ownerId: 'ref', companyId: 'ref', estimatedValue: 'number', createdAt: 'date', 'owner.departmentId': 'ref' });
    expect(by.organizationId).toBeUndefined();
    expect(by.deletedAt).toBeUndefined();
    expect(f.sortable).toContain('estimatedValue');
    const users = expectOk(await get('/projects/filter-fields', manager), 'projects');
    expect((users.fields as { key: string }[]).some((x) => x.key === 'plannedEnd')).toBe(true);
  });

  it('combines filters: several states, a number range, a date range, a partial and an exact match', async () => {
    const q = { q: mark, pageSize: '50' };
    expect(names(expectOk(await get('/leads', manager, { ...q, 'f.state': 'NEW,QUALIFIED' }), 'states'))).toEqual(['a', 'b', 'c']);
    expect(names(expectOk(await get('/leads', manager, { ...q, 'f.state': 'NEW,QUALIFIED', 'f.estimatedValue.from': '2000000', 'f.estimatedValue.to': '9,000,000' }), 'range'))).toEqual(['b', 'c']);
    expect(names(expectOk(await get('/leads', manager, { ...q, 'f.createdAt.from': '2026-12-02', 'f.createdAt.to': '2026-12-10' }), 'dates'))).toEqual(['b', 'c']);
    expect(names(expectOk(await get('/leads', manager, { ...q, 'f.name': `${mark.toLowerCase()} B` }), 'partial'))).toEqual(['b']);
    expect(names(expectOk(await get('/leads', manager, { ...q, 'f.name.eq': `${mark} b` }), 'exact'))).toEqual(['b']);
    expect(names(expectOk(await get('/leads', manager, { ...q, 'f.name.eq': `${mark} B` }), 'exact is exact'))).toEqual([]);
  });

  it('filters by person, by "has none", and by the person\'s department', async () => {
    const q = { q: mark, pageSize: '50' };
    expect(names(expectOk(await get('/leads', manager, { ...q, 'f.ownerId': repId }), 'owner'))).toEqual(['a', 'b']);
    expect(names(expectOk(await get('/leads', manager, { ...q, 'f.ownerId.empty': 'true' }), 'no owner'))).toEqual(['d']);
    const dept = (await prisma.user.findUniqueOrThrow({ where: { id: repId } })).departmentId!;
    expect(names(expectOk(await get('/leads', manager, { ...q, 'f.owner.departmentId': dept }), 'department'))).toEqual(['a', 'b', 'c']);
  });

  it('sorts on a filterable field and pages without repeating a row', async () => {
    const q = { q: mark, sort: 'estimatedValue', order: 'desc' };
    const p1 = expectOk(await get('/leads', manager, { ...q, pageSize: '2', page: '1' }), 'p1');
    const p2 = expectOk(await get('/leads', manager, { ...q, pageSize: '2', page: '2' }), 'p2');
    const all = [...p1.items, ...p2.items].map((l: { id: string }) => l.id);
    expect(new Set(all).size).toBe(4);
    expect(p1.total).toBe(4);
  });

  it('refuses an unknown filter or an ill-formed value, rather than ignoring it', async () => {
    const bad = await get('/leads', manager, { 'f.passwordHash': 'x' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('FILTER_UNKNOWN');
    expect((await get('/leads', manager, { 'f.estimatedValue.from': 'lots' })).body.error.code).toBe('FILTER_INVALID');
    expect((await get('/leads', manager, { 'f.ownerId': 'not-an-id' })).body.error.code).toBe('FILTER_INVALID');
  });

  it('never widens what a reader sees: filters and their choices keep to the reader\'s own rows', async () => {
    // The rep sees only their own leads; filtering for the manager's lead finds nothing.
    expect(names(expectOk(await get('/leads', rep, { q: mark, 'f.ownerId': managerId }), 'rep, manager\'s lead'))).toEqual([]);
    expect(names(expectOk(await get('/leads', rep, { q: mark, 'f.state': 'NEW' }), 'rep, new'))).toEqual(['a']);
    // The owner choices offered to the rep name only people on the rep's own rows.
    const repOwners = expectOk(await get('/leads/filter-options', rep, { field: 'ownerId' }), 'rep options');
    expect((repOwners.options as { value: string }[]).map((o) => o.value)).not.toContain(managerId);
    const mgrOwners = expectOk(await get('/leads/filter-options', manager, { field: 'ownerId' }), 'manager options');
    const mine = (mgrOwners.options as { value: string; label: string }[]).find((o) => o.value === repId);
    expect(mine?.label).toBe('الهام کریمی');
    const states = expectOk(await get('/leads/filter-options', manager, { field: 'state' }), 'state options');
    expect((states.options as { value: string }[]).map((o) => o.value)).toEqual(expect.arrayContaining(['NEW', 'QUALIFIED', 'DISQUALIFIED']));
  });

  it('saves a filter under a name; a shared one shows for colleagues, and applies within their own rows', async () => {
    const saved = expectOk(await post('/saved-filters', manager, { list: '/leads', name: `${mark} new`, query: `f.state=NEW&q=${mark}`, shared: true }), 'save');
    expect(saved.query).toContain('f.state=NEW');
    const dup = await post('/saved-filters', manager, { list: '/leads', name: `${mark} new`, query: 'f.state=NEW' });
    expect(dup.status).toBe(409);
    expect((await post('/saved-filters', manager, { list: '/leads', name: `${mark} bad`, query: 'f.nothing=1' })).status).toBe(400);
    expect((await post('/saved-filters', manager, { list: '/leads', name: `${mark} bad`, query: 'organizationId=x' })).status).toBe(400);
    const seen = expectOk(await get('/saved-filters', rep, { list: '/leads' }), 'rep sees shared');
    expect((seen as { id: string }[]).some((s) => s.id === saved.id)).toBe(true);
    // Someone else's filter is not theirs to remove.
    expect((await call('DELETE', `/saved-filters/${saved.id}`, { token: rep })).status).toBe(404);
    expect((await call('DELETE', `/saved-filters/${saved.id}`, { token: manager })).status).toBe(200);
  });
});
