import { isEnglish } from '../i18n';

/**
 * ADR-142 — what each recorded field is called on screen (master brief §6.3: no technical identifiers for
 * ordinary users). Persian and English side by side. A field with no name here shows as «سایر اطلاعات» to
 * an ordinary reader; its key is seen only in the technical view (`admin.audit`).
 * field-labels.test.ts holds every key the audit trail has been seen to carry, so none goes unnamed.
 */
const L: Record<string, readonly [string, string]> = {
  // Identity, naming and codes
  code: ['کد', 'Code'], name: ['نام', 'Name'], title: ['عنوان', 'Title'], fullName: ['نام و نام خانوادگی', 'Full name'],
  legalName: ['نام حقوقی', 'Legal name'], brandName: ['نام تجاری', 'Brand name'], companyName: ['نام شرکت', 'Company name'],
  contactName: ['نام رابط', 'Contact name'], clientCode: ['کد مشتری', 'Client code'], pronouncedName: ['تلفظ نام', 'Pronounced name'],
  username: ['نام کاربری', 'Username'], jobTitle: ['سمت', 'Job title'], bio: ['معرفی کوتاه', 'Bio'], description: ['شرح', 'Description'],
  notes: ['یادداشت', 'Notes'], value: ['مقدار', 'Value'], kind: ['نوع', 'Kind'], format: ['قالب', 'Format'], version: ['نسخه', 'Version'],
  locale: ['زبان', 'Language'], channel: ['کانال', 'Channel'], provider: ['ارائه‌دهنده', 'Provider'], placement: ['جایگاه', 'Placement'],
  // State and workflow
  state: ['وضعیت', 'Status'], status: ['وضعیت', 'Status'], opening: ['ثبت اولیه', 'Opening'], action: ['اقدام', 'Action'],
  stage: ['مرحله', 'Stage'], stageFa: ['مرحله', 'Stage'], priority: ['اولویت', 'Priority'], outcome: ['نتیجه', 'Outcome'],
  reason: ['دلیل', 'Reason'], cancelReason: ['دلیل لغو', 'Cancellation reason'], rejectReason: ['دلیل رد', 'Rejection reason'],
  returnReason: ['دلیل برگشت', 'Return reason'], disqualifyReason: ['دلیل رد صلاحیت', 'Disqualification reason'],
  holdReason: ['دلیل توقف', 'Hold reason'], returnCount: ['دفعات برگشت', 'Times returned'], revisionCount: ['دفعات اصلاح', 'Revision count'],
  clarificationNote: ['پرسش و ابهام', 'Clarification'], decisionNote: ['یادداشت تصمیم', 'Decision note'], discrepancyNote: ['یادداشت مغایرت', 'Discrepancy note'],
  proofNote: ['یادداشت مستند', 'Proof note'], placeNote: ['یادداشت محل', 'Place note'], messageFa: ['پیام', 'Message'],
  waived: ['استثنا خورده', 'Waived'], overriddenBySystemAdministrator: ['با تصمیم مدیر سیستم', 'Overridden by the system administrator'],
  clientDecision: ['تصمیم مشتری', 'Client decision'], clientFeedback: ['بازخورد مشتری', 'Client feedback'], feedbackRecorded: ['بازخورد ثبت شد', 'Feedback recorded'],
  stageZeroVerdict: ['نتیجهٔ بررسی مرحلهٔ صفر', 'Stage-zero verdict'], stageZeroFindings: ['یافته‌های مرحلهٔ صفر', 'Stage-zero findings'], stageZeroAt: ['زمان بررسی مرحلهٔ صفر', 'Stage-zero review time'],
  qualityBand: ['ردهٔ کیفیت', 'Quality band'], qualityScore: ['امتیاز کیفیت', 'Quality score'], completenessScore: ['امتیاز کامل بودن', 'Completeness score'],
  healthScore: ['امتیاز سلامت', 'Health score'], healthStatus: ['وضعیت سلامت', 'Health status'], missingItems: ['موارد ناقص', 'Missing items'],
  // Closure checks
  finalQcDone: ['کنترل کیفیت نهایی انجام شد', 'Final QC done'], financialStatusClear: ['وضعیت مالی روشن است', 'Financial status clear'],
  lessonsLearnedRecorded: ['درس‌آموخته‌ها ثبت شد', 'Lessons learned recorded'], clientApprovalRecorded: ['تأیید مشتری ثبت شد', 'Client approval recorded'],
  closedInSystem: ['در سامانه بسته شد', 'Closed in the system'], allDeliverablesDelivered: ['همهٔ خروجی‌ها تحویل شد', 'All deliverables delivered'],
  closureReportDone: ['گزارش پایان تهیه شد', 'Closure report done'],
  // People and ownership
  ownerId: ['مسئول', 'Owner'], accountOwnerId: ['مالک اکانت', 'Account owner'], salesOwnerId: ['مسئول فروش', 'Sales owner'],
  assigneeId: ['مسئول انجام', 'Assignee'], userId: ['کاربر', 'User'], approverId: ['تأییدکننده', 'Approver'], organizerId: ['برگزارکننده', 'Organizer'],
  reviewedById: ['بررسی‌کننده', 'Reviewed by'], submittedById: ['ارسال‌کننده', 'Submitted by'], acceptedById: ['پذیرنده', 'Accepted by'],
  pricedById: ['قیمت‌گذار', 'Priced by'], pricingApprovedById: ['تأییدکنندهٔ قیمت', 'Price approved by'], createdById: ['ثبت‌کننده', 'Created by'],
  sourceUserId: ['معرف (همکار)', 'Referred by (colleague)'], sourceReferrerId: ['معرف', 'Referrer'], by: ['توسط', 'By'],
  members: ['همکاران', 'Co-assignees'], participantIds: ['شرکت‌کنندگان', 'Participants'], guests: ['مهمانان', 'Guests'],
  roles: ['نقش‌ها', 'Roles'], unit: ['واحد', 'Unit'], departmentCode: ['واحد', 'Unit'], departmentId: ['واحد', 'Unit'], targetDepartmentCode: ['واحد مقصد', 'Target unit'],
  teamId: ['تیم', 'Team'], positionId: ['جایگاه سازمانی', 'Position'], isPrimary: ['رابط اصلی', 'Primary contact'], isActive: ['فعال', 'Active'],
  skills: ['مهارت‌ها', 'Skills'], weeklyCapacityHours: ['ظرفیت هفتگی (ساعت)', 'Weekly capacity (hours)'], hourlyCost: ['هزینهٔ هر ساعت', 'Hourly cost'],
  workStartHour: ['ساعت شروع کار', 'Work start hour'], workEndHour: ['ساعت پایان کار', 'Work end hour'], workingDays: ['روزهای کاری', 'Working days'],
  mustChangePassword: ['باید رمز را عوض کند', 'Must change password'], passwordSet: ['رمز تعیین شد', 'Password set'], temporary: ['موقت', 'Temporary'],
  lastLoginAt: ['آخرین ورود', 'Last sign-in'], lockedUntil: ['قفل تا', 'Locked until'], phoneVerifiedAt: ['تأیید شمارهٔ همراه', 'Phone verified'],
  peopleKept: ['همکاران نگه‌داشته', 'People kept'], peopleRemoved: ['همکاران برداشته', 'People removed'], peopleDeleted: ['همکاران حذف‌شده', 'People deleted'],
  // Related records
  companyId: ['مشتری', 'Client'], contactId: ['رابط', 'Contact'], projectId: ['پروژه', 'Project'], project: ['پروژه', 'Project'],
  opportunityId: ['فرصت فروش', 'Opportunity'], briefId: ['بریف', 'Brief'], brief: ['بریف', 'Brief'], proposalId: ['پروپوزال', 'Proposal'],
  workOrderId: ['سفارش کار', 'Work order'], taskId: ['وظیفه', 'Task'], meetingId: ['جلسه', 'Meeting'], supplierId: ['تأمین‌کننده', 'Supplier'],
  supplier: ['تأمین‌کننده', 'Supplier'], roomId: ['اتاق', 'Room'], parkingId: ['پارکینگ', 'Parking'], resourceIds: ['منابع', 'Resources'],
  clientInvoiceId: ['فاکتور مشتری', 'Client invoice'], clientInvoice: ['فاکتور مشتری', 'Client invoice'], formCode: ['فرم', 'Form'],
  // Contact details
  email: ['ایمیل', 'Email'], phone: ['تلفن', 'Phone'], website: ['وب‌سایت', 'Website'], address: ['نشانی', 'Address'], postalCode: ['کد پستی', 'Postal code'],
  nationalId: ['شناسهٔ ملی', 'National ID'], economicCode: ['کد اقتصادی', 'Economic code'], industry: ['صنعت', 'Industry'],
  source: ['منبع', 'Source'], sourceChannel: ['کانال آشنایی', 'Source channel'], need: ['نیاز', 'Need'],
  // Brief and scope
  businessObjective: ['هدف کسب‌وکار', 'Business objective'], objective: ['هدف', 'Objective'], targetAudience: ['مخاطب هدف', 'Target audience'],
  successCriteria: ['معیار موفقیت', 'Success criteria'], constraints: ['محدودیت‌ها', 'Constraints'], competitorContext: ['رقبا', 'Competitors'],
  expectedDeliverables: ['خروجی‌های مورد انتظار', 'Expected deliverables'], expectedOutput: ['خروجی مورد انتظار', 'Expected output'],
  budgetRange: ['بازهٔ بودجه', 'Budget range'], desiredDeadline: ['موعد مورد نظر', 'Desired deadline'], unitsNeeded: ['واحدهای لازم', 'Units needed'],
  scope: ['دامنهٔ کار', 'Scope'], inScope: ['در دامنه', 'In scope'], outOfScope: ['خارج از دامنه', 'Out of scope'], scopeOfWork: ['شرح کار', 'Scope of work'],
  approach: ['رویکرد', 'Approach'], outputFormat: ['قالب خروجی', 'Output format'], requiredResources: ['منابع لازم', 'Required resources'],
  executiveSummary: ['خلاصهٔ مدیریتی', 'Executive summary'], timelineSummary: ['خلاصهٔ زمان‌بندی', 'Timeline summary'],
  deliverablesSummary: ['خلاصهٔ خروجی‌ها', 'Deliverables summary'], steps: ['گام‌ها', 'Steps'], sections: ['بخش‌ها', 'Sections'],
  fonts: ['قلم‌ها', 'Fonts'], colors: ['رنگ‌ها', 'Colours'], links: ['پیوندها', 'Links'], notEmbedded: ['قلم‌های جاسازی‌نشده', 'Fonts not embedded'],
  // Money
  estimatedValue: ['ارزش تخمینی', 'Estimated value'], contractValue: ['مبلغ قرارداد', 'Contract value'], originalContractValue: ['مبلغ اولیهٔ قرارداد', 'Original contract value'],
  contractCurrency: ['ارز قرارداد', 'Contract currency'], currency: ['ارز', 'Currency'], fxRate: ['نرخ تبدیل', 'Exchange rate'], fxRateDate: ['تاریخ نرخ تبدیل', 'Exchange rate date'],
  plannedBudget: ['بودجهٔ برنامه‌ریزی‌شده', 'Planned budget'], budget: ['بودجه', 'Budget'], salePrice: ['قیمت فروش', 'Sale price'], totalCost: ['بهای تمام‌شده', 'Total cost'],
  marginPercent: ['درصد سود', 'Margin %'], commissionPercent: ['درصد کمیسیون', 'Commission %'], quotedAmount: ['مبلغ پیشنهادی', 'Quoted amount'],
  clientAmount: ['مبلغ مشتری', 'Client amount'], originalClientAmount: ['مبلغ اولیهٔ مشتری', 'Original client amount'], netAmount: ['مبلغ خالص', 'Net amount'],
  originalNetAmount: ['مبلغ خالص اولیه', 'Original net amount'], agencyRevenue: ['درآمد آژانس', 'Agency revenue'], paymentTerms: ['شرایط پرداخت', 'Payment terms'],
  pricingModel: ['مدل قیمت‌گذاری', 'Pricing model'], pricingRationale: ['دلیل قیمت‌گذاری', 'Pricing rationale'], revenueMethod: ['روش شناسایی درآمد', 'Revenue method'],
  contractScaleBand: ['ردهٔ اندازهٔ قرارداد', 'Contract scale band'], vendorInvoiceNumber: ['شمارهٔ فاکتور تأمین‌کننده', 'Vendor invoice number'],
  vendorInvoiceDate: ['تاریخ فاکتور تأمین‌کننده', 'Vendor invoice date'], vendorInvoiceAmount: ['مبلغ فاکتور تأمین‌کننده', 'Vendor invoice amount'],
  // Time
  dueDate: ['مهلت', 'Due date'], deadline: ['مهلت', 'Deadline'], committedDate: ['تاریخ تعهد', 'Committed date'], plannedStart: ['شروع برنامه‌ریزی‌شده', 'Planned start'],
  plannedEnd: ['پایان برنامه‌ریزی‌شده', 'Planned end'], actualStart: ['شروع واقعی', 'Actual start'], actualEnd: ['پایان واقعی', 'Actual end'],
  startsAt: ['شروع', 'Starts'], endsAt: ['پایان', 'Ends'], expiresAt: ['انقضا', 'Expires'], submittedAt: ['زمان ارسال', 'Submitted at'],
  acceptedAt: ['زمان پذیرش', 'Accepted at'], approvedAt: ['زمان تأیید', 'Approved at'], closedAt: ['زمان بستن', 'Closed at'], completedAt: ['زمان انجام', 'Completed at'],
  deliveredAt: ['زمان تحویل', 'Delivered at'], decidedAt: ['زمان تصمیم', 'Decided at'], confirmedAt: ['زمان تأیید نهایی', 'Confirmed at'],
  cancelledAt: ['زمان لغو', 'Cancelled at'], bookedAt: ['زمان رزرو', 'Booked at'], pricedAt: ['زمان قیمت‌گذاری', 'Priced at'], pricingApprovedAt: ['زمان تأیید قیمت', 'Price approved at'],
  reconciledAt: ['زمان تطبیق', 'Reconciled at'], airedAt: ['زمان پخش', 'Aired at'], flightStart: ['شروع پخش', 'Flight start'], flightEnd: ['پایان پخش', 'Flight end'],
  deletedAt: ['زمان حذف', 'Deleted at'], workedOn: ['روز کار', 'Worked on'], hours: ['ساعت', 'Hours'],
  // Meetings, bookings, files
  quorum: ['حد نصاب', 'Quorum'], catering: ['پذیرایی', 'Catering'], parkingSpaces: ['جای پارک', 'Parking spaces'], fileName: ['نام فایل', 'File name'],
  sizeBytes: ['حجم فایل', 'File size'], brandRole: ['نقش در کتابخانهٔ برند', 'Brand library role'], included: ['موارد همراه', 'Included'],
  withheld: ['بخش‌های حذف‌شده', 'Withheld parts'], records: ['رکوردها', 'Records'], counts: ['شمارش', 'Counts'], fields: ['فیلدها', 'Fields'],
  failures: ['خطاها', 'Failures'], cleared: ['پاک‌شده', 'Cleared'], kept: ['نگه‌داشته', 'Kept'], removed: ['برداشته', 'Removed'],
  bound: ['متصل', 'Bound'], policy: ['سیاست', 'Policy'], rules: ['قواعد', 'Rules'],
  // Invoices and metro bookings (ADR-151: their lists filter on these)
  number: ['شماره', 'Number'], contractId: ['قرارداد', 'Contract'], sellerId: ['فروشنده', 'Seller'], issueDate: ['تاریخ صدور', 'Issue date'],
  subtotal: ['جمع پیش از مالیات', 'Subtotal'], taxPercent: ['درصد مالیات', 'Tax percent'], taxAmount: ['مالیات', 'Tax'], total: ['مبلغ کل', 'Total'],
  paidAmount: ['دریافتی', 'Paid'], clientName: ['نام مشتری', 'Client name'], startDate: ['تاریخ شروع', 'Start date'], endDate: ['تاریخ پایان', 'End date'],
  amount: ['مبلغ', 'Amount'],
};

/** Plumbing, not information: never shown to an ordinary reader. */
const TECHNICAL = new Set([
  'id', 'organizationId', 'createdAt', 'updatedAt', 'updatedById', 'authVersion', 'passwordHash', 'reusedSessionId', 'revokedSessions',
  'legacyRef', 'avatarDocumentId', 'waiverId', 'guard', 'rule',
]);

export const isTechnicalField = (key: string) => TECHNICAL.has(key);
export const hasFieldLabel = (key: string) => key in L;
export function fieldLabel(key: string): string {
  const l = L[key];
  if (l) return isEnglish() ? l[1] : l[0];
  return isEnglish() ? 'Other information' : 'سایر اطلاعات';
}

/** Amounts, shown grouped. */
export const isMoneyField = (key: string) =>
  /(Value|Amount|Price|Cost|Budget|Revenue)$/.test(key) || ['budget', 'salePrice', 'totalCost', 'hourlyCost', 'total', 'subtotal', 'amount'].includes(key);
