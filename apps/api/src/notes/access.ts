import { isSystemAdmin } from '../auth/grants.js';

/**
 * ADR-162 — who reads a note. A plain note: whoever reads the record it is written on (ADR-134). A
 * confidential note: its writer, the people on it (chosen readers and the mentioned), holders of the roles
 * it names in their own right (a delegated role does not open it, as with files, ADR-141), and the system
 * administrator. The record's own gate still comes first, where a note is reached through its record.
 */
export interface NoteReader { id: string; organizationId: string; permissions: readonly string[]; roles: readonly string[]; delegatedRoles?: Record<string, unknown> }
export interface NoteGate { id: string; authorId: string; confidential: boolean; readerRoleCodes: string[]; people?: { userId: string }[] }

export function mayReadNoteSync(actor: NoteReader, n: NoteGate): boolean {
  if (!n.confidential || isSystemAdmin(actor as never) || n.authorId === actor.id) return true;
  if (n.people?.some((p) => p.userId === actor.id)) return true;
  const own = actor.roles.filter((r) => !actor.delegatedRoles?.[r]);
  return own.some((r) => n.readerRoleCodes.includes(r));
}

/** Whether a note's deadline is past and it is not done. */
export const isOverdue = (n: { deadlineAt: Date | null; doneAt: Date | null }, now = new Date()) => !!n.deadlineAt && !n.doneAt && n.deadlineAt <= now;
