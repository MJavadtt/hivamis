import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { closeApp, expectOk, get, login } from './helpers.js';
import { prisma } from '../src/db.js';
import { progressFrom } from '../src/projects/progress.js';

/** ADR-144 (master brief Phase 16): a project's progress bar is read off its own tasks, never typed in. */
let pmo: string;
beforeAll(async () => { pmo = await login('pmo@hiva.local'); });
afterAll(async () => { await closeApp(); });

describe('Project progress from real data (ADR-144)', () => {
  it('counts finished tasks of those still to be done; a cancelled one is on neither side', () => {
    expect(progressFrom(['APPROVED', 'CLOSED', 'IN_PROGRESS', 'CREATED', 'CANCELLED'])).toEqual({ done: 2, total: 4, percent: 50 });
    expect(progressFrom(['CANCELLED'])).toEqual({ done: 0, total: 0, percent: null });
    expect(progressFrom([])).toEqual({ done: 0, total: 0, percent: null });
  });

  it('gives each row of the projects list the progress its tasks show, the same as the project page', async () => {
    const project = await prisma.project.findFirstOrThrow({ where: { deletedAt: null, tasks: { some: {} } }, select: { id: true, code: true } });
    const task = await prisma.task.findFirstOrThrow({ where: { projectId: project.id } });
    // One task cancelled for this check: it leaves the count.
    const before = task.state;
    await prisma.task.update({ where: { id: task.id }, data: { state: 'CANCELLED' } });
    try {
      const states = (await prisma.task.findMany({ where: { projectId: project.id }, select: { state: true } })).map((t) => t.state);
      const live = states.filter((s) => s !== 'CANCELLED');
      const done = live.filter((s) => s === 'APPROVED' || s === 'CLOSED').length;

      const list = expectOk(await get('/projects', pmo, { q: project.code, pageSize: '10' }), 'list');
      const row = list.items.find((r: any) => r.id === project.id);
      expect(row.progress).toEqual({ done, total: live.length, percent: live.length ? Math.round((done / live.length) * 100) : null });

      const view = expectOk(await get(`/projects/${project.id}/360`, pmo), '360');
      expect(view.metrics.tasksDone).toBe(done);
      expect(view.metrics.taskCount).toBe(live.length);
      expect(view.metrics.taskCompletion).toBe(row.progress.percent ?? 0);
    } finally {
      await prisma.task.update({ where: { id: task.id }, data: { state: before } });
    }
  });
});
