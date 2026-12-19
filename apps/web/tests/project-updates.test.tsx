import { describe, it, expect } from 'vitest';
import { updateSentence, type ProjectUpdate } from '../src/pages/ProjectUpdates';

/** Phase 15 (ADR-147): the news of one's projects reads as sentences. The daily window tells of the system itself (ADR-152). */
const update = (over: Partial<ProjectUpdate>): ProjectUpdate => ({
  id: 'e1', at: new Date().toISOString(), kind: 'OTHER', projectId: 'p1', project: 'PRJ-000040 — کمپین آرمان',
  entityType: 'project', entityId: 'p1', action: 'UPDATE', ...over,
});

describe('The latest updates of projects', () => {
  it('tells each kind of update as a sentence, never as codes', () => {
    expect(updateSentence(update({ kind: 'WORKFLOW', entityType: 'task', entity: 'TSK-1 — پوستر', from: 'IN_PROGRESS', to: 'SUBMITTED' }))).not.toMatch(/IN_PROGRESS|SUBMITTED/);
    expect(updateSentence(update({ kind: 'PROJECT_UPDATED', fields: ['name'] }))).not.toContain('name');
    expect(updateSentence(update({ kind: 'VERSION', entityType: 'document', fileName: 'طرح.pdf', version: 3 }))).toContain('طرح.pdf');
  });
});
