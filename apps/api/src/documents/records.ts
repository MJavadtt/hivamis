import { FILE_RECORD_TYPES, type FileRecordType, type Permission } from '@hiva/contracts';
import { prisma } from '../db.js';
import { organizationWhere } from '../lib/scope.js';
import { mayReadSiteFile } from '../sites/access.js';
import { visibleAmong, type BookingViewer } from '../bookings/access.js';
import { isSystemAdmin } from '../auth/grants.js';
import { canSee, isVisibleModel, reachOf, type ReachActor, type VisibleModel } from '../auth/visibility.js';

/**
 * A file attached to any record (the owner, 2026-11-06, ADR-121): a lead, a task, an invoice, a risk…
 * A record's file is read as the record is: with the permission that reads it — an invoice's by
 * Finance, not by everyone who may read files — and, for a booking, by those who may see that booking.
 * And only by those who see that record (ADR-127): a file is out of reach with its record.
 */

const RECORDS: Record<FileRecordType, { model: string; read: Permission }> = {
  lead: { model: 'lead', read: 'crm.lead.read' },
  opportunity: { model: 'opportunity', read: 'crm.opportunity.read' },
  activity: { model: 'activity', read: 'crm.activity.read' },
  brief: { model: 'brief', read: 'brief.read' },
  workOrder: { model: 'workOrder', read: 'workorder.read' },
  task: { model: 'task', read: 'task.read' },
  changeRequest: { model: 'changeRequest', read: 'change.read' },
  revision: { model: 'revision', read: 'revision.read' },
  risk: { model: 'risk', read: 'governance.read' },
  issue: { model: 'issue', read: 'governance.read' },
  decision: { model: 'decision', read: 'governance.read' },
  statusReport: { model: 'statusReport', read: 'report.read' },
  meeting: { model: 'meeting', read: 'meeting.read' },
  invoice: { model: 'invoice', read: 'finance.read' },
  supplier: { model: 'supplier', read: 'supplier.read' },
  outsourceRequest: { model: 'outsourceRequest', read: 'supplier.read' },
  mediaOrder: { model: 'mediaOrder', read: 'pricing.read' },
  booking: { model: 'booking', read: 'meeting.book' },
  // Metro advertising (ADR-135): every part of it, read with the module.
  metroLine: { model: 'metroLine', read: 'metro.read' },
  metroStation: { model: 'metroStation', read: 'metro.read' },
  metroTrain: { model: 'metroTrain', read: 'metro.read' },
  metroWagon: { model: 'metroWagon', read: 'metro.read' },
  metroSpace: { model: 'metroAdSpace', read: 'metro.read' },
  metroBooking: { model: 'metroBooking', read: 'metro.read' },
};

export const isFileRecord = (type: string | null): type is FileRecordType => (FILE_RECORD_TYPES as readonly (string | null)[]).includes(type);

type Reader = BookingViewer & Parameters<typeof isSystemAdmin>[0] & { departmentCode?: string | null };
interface FileLinks {
  venueId: string | null; siteProjectId: string | null; siteRecordType: string | null; recordType: string | null; recordId: string | null;
  projectId?: string | null; companyId?: string | null; contractId?: string | null; deliverableId?: string | null; proposalId?: string | null;
  /** ADR-139: present on a file row; a link-only check (a note's target) carries none. */
  id?: string; confidential?: boolean; uploadedById?: string;
}

/**
 * ADR-139: a confidential file is its uploader's, the people they named (and, ADR-141, the holders of the
 * roles they named), and the system administrator's —
 * no one else's, whatever the record it sits on lets them see. Default deny: a row that says it is
 * confidential but carries no id or uploader is refused.
 */
export async function mayReadConfidential(actor: Reader, doc: Pick<FileLinks, 'id' | 'confidential' | 'uploadedById'>): Promise<boolean> {
  if (!doc.confidential) return true;
  if (isSystemAdmin(actor)) return true;
  if (!doc.id || !doc.uploadedById) return false;
  if (doc.uploadedById === actor.id) return true;
  if (await prisma.documentAccess.findUnique({ where: { documentId_userId: { documentId: doc.id, userId: actor.id } }, select: { id: true } })) return true;
  // ADR-141: a role named on the file, held in the reader's own right — a delegated role does not open it.
  const own = actor.roles.filter((r) => !actor.delegatedRoles?.[r]);
  return own.length > 0 && !!(await prisma.documentRoleAccess.findFirst({ where: { documentId: doc.id, roleCode: { in: own } }, select: { id: true } }));
}
/** The records a file is filed on by a column of its own. */
const COLUMNS: readonly [keyof FileLinks, VisibleModel][] = [
  ['projectId', 'project'], ['companyId', 'company'], ['contractId', 'contract'], ['deliverableId', 'deliverable'],
  ['proposalId', 'proposal'], ['siteProjectId', 'siteProject'],
];
const reachOfReader = (actor: Reader) => reachOf(actor as unknown as ReachActor);

/** Whether this person may read this record: its permission, and a booking's own visibility. */
export async function mayReadRecord(actor: Reader, type: FileRecordType, id: string): Promise<boolean> {
  if (!actor.permissions.includes(RECORDS[type].read)) return false;
  if (type === 'booking') return (await visibleAmong({ ...actor, systemAdmin: isSystemAdmin(actor) }, [id])).has(id);
  const model = RECORDS[type].model;
  return isVisibleModel(model) ? canSee(model, await reachOfReader(actor), id) : true;
}

/** The one gate every route that reads a file passes through. */
export async function mayReadFile(actor: Reader, doc: FileLinks): Promise<boolean> {
  if (!mayReadSiteFile(actor.permissions, doc)) return false;
  if (!(await mayReadConfidential(actor, doc))) return false;
  const filedOn = COLUMNS.filter(([column]) => doc[column]);
  if (filedOn.length) {
    const reach = await reachOfReader(actor);
    for (const [column, model] of filedOn) if (!(await canSee(model, reach, doc[column] as string))) return false;
  }
  if (!doc.recordType) return true;
  return isFileRecord(doc.recordType) && !!doc.recordId && mayReadRecord(actor, doc.recordType, doc.recordId);
}

/** The record exists in this organisation — one answer for none and another's. */
export async function recordInOrganization(type: FileRecordType, id: string, organizationId: string): Promise<boolean> {
  const { model } = RECORDS[type];
  return (await (prisma as any)[model].count({ where: { id, ...organizationWhere(model, organizationId) } })) > 0;
}
