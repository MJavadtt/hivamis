import type { RoleCode } from './enums.js';

/**
 * Permission catalogue — `<resource>.<action>`.
 *
 * The grants below are the machine-readable form of Doc_H's governance rules. In particular:
 *  • Rule 2 («تفکیک Sales و Account») — Sales holds no project/execution permission after handoff,
 *    Account holds no lead-acquisition permission. The two loops are separated at the permission layer.
 *  • Rule 12 («مدیریت مالی پروژه») — execution units may declare cost but never set the sale price;
 *    `pricing.set_price` is Account+Finance, `pricing.approve` is Management only.
 *  • Rule 13 («شروع اجرای پروژه») — `project.authorize` is Management only.
 */
export const PERMISSIONS = {
  // CRM & Sales
  'crm.lead.read': 'مشاهده سرنخ',
  'crm.lead.write': 'ایجاد/ویرایش سرنخ',
  'crm.lead.convert': 'تبدیل سرنخ به فرصت فروش',
  'crm.opportunity.read': 'مشاهده فرصت فروش',
  'crm.opportunity.write': 'ایجاد/ویرایش فرصت فروش',
  'crm.company.read': 'مشاهده مشتری',
  'crm.company.write': 'ایجاد/ویرایش مشتری',
  'crm.contact.read': 'مشاهده مخاطب',
  'crm.contact.write': 'ایجاد/ویرایش مخاطب',
  'crm.activity.read': 'مشاهده فعالیت/مذاکره',
  'crm.activity.write': 'ثبت فعالیت/مذاکره',
  // The owner (2026-12-26; ADR-163): the account and customer-affairs colleagues add a new marketer where they
  // register a client. Editing or retiring one stays the list keeper's (`admin.settings`).
  'crm.marketer.add': 'افزودن بازاریاب تازه به فهرست بازاریابان',

  // Brief
  'brief.read': 'مشاهده بریف',
  'brief.write': 'تهیه/ویرایش بریف',
  'brief.submit': 'ارسال بریف به اکانت',
  'brief.review': 'کنترل کامل بودن بریف',
  'brief.approve': 'تأیید بریف',
  'brief.return': 'بازگشت بریف ناقص به فروش',

  // Handoff (Sales ↔ Account)
  'handoff.read': 'مشاهده انتقال',
  'handoff.create': 'ایجاد فرم انتقال',
  'handoff.accept': 'پذیرش انتقال',

  // Proposal & Pricing
  'proposal.read': 'مشاهده پروپوزال',
  'proposal.write': 'ایجاد/ویرایش پروپوزال',
  'proposal.integrate': 'یکپارچه‌سازی خروجی واحدها',
  'proposal.deliver_to_sales': 'تحویل پروپوزال به فروش',
  'proposal.unit_approve': 'تأیید پروپوزال به‌عنوان مدیر واحد رسانه',
  'proposal.present': 'ارائه پروپوزال به مشتری',
  'proposal.record_feedback': 'ثبت بازخورد مشتری',
  'pricing.read': 'مشاهده قیمت‌گذاری',
  'pricing.declare_cost': 'اعلام قیمت تمام‌شده',
  'pricing.set_price': 'تعیین قیمت فروش و حاشیهٔ سود',
  'pricing.approve': 'تأیید نهایی قیمت‌گذاری',

  // Project & PMO
  'project.read': 'مشاهده پروژه',
  'project.write': 'ایجاد/ویرایش پروژه',
  'project.authorize': 'صدور مجوز شروع پروژه',
  'project.plan': 'برنامه‌ریزی پروژه',
  'project.execute': 'مدیریت اجرای پروژه',
  'project.close': 'بستن پروژه',
  'project.raci': 'تعیین RACI',

  // Work orders & tasks
  'workorder.read': 'مشاهده سفارش کار',
  'workorder.issue': 'صدور سفارش کار به واحد',
  'workorder.accept': 'پذیرش سفارش کار',
  'workorder.clarify': 'اعلام ابهام',
  'workorder.submit': 'تحویل خروجی سفارش',
  'task.read': 'مشاهده وظیفه',
  'task.write': 'ایجاد/ویرایش وظیفه',
  'task.assign': 'تخصیص وظیفه',
  'task.execute': 'اجرای وظیفه',
  /** ADR-153: who viewed, accepted, started and finished each task and how long it took — within the records one sees. */
  'task.monitor': 'پایش پاسخگویی وظایف و گزارش عملکرد همکاران',
  'deliverable.read': 'مشاهده خروجی',
  'deliverable.write': 'ایجاد/ویرایش خروجی',
  'deliverable.deliver': 'تحویل خروجی به مشتری',

  // Quality control — Doc_H §9, three levels
  'qc.read': 'مشاهده کنترل کیفیت',
  'qc.unit': 'QC سطح ۱ — واحد اجرایی',
  'qc.account': 'QC سطح ۲ — اکانت',
  'qc.final': 'QC سطح ۳ — نهایی',
  'revision.read': 'مشاهده اصلاحیه',
  'revision.create': 'صدور اصلاحیه',
  'revision.execute': 'انجام اصلاح',

  // Change control — Doc_H §8
  'change.read': 'مشاهده درخواست تغییر',
  'change.create': 'ثبت درخواست تغییر',
  'change.scope_review': 'بررسی دامنهٔ تغییر',
  'change.commercial_review': 'بررسی اثر تجاری تغییر',
  'change.approve': 'تأیید نهایی تغییر',

  // Contract & Legal
  'contract.read': 'مشاهده قرارداد',
  'contract.request': 'درخواست انعقاد قرارداد',
  'contract.draft': 'تهیه قرارداد',
  'contract.legal_review': 'بررسی حقوقی',
  'contract.approve': 'تأیید قرارداد',
  'contract.sign': 'ثبت امضای قرارداد',
  'contract.amend': 'ثبت الحاقیه',

  // Finance
  'finance.read': 'مشاهده اطلاعات مالی',
  'finance.proforma': 'صدور پیش‌فاکتور',
  'finance.invoice': 'صدور فاکتور',
  'finance.payment': 'ثبت دریافت/پرداخت',
  'finance.settle': 'تسویه پروژه',
  'finance.budget': 'مدیریت بودجه پروژه',
  'finance.rates': 'ثبت نرخ ارز',
  'media.buy': 'خرید رسانه',

  // Traffic & resources
  'traffic.read': 'مشاهده ترافیک',
  'traffic.manage': 'مدیریت ترافیک و ظرفیت',
  'resource.read': 'مشاهده منابع',
  'resource.allocate': 'تخصیص منابع',
  'supplier.read': 'مشاهده تأمین‌کننده/فریلنسر',
  'supplier.write': 'ثبت تأمین‌کننده/فریلنسر',
  'supplier.request': 'درخواست تأمین منابع خارجی',
  'supplier.approve': 'تأیید تأمین منابع خارجی',
  'supplier.evaluate': 'ارزیابی تأمین‌کننده',

  // Governance registers
  'governance.read': 'مشاهده ریسک/مسئله/تصمیم',
  'governance.write': 'ثبت ریسک/مسئله/تصمیم',
  'governance.waive': 'صدور استثنا بر قوانین حاکم',
  'meeting.read': 'مشاهده جلسات',
  'meeting.write': 'ثبت جلسه و صورتجلسه',
  // Booking rooms and resources for meetings (audit F-9): the meeting platform's roles, as permissions.
  'meeting.book': 'رزرو جلسه، اتاق و تجهیزات',
  'meeting.approve': 'تأیید رزرو جلسه',
  'meeting.view_all': 'مشاهدهٔ همهٔ رزروهای جلسه',
  'resource.manage': 'مدیریت اتاق‌ها، تجهیزات، پارکینگ و پذیرایی',
  'reception.checkin': 'پذیرش مهمانان جلسه',

  // Venues, deployment projects and rentals (ADR-103): the database of places a counter or a stand can
  // go, the projects placed in them, and what is paid for the space — rent, service charge, deposit.
  'venue.read': 'مشاهدهٔ بانک مکان‌ها',
  'venue.write': 'ثبت و ویرایش مکان‌ها و مخاطبانشان',
  'venue.manage': 'بایگانی، ادغام و ورود گروهی مکان‌ها',
  'venue.sms': 'ارسال پیامک به مکان‌ها',
  'site.read': 'مشاهدهٔ پروژه‌های استقرار',
  'site.write': 'ثبت پروژهٔ استقرار، مذاکره، نصب و نیروها',
  'site.contract.approve': 'تأیید قرارداد مکان',
  'site.close': 'بستن پروژهٔ استقرار',
  'site.configure': 'تنظیمات مکان‌ها و اجاره‌داری',
  'rental.read': 'مشاهدهٔ اجاره‌داری و مالی مکان‌ها',
  'rental.manage': 'ثبت تعهد، پرداخت و ودیعهٔ مکان‌ها',
  'rental.approve': 'تأیید کسر از ودیعه',

  // ADR-152: what each version of the system brought, and the daily window that tells of it.
  'system.updates': 'دیدن به‌روزرسانی‌های سامانه',

  // Documents, forms, reporting
  'document.read': 'مشاهده اسناد',
  'document.write': 'بارگذاری اسناد',
  'document.delete': 'حذف اسناد',
  'form.read': 'مشاهده فرم‌ها',
  'form.submit': 'ثبت فرم',
  'form.approve': 'تأیید فرم',
  'form.define': 'تعریف/ویرایش فرم',
  'report.read': 'مشاهده گزارش‌ها',
  'report.executive': 'داشبورد مدیریتی',
  /** ADR-140: taking a report or an export away — PDF dossiers, the case report, Excel and CSV — granted and withdrawn apart from reading. */
  'report.export': 'گرفتن گزارش و خروجی (PDF، Excel، CSV)',
  'customer_success.write': 'ثبت بازخورد و درس‌آموخته',

  // AI & administration
  'ai.use': 'استفاده از دستیار هوش مصنوعی',
  // The local chat assistant (Hivamis task 5): every role has it unless the administrator takes it away.
  'ai.chat': 'گفت‌وگو با دستیار',
  'ai.write': 'نوشتن و بازنویسی با دستیار',
  'ai.image': 'ساخت تصویر با دستیار',
  'ai.configure': 'پیکربندی هوش مصنوعی',
  // Team chat (audit F-5).
  'chat.use': 'گفت‌وگو با همکاران',
  'chat.channel.create': 'ساخت کانال گفت‌وگو',
  // Disclosed oversight: no role holds it by default, only the system administrator gives it, and
  // every look is recorded with its reason (OVERSIGHT_PERMISSIONS below).
  'chat.oversight': 'بازبینی گفت‌وگوها (با ثبت دلیل در سابقهٔ حسابرسی)',
  'admin.users': 'مدیریت کاربران',
  'admin.roles': 'مدیریت نقش‌ها و دسترسی‌ها',
  'admin.settings': 'تنظیمات سیستم',
  'admin.audit': 'مشاهده گزارش حسابرسی',
  'admin.keys': 'کلیدهای API و Webhook',
  'rules.manage': 'تعریف قوانین سازمان روی گردش کار',
  // Client portal (roadmap #34)
  'portal.manage': 'مدیریت پورتال مشتری',
  // Brand library (roadmap #42)
  'brand.manage': 'مدیریت کتابخانهٔ برند مشتری',
  // Whose records a person sees (the owner, 2026-11-14; ADR-127). Without one of these, a person sees
  // the records they own, are assigned to or made — and what hangs off them.
  // Metro advertising (the owner, 2026-11-17; ADR-135).
  'metro.read': 'دیدن مترو: خطوط، قطارها، فضاها، رزروها و گزارش‌ها',
  'metro.write': 'ثبت و ویرایش خطوط، ایستگاه‌ها، قطارها، واگن‌ها و فضاهای تبلیغاتی مترو',
  'metro.book': 'ثبت و ویرایش رزرو، مبلغ و پرداخت فضاهای مترو',
  'record.see_unit': 'دیدن پرونده‌های همکاران واحد خود',
  'record.see_commercial': 'دیدن همهٔ مشتریان، پروژه‌ها، قراردادها و فاکتورها (کار مالی و حقوقی)',
  'record.see_all': 'دیدن پرونده‌های همهٔ همکاران',
  // The owner (2026-11-16; ADR-132): «امکان حذف کامل سرنخ، مشتری و… وجود ندارد». A manager's, over the
  // records they see; what is deleted goes with everything that hangs off it, and the history says so.
  // The owner (2026-11-17; ADR-134): «همکاران اکانت همگی امکان ویرایش هرچیزی را داشته باشند». Every field of
  // a record, past what the ordinary edit locks — what only the system administrator could do before.
  'record.edit_all': 'ویرایش همهٔ بخش‌های هر رکورد (فراتر از قفل‌های ویرایش معمول)',
  'record.delete': 'حذف کامل رکوردها (سرنخ، مشتری، پروژه و…) با هرچه به آن‌ها وابسته است',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

/**
 * Permissions to read what others wrote to each other (audit F-5). Unlike every other permission
 * they are nobody's by default — not even the full-access roles' — and only the system
 * administrator (SUPER_ADMIN) may give them: to a role, or a role holding one to a person. They are
 * never delegated and never put on an API key, and each use is recorded with its reason.
 */
export const OVERSIGHT_PERMISSIONS: readonly Permission[] = ['chat.oversight'];
/**
 * How far a person sees others' records (ADR-127). Not part of «everything»: a full-access role sees
 * the whole organisation only if it is one of SEE_ALL_ROLES; the account manager, who heads a unit,
 * sees that unit.
 */
export const RECORD_SCOPE_PERMISSIONS: readonly Permission[] = ['record.see_unit', 'record.see_commercial', 'record.see_all'];
/** What a full-access role holds: everything but oversight, which is always someone's explicit grant, and how far it sees. */
export const FULL_ACCESS_PERMISSIONS: Permission[] = ALL_PERMISSIONS.filter((p) => !OVERSIGHT_PERMISSIONS.includes(p) && !RECORD_SCOPE_PERMISSIONS.includes(p));
/** The role whose holders alone may give an oversight permission. */
export const OVERSIGHT_GRANTOR_ROLE = 'SUPER_ADMIN';

const READ_ONLY: Permission[] = [
  'crm.lead.read', 'crm.opportunity.read', 'crm.company.read', 'crm.contact.read',
  'crm.activity.read', 'brief.read', 'handoff.read', 'proposal.read', 'project.read',
  'workorder.read', 'task.read', 'deliverable.read', 'qc.read', 'revision.read',
  'change.read', 'contract.read', 'traffic.read', 'resource.read', 'supplier.read',
  'governance.read', 'meeting.read', 'document.read', 'form.read', 'report.read',
  'venue.read', 'site.read', 'metro.read',
];

const SALES_CORE: Permission[] = [
  'crm.lead.read', 'crm.lead.write', 'crm.lead.convert',
  'crm.opportunity.read', 'crm.opportunity.write',
  'crm.company.read', 'crm.company.write', 'crm.contact.read', 'crm.contact.write',
  'crm.activity.read', 'crm.activity.write',
  'brief.read', 'brief.write', 'brief.submit',
  'handoff.read', 'handoff.create',
  // Sales presents and collects feedback but never prices, integrates or executes.
  'proposal.read', 'proposal.present', 'proposal.record_feedback',
  'contract.read', 'contract.request',
  'project.read', 'task.read', 'document.read', 'document.write',
  'form.read', 'form.submit', 'meeting.read', 'meeting.write', 'report.read', 'ai.use',
  // Which places a client's campaign could go is part of the pitch.
  'venue.read', 'metro.read', 'metro.book',
];

const ACCOUNT_CORE: Permission[] = [
  'crm.company.read', 'crm.contact.read', 'crm.contact.write',
  'crm.opportunity.read', 'crm.activity.read', 'crm.activity.write',
  'brief.read', 'brief.review', 'brief.approve', 'brief.return', 'brief.write',
  'handoff.read', 'handoff.accept',
  'proposal.read', 'proposal.write', 'proposal.integrate', 'proposal.deliver_to_sales',
  'pricing.read', 'pricing.set_price', 'media.buy',
  'project.read', 'project.write', 'project.plan', 'project.execute', 'project.raci', 'project.close',
  'workorder.read', 'workorder.issue',
  'task.read', 'task.write', 'task.assign',
  'deliverable.read', 'deliverable.write', 'deliverable.deliver',
  'qc.read', 'qc.account', 'revision.read', 'revision.create',
  'change.read', 'change.create', 'change.scope_review', 'change.commercial_review',
  'contract.read', 'contract.request',
  'finance.read',
  'traffic.read', 'resource.read', 'supplier.read',
  'governance.read', 'governance.write', 'meeting.read', 'meeting.write',
  'document.read', 'document.write', 'form.read', 'form.submit', 'form.approve',
  'report.read', 'customer_success.write', 'ai.use',
  // The client's side of the relationship is Account's (Doc_H §2): who may use the portal, what it shows, the replies.
  'portal.manage',
  // The client's brand is kept by Account and by the units that design to it.
  'brand.manage',
  // A client's campaign placed in venues is run by Account with Operations (ADR-103).
  'venue.read', 'site.read', 'site.write', 'metro.read', 'metro.book',
];

const UNIT_CORE: Permission[] = [
  'brief.read', 'proposal.read',
  'project.read',
  'workorder.read', 'workorder.accept', 'workorder.clarify', 'workorder.submit',
  'task.read', 'task.write', 'task.execute',
  'deliverable.read', 'deliverable.write',
  'qc.read', 'qc.unit', 'revision.read', 'revision.execute',
  'pricing.read', 'pricing.declare_cost', // cost only — never the sale price (Doc_H §12)
  'media.buy', // held by every unit role; the booking guard confines it to the media unit (#31)
  'change.read',
  'supplier.read', 'supplier.request',
  'governance.read', 'governance.write',
  'traffic.read', 'resource.read',
  'meeting.read', 'meeting.write',
  'document.read', 'document.write', 'form.read', 'form.submit', 'report.read', 'ai.use',
  'venue.read', 'metro.read',
];

const FINANCE_CORE: Permission[] = [
  ...READ_ONLY,
  'finance.read', 'finance.proforma', 'finance.invoice', 'finance.payment',
  'finance.budget', 'finance.rates', 'pricing.read', 'pricing.set_price',
  'document.write', 'form.submit', 'ai.use',
  // What is owed and paid for the space (ADR-103).
  'rental.read', 'rental.manage', 'metro.read',
];

const LEGAL_CORE: Permission[] = [
  ...READ_ONLY,
  'contract.draft', 'contract.legal_review', 'contract.amend',
  'document.write', 'form.submit', 'ai.use',
];

const PMO_CORE: Permission[] = [
  ...READ_ONLY,
  'traffic.manage', 'resource.allocate',
  'project.plan', 'task.write', 'task.assign',
  'governance.write', 'meeting.write',
  'document.write', 'form.submit', 'customer_success.write', 'ai.use',
  // Operations finds the places, negotiates, installs and staffs them (ADR-103); it reads the rent, Finance pays it.
  'venue.write', 'site.write', 'rental.read', 'metro.read', 'metro.write', 'metro.book',
];

/**
 * Permissions an API key may never carry (roadmap #46): the ones that would let a key make more
 * keys, more users, other roles, or exceptions to the rules — a leaked key must not be a way in
 * that outlives its discovery.
 */
export const NON_KEY_PERMISSIONS: Permission[] = [
  'admin.users', 'admin.roles', 'admin.keys', 'governance.waive', 'portal.manage', 'rules.manage',
  // Conversations are people's own (audit F-5): no key reads or writes them.
  'chat.use', 'chat.channel.create', 'chat.oversight',
  // A key does not text the venues, nor change the rules the rentals run by (ADR-103).
  'venue.sms', 'site.configure',
];

/**
 * Hivamis task 6: the managing director, the deputy, the system administrator and the account
 * manager hold the whole system — every permission but oversight (audit F-5), fixed, not something an
 * administrator can take back. The process rules (Doc_H's guards) still bind them as they bind everyone; a governed
 * exception (waiver) remains the way past one.
 */
export const FULL_ACCESS_ROLES: readonly RoleCode[] = ['SUPER_ADMIN', 'CEO', 'DEPUTY', 'ACCOUNT_MANAGER'];
/**
 * The owner (2026-12-26; ADR-164): «مدیر سیستم باید بتواند دسترسی کسانی که دسترسی کامل دارند را هم کنترل کند».
 * The full-access roles start with everything, but the system administrator — in their own right, and only they —
 * may narrow one, and give it back in full. The system administrator's own role stays fixed: it is the one that
 * controls the others, and narrowing it could leave nobody able to undo the change.
 */
export const FIXED_ROLES: readonly RoleCode[] = ['SUPER_ADMIN'];
/** A grant of a full-access role that gives it back everything — including permissions added to the code later. */
export const FULL_ACCESS_GRANT = '*';
/** «مدیران بالاتر»: who sees every colleague's records whatever is granted (the owner, 2026-11-14; ADR-127). */
// Account works with every client and project (the owner, 2026-11-17; ADR-134): it sees them all.
export const SEE_ALL_ROLES: readonly RoleCode[] = ['SUPER_ADMIN', 'CEO', 'DEPUTY', 'ACCOUNT_MANAGER', 'ACCOUNT_EXEC'];
/** The system's own administration: users, roles, settings, the audit log, keys and the assistant's set-up. */
export const SYSTEM_ADMIN_PERMISSIONS: readonly Permission[] = ['admin.users', 'admin.roles', 'admin.settings', 'admin.audit', 'admin.keys', 'ai.configure'];
/** What each full-access role holds: everything, and as far as it sees. */
const fullAccessFor = (role: RoleCode): Permission[] =>
  [...FULL_ACCESS_PERMISSIONS, ...(SEE_ALL_ROLES.includes(role) ? ['record.see_all' as const] : ['record.see_unit' as const])];

/**
 * Every other role's permissions are what the organisation's system administrator grants. These are
 * the defaults a role starts with — Doc_H's separation of duties — until the administrator reviews it.
 */
/** What every role holds by default, whatever its part in the process (Hivamis task 5). */
const EVERYONE: Permission[] = ['ai.chat', 'ai.write', 'ai.image', 'chat.use', 'meeting.book'];

export const ROLE_PERMISSIONS: Record<RoleCode, Permission[]> = {
  SUPER_ADMIN: fullAccessFor('SUPER_ADMIN'),
  CEO: fullAccessFor('CEO'),
  DEPUTY: fullAccessFor('DEPUTY'),
  SALES_MANAGER: [
    ...SALES_CORE, 'record.delete', 'crm.company.write', 'report.executive', 'form.approve', 'traffic.read', 'chat.channel.create', 'meeting.approve', 'record.see_unit', ...EVERYONE,
  ],
  SALES_REP: [...SALES_CORE, ...EVERYONE],
  ACCOUNT_MANAGER: fullAccessFor('ACCOUNT_MANAGER'),
  // Every account colleague may edit anything (ADR-134): every field of every record it sees — and it sees
  // them all. Creating, approving and signing stay each role's own (Doc_H's separation of duties).
  ACCOUNT_EXEC: [...ACCOUNT_CORE.filter((p) => p !== 'project.close'), 'crm.lead.read', 'record.edit_all', 'record.see_all', 'system.updates', 'crm.marketer.add', ...EVERYONE],
  UNIT_MANAGER: [...UNIT_CORE, 'record.delete', 'form.approve', 'proposal.unit_approve', 'supplier.write', 'supplier.evaluate', 'task.assign', 'brand.manage', 'chat.channel.create', 'meeting.approve', 'record.see_unit', ...EVERYONE],
  UNIT_MEMBER: [...UNIT_CORE, ...EVERYONE],
  PMO_MANAGER: [...PMO_CORE, 'record.delete', 'report.executive', 'form.approve', 'project.close', 'rules.manage', 'chat.channel.create', 'meeting.approve', 'venue.manage', 'venue.sms', 'site.close', 'site.configure', 'record.see_all', ...EVERYONE],
  PMO_SPECIALIST: [...PMO_CORE, ...EVERYONE],
  FINANCE_MANAGER: [...FINANCE_CORE, 'record.delete', 'finance.settle', 'form.approve', 'report.executive', 'chat.channel.create', 'meeting.approve', 'rental.approve', 'record.see_unit', 'record.see_commercial', ...EVERYONE],
  FINANCE_SPECIALIST: [...FINANCE_CORE, 'record.see_commercial', ...EVERYONE],
  // Doc_H RACI step 26 («امضای قرارداد»): Responsible = Sales/Legal, Accountable = Management.
  // Legal records the signature; management still owns approval via `contract.approve`.
  LEGAL_MANAGER: [...LEGAL_CORE, 'record.delete', 'contract.approve', 'contract.sign', 'form.approve', 'chat.channel.create', 'meeting.approve', 'site.contract.approve', 'record.see_unit', 'record.see_commercial', ...EVERYONE],
  LEGAL_SPECIALIST: [...LEGAL_CORE, 'record.see_commercial', ...EVERYONE],
  VIEWER: [...READ_ONLY, ...EVERYONE],
};

/*
 * ADR-140: every role that reads reports takes them away too until the administrator decides otherwise —
 * the viewer, who only looks, excepted. Withdrawn per role (the role editor) or per person (overrides).
 */
for (const role of Object.keys(ROLE_PERMISSIONS) as RoleCode[]) {
  const ps = ROLE_PERMISSIONS[role];
  if (role !== 'VIEWER' && ps.includes('report.read') && !ps.includes('report.export')) ps.push('report.export');
  // ADR-153: watching the work goes with handing it out, until the administrator withdraws it.
  if (ps.includes('task.assign') && !ps.includes('task.monitor')) ps.push('task.monitor');
}

/**
 * A permission split out of an older one (ADR-140). A role grant saved before the split reached the
 * server knew nothing of it, so it holds the new permission wherever it held the old; a grant saved
 * since says exactly what the administrator chose, and a withdrawal stays withdrawn. The moment of the
 * split is the row its migration wrote to `permission_splits` on that server.
 */
export const SPLIT_PERMISSIONS: readonly { permission: Permission; from: Permission }[] = [
  { permission: 'report.export', from: 'report.read' },
  // ADR-153: whoever hands out tasks could already watch them (ADR-149).
  { permission: 'task.monitor', from: 'task.assign' },
  // ADR-152: the account team hears of the system's own updates.
  { permission: 'system.updates', from: 'record.edit_all' },
  // ADR-163: the account team adds a new marketer where it registers a client.
  { permission: 'crm.marketer.add', from: 'record.edit_all' },
];

/** `arrived`: when each split reached this server, by permission (absent: not yet, so every grant predates it). */
export function withSplitPermissions(permissions: readonly string[], savedAt: Date, arrived: Partial<Record<string, Date>>): string[] {
  const out = [...permissions];
  for (const s of SPLIT_PERMISSIONS) {
    const at = arrived[s.permission];
    if ((!at || savedAt < at) && out.includes(s.from) && !out.includes(s.permission)) out.push(s.permission);
  }
  return out;
}

/** Every role an organisation has: the code's, and its own (audit F-3), each with its permissions. */
export type RoleMap = Record<string, readonly Permission[]>;

/**
 * The roles as an organisation has them: the full-access roles hold everything but oversight unless the system
 * administrator narrowed one (ADR-164; the administrator's own role, never); the rest hold what the administrator granted, or the default until one has been.
 */
export function effectiveRoleMap(granted: Partial<Record<string, readonly string[]>> = {}): RoleMap {
  const out: Record<string, readonly Permission[]> = {};
  const known = (ps: readonly string[]) => ps.filter((p): p is Permission => p in PERMISSIONS);
  for (const role of Object.keys(ROLE_PERMISSIONS) as RoleCode[]) {
    const g = granted[role];
    out[role] = FULL_ACCESS_ROLES.includes(role)
      // ADR-164: a full-access role holds everything until the system administrator narrows it.
      ? (!g || FIXED_ROLES.includes(role) || g.includes(FULL_ACCESS_GRANT) ? fullAccessFor(role) : known(g))
      : (g ? known(g) : ROLE_PERMISSIONS[role]);
  }
  // An organisation's own roles (audit F-3) hold exactly what they were granted — there is no default.
  for (const [role, ps] of Object.entries(granted)) if (!(role in out) && ps) out[role] = known(ps);
  return out;
}

/** Deduplicated grants for a set of roles — under an organisation's map, or the defaults. */
export function permissionsForRoles(roles: readonly string[], map: RoleMap = ROLE_PERMISSIONS): Permission[] {
  const set = new Set<Permission>();
  for (const r of roles) for (const p of map[r] ?? []) set.add(p);
  return [...set];
}

/** The areas permissions belong to, by their prefix — how the administrator reads them (Hivamis task 6). */
export const PERMISSION_GROUPS: readonly { key: string; fa: string; en: string }[] = [
  { key: 'crm', fa: 'مشتریان و فروش', en: 'Clients and sales' },
  { key: 'brief', fa: 'بریف', en: 'Briefs' },
  { key: 'handoff', fa: 'تحویل به اکانت', en: 'Handoff to Account' },
  { key: 'proposal', fa: 'پروپوزال', en: 'Proposals' },
  { key: 'pricing', fa: 'قیمت‌گذاری', en: 'Pricing' },
  { key: 'project', fa: 'پروژه', en: 'Projects' },
  { key: 'workorder', fa: 'سفارش کار', en: 'Work orders' },
  { key: 'task', fa: 'وظیفه', en: 'Tasks' },
  { key: 'deliverable', fa: 'خروجی', en: 'Deliverables' },
  { key: 'qc', fa: 'کنترل کیفیت', en: 'Quality control' },
  { key: 'revision', fa: 'اصلاحیه', en: 'Revisions' },
  { key: 'change', fa: 'درخواست تغییر', en: 'Change requests' },
  { key: 'contract', fa: 'قرارداد', en: 'Contracts' },
  { key: 'finance', fa: 'مالی', en: 'Finance' },
  { key: 'media', fa: 'رسانه', en: 'Media' },
  { key: 'traffic', fa: 'ترافیک و ظرفیت', en: 'Traffic and capacity' },
  { key: 'resource', fa: 'منابع', en: 'Resources' },
  { key: 'supplier', fa: 'تأمین‌کنندگان', en: 'Suppliers' },
  { key: 'governance', fa: 'حاکمیت، ریسک و استثنا', en: 'Governance, risk and waivers' },
  { key: 'meeting', fa: 'جلسه', en: 'Meetings' },
  { key: 'reception', fa: 'پذیرش', en: 'Reception' },
  { key: 'venue', fa: 'بانک مکان‌ها', en: 'Venues' },
  { key: 'site', fa: 'پروژه‌های استقرار', en: 'Deployment projects' },
  { key: 'rental', fa: 'اجاره‌داری', en: 'Rentals' },
  { key: 'document', fa: 'اسناد', en: 'Documents' },
  { key: 'form', fa: 'فرم‌ها', en: 'Forms' },
  { key: 'report', fa: 'گزارش‌ها', en: 'Reports' },
  { key: 'customer_success', fa: 'موفقیت مشتری', en: 'Customer success' },
  { key: 'ai', fa: 'دستیار هوشمند', en: 'AI assistant' },
  { key: 'chat', fa: 'گفت‌وگو با همکاران', en: 'Team chat' },
  { key: 'admin', fa: 'مدیریت سیستم', en: 'Administration' },
  { key: 'system', fa: 'به‌روزرسانی سامانه', en: 'System updates' },
  { key: 'rules', fa: 'قوانین سازمان', en: "Organisation's rules" },
  { key: 'portal', fa: 'پورتال مشتری', en: 'Client portal' },
  { key: 'brand', fa: 'کتابخانهٔ برند', en: 'Brand library' },
  { key: 'metro', fa: 'تبلیغات مترو', en: 'Metro advertising' },
  { key: 'record', fa: 'دیدن پرونده‌های دیگران', en: "Seeing others' records" },
];
export const permissionGroup = (p: string) => p.split('.')[0]!;
