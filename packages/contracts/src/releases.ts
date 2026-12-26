import type { Permission } from './permissions.js';

/**
 * ADR-152 — the release registry: what each version of the system brought, in the words of the people who
 * use it. Newest first. A release is written here in the same change as the work it describes, so the notes
 * travel with the code; *that it was deployed*, and when, is never written here — the running system records
 * it itself when the version has started and answers (`release_deployments`), and only deployed releases are shown.
 *
 * Rules for a new entry: a new `version` (the date it is released, with `.2`, `.3` for a second one that day);
 * `features` for what could not be done before, `improvements` for what works better, `fixes` for what was
 * broken; plain words, no file or table names. `builds` is only for releases from before this registry:
 * the commits the server recorded running (`system_upgrades`), so their dates come from that record.
 */
export interface ReleaseItem {
  text: string;
  /** Only told to someone who may use it. */
  permission?: Permission;
}
export interface Release {
  version: string;
  title: string;
  description: string;
  features: ReleaseItem[];
  improvements: ReleaseItem[];
  fixes: ReleaseItem[];
  /** The parts of the system it touches, as the menu names them. */
  modules: string[];
  builds?: readonly string[];
}

export const RELEASES: readonly Release[] = [
  {
    version: '2026.12.26.2',
    title: 'کنترل دسترسی نقش‌های با دسترسی کامل به دست مدیر سیستم',
    description: 'مدیر سیستم حالا می‌تواند دسترسی مدیرعامل، قائم‌مقام و مدیر اکانت را هم مثل هر نقش دیگر محدود کند و هر وقت خواست دوباره کامل کند. نقش خود مدیر سیستم ثابت می‌ماند.',
    features: [
      { text: 'محدود کردن دسترسی نقش‌های با دسترسی کامل و دکمهٔ «بازگرداندن دسترسی کامل» در صفحهٔ نقش‌ها', permission: 'admin.roles' },
    ],
    improvements: [],
    fixes: [],
    modules: ['مدیریت سامانه'],
  },
  {
    version: '2026.12.26.1',
    title: 'افزودن بازاریاب تازه برای همکاران اکانت',
    description: 'کارشناسان اکانت و امور مشتریان هنگام ثبت مشتری یا سرنخ تازه، اگر بازاریاب در فهرست نباشد، همان‌جا آن را می‌افزایند و انتخاب می‌کنند. ویرایش و کنار گذاشتن بازاریابان همچنان با مدیر سیستم است.',
    features: [
      { text: 'دکمهٔ «+ بازاریاب تازه» در ثبت مشتری و سرنخ برای کارشناسان اکانت و امور مشتریان', permission: 'crm.marketer.add' },
    ],
    improvements: [],
    fixes: [],
    modules: ['فروش', 'مشتریان'],
  },
  {
    version: '2026.12.22.4',
    title: 'ظاهر تازهٔ یادداشت‌ها و پیگیری‌ها',
    description: 'جعبهٔ یادداشت ساده‌تر شد: متن، و زیر آن چهار ابزار کوچک برای فایل، نام بردن، مهلت و محرمانگی؛ هر انتخاب به شکل برچسبی کوچک دیده می‌شود و یادداشت‌ها مثل یک گفت‌وگو زیر هم می‌آیند.',
    features: [],
    improvements: [
      { text: 'نوشتن @ فهرست همکاران را باز می‌کند و نام انتخاب‌شده در متن می‌نشیند؛ Ctrl+Enter یادداشت را ثبت می‌کند' },
      { text: 'صفحهٔ «پیگیری‌ها» با زبانه‌های وضعیت و فیلترهای جمع‌وجور' },
    ],
    fixes: [],
    modules: ['یادداشت‌ها', 'پیگیری‌ها'],
  },
  {
    version: '2026.12.22.3',
    title: 'یادداشت محرمانه، نام بردن از همکاران، مهلت و پیگیری',
    description: 'هر یادداشت و پیوست می‌تواند محرمانه باشد و از همکاران نام ببرد؛ زمان ثبت و زمانی که هر نام‌برده آن را دید نمایش داده می‌شود؛ می‌تواند مهلت داشته باشد و اگر از مهلت بگذرد و انجام نشود به نویسنده و نام‌برده‌ها هشدار می‌رسد. صفحهٔ «پیگیری‌ها» همهٔ آن‌ها را با فیلتر و خروجی Excel نشان می‌دهد، و میز اکانت فیلتر پیشرفته دارد.',
    features: [
      { text: 'یادداشت محرمانه: فقط نویسنده، افراد و نقش‌های انتخاب‌شده، نام‌برده‌ها و مدیر سیستم آن را و فایل‌هایش را می‌بینند' },
      { text: 'نام بردن از همکاران در یادداشت (با @) و خبر دادن به آن‌ها، با زمان ثبت و زمان دیدن هر نفر' },
      { text: 'مهلت برای یادداشت، دکمهٔ «انجام شد» و هشدار به نویسنده و نام‌برده‌ها پس از گذشتن مهلت' },
      { text: 'صفحهٔ «پیگیری‌ها» با فیلتر وضعیت، همکار، متن و تاریخ، و خروجی Excel' },
      { text: 'فیلتر پیشرفته، جستجو، بخش، واحد، مرحله و ترتیب در میز اکانت', permission: 'brief.read' },
    ],
    improvements: [
      { text: 'گزارش پرونده: یادداشت‌ها با تاریخ ثبت، نام‌برده‌ها و زمان دیدنشان، مهلت و وضعیت؛ یادداشت محرمانه فقط برای کسی که اجازهٔ خواندنش را دارد' },
    ],
    fixes: [],
    modules: ['یادداشت‌ها', 'پیگیری‌ها', 'میز اکانت', 'گزارش پرونده'],
  },
  {
    version: '2026.12.22.2',
    title: 'هیواترو: رزرو برندهای قطارهای خط ۲',
    description: 'برندهایی که برگهٔ «معشوری» روی کتیبه‌های قطارهای DC211، DC214 و DC215 نام برده بود، رزرو قطعی شدند و این کتیبه‌ها دیگر آزاد دیده نمی‌شوند.',
    features: [
      { text: 'رزرو کتیبه‌ها از روی فایل، با همان بررسی فرم رزرو: کتیبهٔ گرفته‌شده یا غیرفعال پذیرفته نمی‌شود', permission: 'metro.write' },
    ],
    improvements: [],
    fixes: [],
    modules: ['تبلیغات مترو'],
  },
  {
    version: '2026.12.22',
    title: 'هیواترو: فهرست کامل کتیبه‌های قطارها',
    description: 'همهٔ قطارها، واگن‌ها و کتیبه‌های خطوط مترو از فایل کتیبه‌ها وارد سامانه شد؛ هر کتیبه با کد خودش، اندازه و وضعیتی که فایل گفته بود.',
    features: [
      { text: 'هر کتیبه با کد شش‌رقمی، جهت و اندازه‌اش در صفحهٔ هر خط، زیر قطار و واگن خودش', permission: 'metro.read' },
      { text: 'ورود دوبارهٔ فایل کتیبه‌ها: چیزی دو بار ساخته نمی‌شود و چیزی پاک نمی‌شود', permission: 'metro.write' },
    ],
    improvements: [
      { text: 'صفحهٔ آزادی فضاها و گزارش‌ها برای هزاران کتیبه بدون جاافتادگی', permission: 'metro.read' },
    ],
    fixes: [],
    modules: ['تبلیغات مترو'],
  },
  {
    version: '2026.12.19',
    title: 'امنیت: ورود دومرحله‌ای و سپر خودکار',
    description: 'از این نسخه می‌توانید ورود دومرحله‌ای با برنامهٔ احراز هویت گوشی را روشن کنید، و سامانه نشانی‌هایی را که ترافیک مهاجم می‌فرستند خودکار و موقت مسدود می‌کند.',
    features: [
      { text: 'ورود دومرحله‌ای با کد شش‌رقمی برنامهٔ احراز هویت گوشی، با ده کد بازیابی برای گوشی گم‌شده، از «صفحهٔ من»' },
      { text: 'خاموش کردن ورود دومرحله‌ای همکاری که گوشی‌اش را گم کرده، با ذکر دلیل', permission: 'admin.users' },
      { text: 'مسدودسازی خودکار و موقت نشانی‌هایی که ترافیک مهاجم می‌فرستند، با هشدار به مدیر و امکان برداشتن مسدودی', permission: 'admin.audit' },
    ],
    improvements: [
      { text: 'هشدار وقتی از حساب یک همکار درخواستی با الگوی حمله فرستاده شود', permission: 'admin.audit' },
      { text: 'محدودیت تعداد درخواست و اندازهٔ آن در ورودی سرور، و به‌روزرسانی امنیتی کتابخانه‌ها' },
    ],
    fixes: [],
    modules: ['ورود', 'صفحهٔ من', 'هشدارهای امنیتی'],
  },
  {
    version: '2026.12.16',
    title: 'به‌روزرسانی‌های سامانه، پاسخگویی وظایف و زبان فرانسه',
    description: 'از این نسخه، تازه‌های خود سامانه پس از ورود نشان داده می‌شود، مسیر هر وظیفه از سپردن تا پایان با زمان دقیق ثبت می‌شود، و همهٔ سامانه به فرانسه هم خوانده می‌شود.',
    features: [
      { text: 'صفحهٔ «به‌روزرسانی‌های سامانه»: سه نسخهٔ آخر با امکانات تازه، بهبودها، رفع ایرادها و زمان نصب هر کدام' },
      { text: 'پنجرهٔ روزانهٔ تازه‌های سامانه، روزی یک بار پس از ورود' },
      { text: 'ثبت خودکار مسیر هر وظیفه: سپرده شد، رسید، نخستین بار دیده شد، پذیرفته شد، شروع شد، تحویل شد، بررسی شد و پایان یافت', permission: 'task.read' },
      { text: 'دکمهٔ «رد وظیفه» با ذکر دلیل، کنار «پذیرش» و «درخواست توضیح»', permission: 'task.execute' },
      { text: 'صفحهٔ «پاسخگویی وظایف»: چه کسی کار را دید، کی پذیرفت، چقدر طول کشید و چقدر دیر شد، با صافی، جست‌وجو و مرتب‌سازی', permission: 'task.monitor' },
      { text: 'گزارش عملکرد همکاران از رویدادهای ثبت‌شده، در Excel و PDF', permission: 'task.monitor' },
      { text: 'قواعد یادآوری و ارجاع وظایف که مدیر سیستم تنظیم می‌کند', permission: 'admin.settings' },
      { text: 'زبان فرانسه در همهٔ بخش‌ها، با تاریخ، عدد و مبلغ به شیوهٔ فرانسوی' },
    ],
    improvements: [
      { text: 'کسی که وظیفه‌ای به او سپرده می‌شود همان لحظه خبردار می‌شود', permission: 'task.read' },
      { text: 'گزارش کامل پرونده اکنون مسیر زمانی و سابقهٔ پاسخگویی هر وظیفه را هم دارد', permission: 'report.export' },
      { text: 'زبان بدون از دست رفتن فرم‌ها و صافی‌های باز عوض می‌شود' },
    ],
    fixes: [],
    modules: ['وظایف', 'پایش اکانت', 'گزارش‌ها', 'تنظیمات', 'زبان'],
  },
  {
    version: '2026.12.14',
    title: 'صافی در همهٔ فهرست‌ها',
    description: 'فهرست‌های فاکتور، رزرو جلسه و رزرو مترو مانند بقیهٔ فهرست‌ها صافی گرفتند.',
    features: [],
    improvements: [
      { text: 'فهرست فاکتورها با هر بخش خود صافی می‌شود و صافی ذخیره می‌ماند', permission: 'finance.read' },
      { text: 'فهرست رزرو جلسه صافی و مرتب‌سازی دارد', permission: 'meeting.book' },
      { text: 'فهرست رزرو فضاهای مترو صافی و مرتب‌سازی دارد', permission: 'metro.read' },
    ],
    fixes: [],
    modules: ['فاکتورها', 'رزرو جلسه', 'تبلیغات مترو'],
    builds: ['25451b4'],
  },
  {
    version: '2026.12.13',
    title: 'گزارش کامل پرونده، پایش اکانت، سوابق من و صافی‌ها',
    description: 'گزارش‌گیری، پایش کار و پیدا کردن اطلاعات در این نسخه بزرگ‌ترین تغییر را داشت.',
    features: [
      { text: 'گزارش کامل پرونده از سرنخ تا پایان، در PDF و Excel', permission: 'report.export' },
      { text: 'پایش اکانت: کارهای باز پروژه‌ها به‌صورت زنده، با درخواست به‌روزرسانی از مسئول کار', permission: 'task.assign' },
      { text: 'سوابق من: سابقهٔ کار هر فرد، در حد دسترسی خودش' },
      { text: 'آخرین به‌روزرسانی‌های پروژه‌ها در یک صفحه', permission: 'project.read' },
      { text: 'صافی و ذخیرهٔ صافی در فهرست‌ها' },
      { text: 'تکمیل بریف روی یک فرم، با امتیاز کامل بودن پس از هر ذخیره', permission: 'brief.read' },
      { text: 'دادن دسترسی فایل محرمانه به همهٔ دارندگان یک نقش', permission: 'document.write' },
      { text: 'افزودن بازاریاب یا شرکت همکار هنگام ثبت مشتری', permission: 'crm.company.write' },
    ],
    improvements: [
      { text: 'نوار پیشرفت پروژه از وظایف خود پروژه خوانده می‌شود', permission: 'project.read' },
      { text: 'شمارهٔ فاکتور و پیش‌فاکتور را سامانه می‌دهد و هرگز تکراری نمی‌شود', permission: 'finance.read' },
      { text: 'تاریخچهٔ رکوردها با نام افراد و عنوان‌ها خوانده می‌شود، نه با کد' },
      { text: 'گرفتن خروجی و گزارش، دسترسی جداگانهٔ خود را دارد' },
    ],
    fixes: [
      { text: 'هنگام واگذاری دوبارهٔ وظیفه، کسی که کار هم‌اکنون با اوست دیگر پیشنهاد نمی‌شود', permission: 'task.assign' },
      { text: 'پایش اکانت همهٔ وظایف باز را می‌شمارد، هرقدر هم زیاد باشند', permission: 'task.assign' },
    ],
    modules: ['گزارش‌ها', 'پروژه‌ها', 'وظایف', 'بریف‌ها', 'فاکتورها', 'مشتریان', 'فایل‌ها'],
    builds: ['b6962c0', '96a2a7e', 'e73145f', 'c05073c', 'df36b84', '7d3d4d9', 'c8200c3', '002d9da', 'b164fad', 'ce5f505', '504462e', '7888687', '778c3cc', '0a368ba'],
  },
  {
    version: '2026.12.12',
    title: 'محرمانگی فایل‌ها و وضعیت‌های دوطرفهٔ وظیفه',
    description: 'همکاری روی وظیفه‌ها و کنترل اینکه هر فایل را چه کسی می‌خواند.',
    features: [
      { text: 'فایل محرمانه که فقط افراد برگزیدهٔ بارگذارنده آن را می‌خوانند', permission: 'document.write' },
      { text: 'پرسیدن توضیح و واگذاری دوبارهٔ وظیفه، با ثبت دلیل', permission: 'task.read' },
      { text: 'همکاران مشترک یک وظیفه، کنار مسئول آن', permission: 'task.read' },
    ],
    improvements: [
      { text: 'همهٔ مبلغ‌ها سه‌رقم‌سه‌رقم جدا می‌شوند' },
      { text: 'انتخاب فرد از فهرست در جدول‌های فرم' },
      { text: 'یادآوری وظایف دیرشده، روزی یک بار', permission: 'task.read' },
    ],
    fixes: [
      { text: 'تقویم دیگر زیر پنجره‌های باز پنهان نمی‌شود' },
    ],
    modules: ['وظایف', 'فایل‌ها', 'فرم‌ها'],
    builds: ['fa8f6be', '114583f', '18d7eba'],
  },
  {
    version: '2026.11.18',
    title: 'یک منبع برای هر داده و «هیواترو»',
    description: 'هر داده یک جا نگه داشته می‌شود و همه‌جا از همان خوانده می‌شود.',
    features: [
      { text: 'صفحهٔ بازبینی داده برای رکوردهای تکراری و ناقص', permission: 'crm.company.read' },
      { text: 'جست‌وجوی یکپارچه در همهٔ رکوردها' },
      { text: '«هیواترو»، معرفی بخش مترو', permission: 'metro.read' },
    ],
    improvements: [
      { text: 'صفحهٔ هر مشتری همهٔ پرونده‌هایش را یکجا دارد', permission: 'crm.company.read' },
    ],
    fixes: [],
    modules: ['مشتریان', 'جست‌وجو', 'تبلیغات مترو'],
    builds: ['85ab9a1', 'a67c2e9'],
  },
  {
    version: '2026.11.17',
    title: 'تبلیغات مترو، حذف کامل و یادداشت روی هر رکورد',
    description: 'بخش تازهٔ تبلیغات مترو، و اختیار بیشتر برای اصلاح و حذف رکوردها.',
    features: [
      { text: 'بخش تبلیغات مترو: خطوط، ایستگاه‌ها، قطارها، واگن‌ها، فضاها، رزرو، پرداخت و گزارش', permission: 'metro.read' },
      { text: 'حذف کامل رکورد با هرچه به آن وابسته است', permission: 'record.delete' },
      { text: 'یادداشت و فایل روی هر رکورد' },
      { text: 'افزودن و حذف واحد و تیم', permission: 'admin.users' },
    ],
    improvements: [
      { text: 'همکاران اکانت همهٔ بخش‌های هر رکورد را ویرایش می‌کنند', permission: 'record.edit_all' },
      { text: 'سامانه در کار هم‌زمان افراد بیشتر پایدار می‌ماند' },
    ],
    fixes: [],
    modules: ['تبلیغات مترو', 'واحدها', 'یادداشت‌ها'],
    builds: ['5114e8e', '62b9f34', 'd380c81', '7edc953'],
  },
];

/** The release the running code is. */
export const CURRENT_RELEASE: Release = RELEASES[0]!;

/** A release as one reader may see it: what they may not use is left out, and so is a list it empties. */
export function releaseFor(release: Release, permissions: readonly string[]): Release {
  const mine = (items: ReleaseItem[]) => items.filter((i) => !i.permission || permissions.includes(i.permission));
  return { ...release, features: mine(release.features), improvements: mine(release.improvements), fixes: mine(release.fixes) };
}
