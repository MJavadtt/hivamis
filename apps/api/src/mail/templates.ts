import { esc } from '../pdf/fmt.js';
import { env } from '../env.js';
import { localeDir } from '@hiva/contracts';
import { say, translate, type Locale } from '../lib/i18n.js';

/**
 * Email bodies, in the language the person keeps on their account (ADR-154); Persian when none is given.
 *
 * Deliberately NOT using the embedded Vazirmatn the PDF layer relies on — mail clients strip
 * @font-face and many block remote fonts outright, so this uses a system stack and accepts
 * whatever the client has. Every message ships a plain-text alternative, because a Persian
 * HTML mail that renders as a wall of unstyled markup is worse than plain text.
 */
export interface MailBody {
  subject: string;
  html: string;
  text: string;
}

/**
 * The owner's logo heads every mail (2026-10-16): a PNG on the installation's own address, because
 * mail clients show no SVG. A client that holds images back shows the alt text instead.
 */
const logoUrl = () => `${(env.PUBLIC_APP_URL || env.CORS_ORIGIN.split(',')[0]!.trim()).replace(/\/+$/, '')}/brand/hiva-logo-email.png`;

const SYSTEM_FONTS =
  "'Vazirmatn','IRANSans','Segoe UI',Tahoma,Arial,sans-serif";

function shell(locale: Locale, title: string, lines: string[], action?: { label: string; url: string }): string {
  return `<!doctype html><html lang="${locale}" dir="${localeDir(locale)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#f8fafc;font-family:${SYSTEM_FONTS};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;">
    <tr><td style="background:#ffffff;border-radius:12px;padding:24px;border:1px solid #e2e8f0;">
      <img src="${esc(logoUrl())}" alt="Hiva" width="120" height="60" style="display:block;margin:0 0 10px;border:0;">
      <p style="margin:0 0 4px;font-size:12px;color:#64748b;">${esc(translate('هیوامیس — سامانه عملیات سازمانی', locale))}</p>
      <h1 style="margin:0 0 16px;font-size:17px;color:#0f172a;">${esc(title)}</h1>
      ${lines.map((l) => `<p style="margin:0 0 10px;font-size:14px;line-height:1.9;color:#334155;">${l}</p>`).join('')}
      ${action ? `<p style="margin:20px 0 0;"><a href="${esc(action.url)}"
          style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;
                 padding:10px 18px;border-radius:8px;font-size:14px;">${esc(action.label)}</a></p>` : ''}
      <p style="margin:20px 0 0;padding-top:14px;border-top:1px solid #e2e8f0;font-size:11px;color:#94a3b8;">
        ${say(locale, 'این پیام به‌صورت خودکار ارسال شده است. برای پیگیری وارد سامانه شوید.', 'This message was sent automatically. Sign in to follow it up.', 'Ce message a été envoyé automatiquement. Connectez-vous pour y donner suite.')}
      </p>
    </td></tr>
  </table>
</body></html>`;
}

const plain = (title: string, lines: string[], url?: string): string =>
  [title, '', ...lines.map((l) => l.replace(/<[^>]+>/g, '')), url ? `\n${url}` : '']
    .join('\n').trim();

/** A value set apart in the sentence, read into the reader's language where the catalogue knows it. */
const strong = (locale: Locale, v: string) => `<strong>${esc(translate(v, locale))}</strong>`;
const view = (locale: Locale) => say(locale, 'مشاهده در سامانه', 'Open in the system', 'Ouvrir dans le système');
/** The kinds of record a clock runs on, as a sentence names them. */
const KINDS: Record<string, [string, string, string]> = {
  task: ['وظیفه', 'task', 'la tâche'], workOrder: ['سفارش کار', 'work order', 'l’ordre de travail'], brief: ['بریف', 'brief', 'le brief'],
  proposal: ['پروپوزال', 'proposal', 'la proposition'], project: ['پروژه', 'project', 'le projet'], deliverable: ['خروجی', 'deliverable', 'le livrable'],
  revision: ['اصلاحیه', 'revision', 'la révision'], changeRequest: ['درخواست تغییر', 'change request', 'la demande de modification'],
  contract: ['قرارداد', 'contract', 'le contrat'], opportunity: ['فرصت فروش', 'opportunity', 'l’opportunité'], lead: ['سرنخ', 'lead', 'le prospect'],
  invoice: ['فاکتور', 'invoice', 'la facture'], formSubmission: ['فرم', 'form', 'le formulaire'], booking: ['رزرو', 'booking', 'la réservation'],
};
const kind = (locale: Locale, v: string) => (KINDS[v] ? say(locale, ...KINDS[v]!) : esc(translate(v, locale)));

export function slaBreachMail(p: {
  policyFa: string; entityFa: string; code: string; url: string;
}, locale: Locale = 'fa'): MailBody {
  const policy = strong(locale, p.policyFa), record = `${kind(locale, p.entityFa)} <strong>${esc(p.code)}</strong>`;
  const title = say(locale, 'نقض مهلت', 'Deadline missed', 'Échéance manquée');
  const lines = [
    say(locale, `مهلت «${policy}» برای ${record} گذشته است.`, `The “${policy}” deadline for ${record} has passed.`, `L’échéance «\u00a0${policy}\u00a0» pour ${record} est dépassée.`),
    say(locale, 'این مورد در گزارش نقض SLA ثبت شده و در داشبورد مدیریتی دیده می‌شود.', 'It is recorded in the SLA breach report and shown on the management dashboard.', 'Elle est enregistrée dans le rapport des SLA manqués et visible sur le tableau de bord de direction.'),
  ];
  const name = translate(p.policyFa, locale);
  return {
    subject: say(locale, `نقض SLA — ${name} (${p.code})`, `SLA breach — ${name} (${p.code})`, `SLA manqué — ${name} (${p.code})`),
    html: shell(locale, title, lines, { label: view(locale), url: p.url }),
    text: plain(title, lines, p.url),
  };
}

export function slaWarningMail(p: {
  policyFa: string; entityFa: string; code: string; remainingFa: string; url: string;
}, locale: Locale = 'fa'): MailBody {
  const policy = strong(locale, p.policyFa), record = `${kind(locale, p.entityFa)} <strong>${esc(p.code)}</strong>`;
  const title = say(locale, 'هشدار نزدیک شدن مهلت', 'Deadline approaching', 'Échéance proche');
  const lines = [
    say(locale, `مهلت «${policy}» برای ${record} رو به اتمام است.`, `The “${policy}” deadline for ${record} is running out.`, `L’échéance «\u00a0${policy}\u00a0» pour ${record} approche.`),
    say(locale, `زمان باقی‌مانده: ${strong(locale, p.remainingFa)}`, `Time left: ${strong(locale, p.remainingFa)}`, `Temps restant\u00a0: ${strong(locale, p.remainingFa)}`),
  ];
  const name = translate(p.policyFa, locale);
  return {
    subject: say(locale, `هشدار SLA — ${name} (${p.code})`, `SLA warning — ${name} (${p.code})`, `Alerte SLA — ${name} (${p.code})`),
    html: shell(locale, title, lines, { label: view(locale), url: p.url }),
    text: plain(title, lines, p.url),
  };
}

export function formApprovalMail(p: {
  formFa: string; code: string; senderFa: string; url: string;
}, locale: Locale = 'fa'): MailBody {
  const form = strong(locale, p.formFa), code = esc(p.code), sender = esc(translate(p.senderFa, locale));
  const title = say(locale, 'درخواست تأیید', 'Approval request', 'Demande de validation');
  const lines = [
    say(locale, `فرم «${form}» (${code}) در انتظار تأیید شماست.`, `The form “${form}” (${code}) awaits your approval.`, `Le formulaire «\u00a0${form}\u00a0» (${code}) attend votre validation.`),
    say(locale, `ارسال‌کننده: ${sender}`, `Sent by: ${sender}`, `Envoyé par\u00a0: ${sender}`),
  ];
  const name = translate(p.formFa, locale);
  return {
    subject: say(locale, `در انتظار تأیید شما — ${name}`, `Awaiting your approval — ${name}`, `En attente de votre validation — ${name}`),
    html: shell(locale, title, lines, { label: say(locale, 'بررسی و تأیید', 'Review and approve', 'Examiner et valider'), url: p.url }),
    text: plain(title, lines, p.url),
  };
}

/** A short letter about the person's own account: its link is set on its own line in the plain text. */
function letter(locale: Locale, to: string, subject: string, name: string, paragraph: string, link: { label: string; url: string }, after = ''): MailBody & { to: string } {
  const greeting = say(locale, `${name} عزیز،`, `Dear ${name},`, `Bonjour ${name},`);
  return {
    to, subject,
    text: `${greeting}\n\n${paragraph}\n${link.url}${after ? `\n\n${after}` : ''}`,
    html: `<div lang="${locale}" dir="${localeDir(locale)}" style="font-family:Tahoma,sans-serif"><p>${esc(greeting)}</p><p>${esc(paragraph)}</p><p><a href="${esc(link.url)}">${esc(link.label)}</a></p>${after ? `<p style="color:#666">${esc(after)}</p>` : ''}</div>`,
  };
}

export const invitationMail = (p: { to: string; name: string; organization: string; url: string; days: number }, locale: Locale = 'fa') => letter(
  locale, p.to, say(locale, `دعوت به هیوامیس — ${p.organization}`, `Invitation to Hivamis — ${p.organization}`, `Invitation à Hivamis — ${p.organization}`), p.name,
  say(locale, `حساب شما در هیوامیس ${p.organization} ساخته شد. برای گذاشتن رمز عبور و ورود، این پیوند را باز کنید:`, `Your account in Hivamis at ${p.organization} is ready. Open this link to set a password and sign in:`, `Votre compte Hivamis chez ${p.organization} est créé. Ouvrez ce lien pour choisir un mot de passe et vous connecter\u00a0:`),
  { label: say(locale, 'گذاشتن رمز عبور', 'Set a password', 'Choisir un mot de passe'), url: p.url },
  say(locale, `پیوند تا ${new Intl.NumberFormat('fa-IR').format(p.days)} روز و فقط یک بار کار می‌کند.`, `The link works once, for ${p.days} days.`, `Le lien ne sert qu’une fois et reste valable ${p.days} jours.`),
);

export const welcomeMail = (p: { to: string; name: string; method: string; url: string }, locale: Locale = 'fa') => letter(
  locale, p.to, say(locale, 'حساب شما در هیوامیس آماده است', 'Your Hivamis account is ready', 'Votre compte Hivamis est prêt'), p.name,
  p.method === 'PHONE' ? say(locale, 'درخواست عضویت شما تأیید شد. با همین شمارهٔ همراه وارد شوید:', 'Your request to join was approved. Sign in with the same mobile number:', 'Votre demande d’adhésion est acceptée. Connectez-vous avec le même numéro de mobile\u00a0:')
    : p.method === 'PASSWORD' ? say(locale, 'درخواست عضویت شما تأیید شد. با همین ایمیل و رمزی که برگزیدید وارد شوید:', 'Your request to join was approved. Sign in with this email and the password you chose:', 'Votre demande d’adhésion est acceptée. Connectez-vous avec cet e-mail et le mot de passe que vous avez choisi\u00a0:')
      : say(locale, 'درخواست عضویت شما تأیید شد. با همان حساب گوگل وارد شوید:', 'Your request to join was approved. Sign in with the same Google account:', 'Votre demande d’adhésion est acceptée. Connectez-vous avec le même compte Google\u00a0:'),
  { label: p.url, url: p.url },
);
