import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AVATAR_MAX_MB, AVATAR_TYPES, PROFILE_LIMITS } from '@hiva/contracts';
import { apiDelete, apiGet, apiPatch, apiPost, apiUpload } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useLocale } from '../lib/locale';
import { formatDateTime, localDigits } from '../lib/format';
import { Badge, Button, Card, ErrorBlock, Field, Input, LoadingBlock, Textarea, useToast } from '../components/ui';
import { PageBody, PageHeader } from '../components/Shell';
import { Avatar } from '../components/Avatar';
import { UnitTag, useUnits } from '../components/UnitTag';
import { goToGoogleLink } from './People';
import { LOCALES, LOCALE_NAMES, tr, trx } from '../i18n';
import { roleName, useRoles } from '../lib/roles';
import { SystemNoticeSettings } from './SystemUpdates';

/**
 * One's own page (Hivamis task 4): who one is here, and the ways in — a password, a mobile proved by
 * a code, a Google account — with the devices currently signed in. At least one way in always stays.
 */

interface MyProfile {
  id: string; phone: string | null; phoneVerified: boolean; hasPassword: boolean;
  identities: { id: string; provider: string; email: string | null; createdAt: string; lastUsedAt: string | null }[];
  sessions: { id: string; userAgent: string | null; ipAddress: string | null; createdAt: string; current: boolean }[];
  available: { phone: boolean; google: boolean; telegram?: boolean };
}

const device = (ua: string | null) =>
  !ua ? tr('مرورگر') : /iPhone|iPad/.test(ua) ? tr('آیفون/آیپد') : /Android/.test(ua) ? tr('اندروید') : /Macintosh/.test(ua) ? tr('مک') : /Windows/.test(ua) ? tr('ویندوز') : tr('مرورگر');

export default function Me() {
  useRoles(); // names an organisation's own roles too (audit F-3)
  const { user } = useAuth();
  const { data: units } = useUnits();
  const { data, isLoading, error, refetch } = useQuery<MyProfile>({ queryKey: ['/me/profile'], queryFn: () => apiGet('/me/profile') });
  const toast = useToast();

  // Back from linking Google.
  useEffect(() => {
    const back = new URLSearchParams(window.location.hash.slice(1));
    if (back.get('linked')) toast(tr('حساب گوگل وصل شد.'));
    if (back.get('error') === 'LINKED_ELSEWHERE') toast(tr('این حساب گوگل به حساب دیگری در هیوامیس وصل است.'), 'danger');
    else if (back.get('error') === 'DOMAIN') toast(tr('حساب‌های گوگلِ این دامنه در این سازمان پذیرفته نیستند؛ با حساب گوگل کاری‌تان وارد شوید.'), 'danger');
    else if (back.get('error') === 'GOOGLE_BROWSER') toast(tr('این ورود در مرورگر دیگری آغاز شده است؛ از همین مرورگر دوباره با گوگل وارد شوید.'), 'danger');
    else if (back.get('error')) toast(tr('وصل کردن حساب گوگل انجام نشد.'), 'danger');
    if (window.location.hash) history.replaceState(null, '', window.location.pathname);
  }, [toast]);

  if (isLoading || !user) return <LoadingBlock />;
  if (error || !data) return <ErrorBlock error={error} onRetry={() => void refetch()} />;
  const unit = units?.find((u) => u.code === user.department?.code);

  return (
    <>
      <PageHeader title={tr('صفحهٔ من')} subtitle={tr('روش‌های ورود و دستگاه‌هایی که با آن‌ها وارد شده‌اید')} />
      <PageBody>
        <div className="space-y-5" data-testid="me">
          <Card>
            <div className="flex flex-wrap items-center gap-4 p-5">
              <Avatar name={user.fullName} unit={user.department?.code} color={unit?.color} src={user.avatarUrl} size="lg" />
              {/* A floor for the name's column, so on a phone the link wraps below it rather than squeezing it to a word a line (audit UI-V). */}
              <div className="min-w-[11rem] flex-1">
                <p className="text-lg font-semibold text-ink-900">{user.fullName}</p>
                <p className="text-sm text-ink-600">{trx(user.jobTitle)}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {user.department && <UnitTag code={user.department.code} />}
                  {user.roles.map((r) => <Badge key={r} tone="neutral">{roleName(r)}</Badge>)}
                </div>
              </div>
              <Link to={`/people/${user.id}`} className="text-sm text-brand-700 underline">{tr('صفحهٔ من از دید همکاران')}</Link>
            </div>
          </Card>
          <About />
          <SystemNoticeSettings />
          <div className="grid gap-5 lg:grid-cols-2">
            <WaysIn profile={data} />
            <Devices profile={data} />
          </div>
          <TwoStep hasPassword={data.hasPassword} />
          <Preferences />
        </div>
      </PageBody>
    </>
  );
}

interface AboutMe { avatarUrl: string | null; bio: string | null; pronouncedName: string | null; skills: string[]; links: string[] }

/**
 * What colleagues see of one beyond the name (audit F-6): a photo — re-encoded on the server to a
 * 512px WebP, nothing of the original's metadata kept — and a few words.
 */
function About() {
  const { user, refreshUser } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const picker = useRef<HTMLInputElement>(null);
  const { data } = useQuery<AboutMe>({ queryKey: ['/me/about'], queryFn: () => apiGet('/me/about') });
  const [form, setForm] = useState<{ bio: string; pronouncedName: string; skills: string; links: string } | null>(null);
  const [busy, setBusy] = useState<'photo' | 'save' | null>(null);
  useEffect(() => {
    if (data && Array.isArray(data.skills) && !form) setForm({ bio: data.bio ?? '', pronouncedName: data.pronouncedName ?? '', skills: data.skills.join('، '), links: data.links.join('\n') });
  }, [data, form]);

  const after = async () => {
    await Promise.all([refreshUser(), qc.invalidateQueries({ queryKey: ['/me/about'] }), qc.invalidateQueries({ queryKey: ['/people'] })]);
  };
  const photo = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > AVATAR_MAX_MB * 1024 * 1024) { toast(tr('حداکثر حجم عکس {0} مگابایت است.', localDigits(AVATAR_MAX_MB)), 'danger'); return; }
    setBusy('photo');
    try {
      const fd = new FormData();
      fd.append('file', file);
      await apiUpload('/me/avatar', fd);
      await after();
      toast(tr('عکس شما گذاشته شد.'));
    } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(null); if (picker.current) picker.current.value = ''; }
  };
  const removePhoto = async () => {
    setBusy('photo');
    try { await apiDelete('/me/avatar'); await after(); } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(null); }
  };
  const save = async () => {
    if (!form) return;
    setBusy('save');
    try {
      await apiPatch('/me/about', {
        bio: form.bio, pronouncedName: form.pronouncedName,
        skills: form.skills.split(/[،,\n]/).map((s) => s.trim()).filter(Boolean),
        links: form.links.split(/\s+/).map((s) => s.trim()).filter(Boolean),
      });
      await after();
      toast(tr('ذخیره شد.'));
    } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(null); }
  };

  if (!user || !data || !form) return null;
  return (
    <Card title={tr('دربارهٔ من')} subtitle={tr('آنچه همکاران در صفحهٔ شما و کنار نامتان می‌بینند')}>
      <div className="grid gap-5 p-5 md:grid-cols-[10rem_1fr]" data-testid="about-me">
        <div className="flex flex-col items-center gap-2">
          <Avatar name={user.fullName} unit={user.department?.code} src={data.avatarUrl} size="xl" />
          <input ref={picker} type="file" accept={AVATAR_TYPES.join(',')} hidden onChange={(e) => void photo(e.target.files?.[0])} aria-label={tr('عکس تازه')} />
          <Button size="sm" loading={busy === 'photo'} onClick={() => picker.current?.click()}>{data.avatarUrl ? tr('عکس تازه') : tr('گذاشتن عکس')}</Button>
          {data.avatarUrl && <button type="button" className="text-xs text-rose-700 underline" onClick={() => void removePhoto()}>{tr('برداشتن عکس')}</button>}
          <p className="text-center text-[12px] leading-5 text-ink-500">{tr('مربعی ۵۱۲ پیکسلی ساخته می‌شود؛ اطلاعات دوربین و مکان عکس نگه داشته نمی‌شود.')}</p>
        </div>
        <div className="space-y-3">
          <Field label={tr('چند کلمه دربارهٔ خودتان')} hint={tr('{0} از {1}', localDigits(form.bio.length), localDigits(PROFILE_LIMITS.bio))}>
            <Textarea value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} maxLength={PROFILE_LIMITS.bio} rows={3} dir="auto" />
          </Field>
          <Field label={tr('نامتان چطور خوانده می‌شود')} hint={tr('برای همکارانی که نام را فقط می‌خوانند — مثلاً با اعراب')}>
            <Input value={form.pronouncedName} onChange={(e) => setForm({ ...form, pronouncedName: e.target.value })} maxLength={PROFILE_LIMITS.pronouncedName} dir="auto" />
          </Field>
          <Field label={tr('مهارت‌ها')} hint={tr('با ویرگول جدا کنید؛ تا بیست مورد')}>
            <Input value={form.skills} onChange={(e) => setForm({ ...form, skills: e.target.value })} dir="auto" />
          </Field>
          <Field label={tr('پیوندها')} hint={tr('هر کدام در یک سطر؛ فقط https و تا پنج پیوند')}>
            <Textarea value={form.links} onChange={(e) => setForm({ ...form, links: e.target.value })} rows={2} dir="ltr" />
          </Field>
          <div className="flex justify-end"><Button variant="primary" loading={busy === 'save'} onClick={() => void save()}>{tr('ذخیره')}</Button></div>
        </div>
      </div>
    </Card>
  );
}

function WaysIn({ profile }: { profile: MyProfile }) {
  const qc = useQueryClient();
  const toast = useToast();
  const reload = () => qc.invalidateQueries({ queryKey: ['/me/profile'] });
  // Telegram opens only the Mini App, and goes with the messenger link: never the last way in (audit F-9).
  const ways = (profile.hasPassword ? 1 : 0) + (profile.phoneVerified ? 1 : 0) + profile.identities.filter((i) => i.provider !== 'telegram').length;
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast(ok); await reload(); } catch (e) { toast((e as Error).message, 'danger'); }
  };
  const google = profile.identities.filter((i) => i.provider === 'google');
  const telegram = profile.identities.filter((i) => i.provider === 'telegram');

  return (
    <Card tour="ways-in" title={tr('روش‌های ورود')} subtitle={tr('دست‌کم یک روش همیشه می‌ماند.')}>
      <div className="divide-y divide-ink-100">
        <section className="p-4" data-testid="way-password">
          <p className="mb-2 text-sm font-medium text-ink-800">{tr('ایمیل و رمز عبور')}{' '}{profile.hasPassword ? <Badge tone="success">{tr('فعال')}</Badge> : <Badge tone="neutral">{tr('گذاشته نشده')}</Badge>}</p>
          <PasswordForm hasPassword={profile.hasPassword} onDone={() => void reload()} />
        </section>

        <section className="p-4" data-testid="way-phone">
          <p className="mb-2 text-sm font-medium text-ink-800">
            {tr('شمارهٔ همراه')}{' '}
            {profile.phoneVerified ? <Badge tone="success">{tr('تأییدشده')}</Badge> : <Badge tone="neutral">{tr('تأیید نشده')}</Badge>}
          </p>
          {profile.phoneVerified && (
            <p className="mb-2 flex items-center gap-2 text-sm text-ink-700">
              <span className="ltr">{profile.phone}</span>
              <Button size="sm" variant="ghost" disabled={ways <= 1} title={ways <= 1 ? tr('این تنها راه ورود شماست') : undefined}
                onClick={() => void run(() => apiDelete('/me/phone'), tr('ورود با شمارهٔ همراه برداشته شد.'))}>{tr('برداشتن')}</Button>
            </p>
          )}
          {profile.available.phone
            ? <PhoneForm current={profile.phone} onDone={() => void reload()} />
            : <p className="text-xs text-ink-500">{tr('ارسال پیامک در این نصب فعال نیست.')}</p>}
        </section>

        <section className="p-4" data-testid="way-google">
          <p className="mb-2 text-sm font-medium text-ink-800">{tr('حساب گوگل')}</p>
          {google.map((g) => (
            <p key={g.id} className="mb-2 flex items-center gap-2 text-sm text-ink-700">
              <span className="ltr">{g.email}</span>
              {g.lastUsedAt && <span className="text-[12.5px] text-ink-400">{tr('آخرین ورود {0}', formatDateTime(g.lastUsedAt))}</span>}
              <Button size="sm" variant="ghost" disabled={ways <= 1} title={ways <= 1 ? tr('این تنها راه ورود شماست') : undefined}
                onClick={() => void run(() => apiDelete(`/me/identities/${g.id}`), tr('حساب گوگل جدا شد.'))}>{tr('جدا کردن')}</Button>
            </p>
          ))}
          {profile.available.google
            ? !google.length && <Button size="sm" variant="secondary" onClick={() => void goToGoogleLink().catch((e) => toast((e as Error).message, 'danger'))}>{tr('وصل کردن حساب گوگل')}</Button>
            : !google.length && <p className="text-xs text-ink-500">{tr('ورود با گوگل در این نصب پیکربندی نشده است.')}</p>}
        </section>

        {(profile.available.telegram || telegram.length > 0) && (
          <section className="p-4" data-testid="way-telegram">
            <p className="mb-2 text-sm font-medium text-ink-800">{tr('تلگرام (برنامهٔ درون تلگرام)')}</p>
            {telegram.map((t) => (
              <p key={t.id} className="mb-2 flex flex-wrap items-center gap-2 text-sm text-ink-700">
                <Badge tone="success">{tr('وصل')}</Badge>
                {t.lastUsedAt && <span className="text-[12.5px] text-ink-400">{tr('آخرین ورود {0}', formatDateTime(t.lastUsedAt))}</span>}
                <Button size="sm" variant="ghost" onClick={() => void run(() => apiDelete(`/me/identities/${t.id}`), tr('ورود از تلگرام برداشته شد.'))}>{tr('برداشتن')}</Button>
              </p>
            ))}
            <p className="text-xs leading-6 text-ink-500">
              {telegram.length
                ? tr('برنامهٔ هیوامیس درون تلگرام با همین حساب باز می‌شود. با جدا کردن پیام‌رسان این ورود هم برداشته می‌شود.')
                : tr('با «اتصال پیام‌رسان» از گفت‌وگوی خصوصی با ربات، برنامهٔ هیوامیس درون تلگرام هم با همین حساب باز می‌شود.')}
            </p>
          </section>
        )}
      </div>
    </Card>
  );
}

function PasswordForm({ hasPassword, onDone }: { hasPassword: boolean; onDone: () => void }) {
  const toast = useToast();
  const { signOut } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const strong = next.length >= 12 && /[a-z]/.test(next) && /[A-Z]/.test(next) && /[0-9]/.test(next);
  const save = async () => {
    setBusy(true);
    try {
      if (hasPassword) {
        await apiPost('/auth/change-password', { currentPassword: current, newPassword: next });
        toast(tr('رمز عوض شد؛ همهٔ دستگاه‌ها باید دوباره وارد شوند.'));
        await signOut();
      } else {
        await apiPost('/me/password', { newPassword: next });
        toast(tr('رمز گذاشته شد؛ از این پس با ایمیل و همین رمز هم می‌توانید وارد شوید.'));
        setNext(''); onDone();
      }
    } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(false); }
  };
  return (
    <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
      {hasPassword && <Field label={tr('رمز فعلی')}><Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" className="ltr" /></Field>}
      <Field label={hasPassword ? tr('رمز تازه') : tr('رمز عبور')} hint={tr('دست‌کم ۱۲ نویسه، با حرف کوچک، حرف بزرگ و عدد لاتین')}>
        <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" className="ltr" />
      </Field>
      <Button size="sm" variant="secondary" loading={busy} disabled={!strong || (hasPassword && !current)} onClick={() => void save()}>
        {hasPassword ? tr('عوض کردن رمز') : tr('گذاشتن رمز')}
      </Button>
    </div>
  );
}

function PhoneForm({ current, onDone }: { current: string | null; onDone: () => void }) {
  const toast = useToast();
  const [phone, setPhone] = useState(current ?? '');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(false); }
  };
  return (
    <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
      <Field label={sent ? tr('کد پیامک‌شده') : tr('شمارهٔ همراه برای ورود')}>
        {sent
          ? <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} className="ltr text-center tracking-[0.4em]" aria-label={tr('کد پیامک‌شده')} />
          : <Input type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className="ltr" placeholder="0912 123 4567" aria-label={tr('شمارهٔ همراه برای ورود')} />}
      </Field>
      {sent ? (
        <Button size="sm" variant="primary" loading={busy} disabled={code.length < 6}
          onClick={() => void run(async () => { await apiPost('/me/phone/verify', { phone, code }); toast(tr('شمارهٔ همراه تأیید شد؛ از این پس با آن هم وارد می‌شوید.')); setSent(false); setCode(''); onDone(); })}>
          {tr('تأیید')}
        </Button>
      ) : (
        <Button size="sm" variant="secondary" loading={busy} disabled={!phone.trim()}
          onClick={() => void run(async () => { await apiPost('/me/phone/start', { phone }); setSent(true); })}>
          {tr('فرستادن کد')}
        </Button>
      )}
    </div>
  );
}

function Devices({ profile }: { profile: MyProfile }) {
  const qc = useQueryClient();
  const toast = useToast();
  const reload = () => qc.invalidateQueries({ queryKey: ['/me/profile'] });
  const others = profile.sessions.filter((s) => !s.current).length;
  return (
    <Card tour="devices" title={tr('دستگاه‌های واردشده')} subtitle={tr('هر دستگاهی که نمی‌شناسید را خارج کنید.')}
      action={others > 0 ? <Button size="sm" variant="ghost" onClick={async () => { try { await apiPost('/me/sessions/revoke-others'); toast(tr('دستگاه‌های دیگر خارج شدند.')); await reload(); } catch (e) { toast((e as Error).message, 'danger'); } }}>{tr('خروج همهٔ دستگاه‌های دیگر')}</Button> : undefined}>
      <ul className="divide-y divide-ink-100" data-testid="devices">
        {profile.sessions.map((s) => (
          <li key={s.id} className="flex items-center gap-3 px-4 py-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-ink-800">{device(s.userAgent)}{s.current && <Badge tone="success" className="ms-2">{tr('همین دستگاه')}</Badge>}</p>
              <p className="text-[12.5px] text-ink-500"><span className="ltr">{s.ipAddress}</span>{' · '}{tr('از {0}', formatDateTime(s.createdAt))}</p>
            </div>
            {!s.current && (
              <Button size="sm" variant="ghost" onClick={async () => { try { await apiDelete(`/me/sessions/${s.id}`); toast(tr('دستگاه خارج شد.')); await reload(); } catch (e) { toast((e as Error).message, 'danger'); } }}>{tr('خروج')}</Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Preferences() {
  const { locale, setLocale } = useLocale();
  return (
    <Card title={tr('زبان')}>
      <div className="flex flex-wrap items-center gap-2 p-4">
        {LOCALES.map((l) => (
          <Button key={l} size="sm" lang={l} aria-pressed={locale === l} variant={locale === l ? 'primary' : 'secondary'} onClick={() => void setLocale(l)}>{LOCALE_NAMES[l]}</Button>
        ))}
      </div>
    </Card>
  );
}

interface MfaStatus { enabled: boolean; enabledAt: string | null; recoveryLeft: number; recommended: boolean }

/**
 * Two-step sign-in (security mission 2026-12-19): an authenticator app's six-digit code after the first
 * step, whichever way in. Turned on here by the person themselves; counted on only once a code from the
 * new key is typed back; ten recovery codes shown once, for a lost phone.
 */
function TwoStep({ hasPassword }: { hasPassword: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data } = useQuery<MfaStatus>({ queryKey: ['/auth/mfa'], queryFn: () => apiGet('/auth/mfa') });
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try { await work(); } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(false); }
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ['/auth/mfa'] });
  if (!data) return null;
  return (
    <Card title={tr('ورود دومرحله‌ای')} subtitle={tr('پس از رمز یا هر روش ورود دیگر، کد شش‌رقمی برنامهٔ احراز هویت گوشی هم خواسته می‌شود.')}>
      <div className="space-y-3 p-5 text-sm" data-testid="mfa-card">
        {data.enabled ? (
          <>
            <p className="flex flex-wrap items-center gap-2">
              <Badge tone="success">{tr('روشن')}</Badge>
              {data.enabledAt && <span className="text-ink-500">{tr('از {0}', formatDateTime(data.enabledAt))}</span>}
              <span className="text-ink-500">{tr('{0} کد بازیابی باقی مانده', localDigits(data.recoveryLeft))}</span>
            </p>
            {!turningOff ? (
              <Button size="sm" variant="secondary" onClick={() => setTurningOff(true)}>{tr('خاموش کردن')}</Button>
            ) : (
              <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                {hasPassword && <Field label={tr('رمز فعلی')}><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" className="ltr" /></Field>}
                <Field label={tr('کد ورود دومرحله‌ای')}><Input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} className="ltr" /></Field>
                <Button size="sm" variant="danger" loading={busy} disabled={code.trim().length < 6} onClick={() => void run(async () => {
                  await apiPost('/auth/mfa/disable', { code: code.trim(), password: password || undefined });
                  setTurningOff(false); setCode(''); setPassword('');
                  toast(tr('ورود دومرحله‌ای خاموش شد.'));
                  await refresh();
                })}>{tr('خاموش کردن')}</Button>
              </div>
            )}
          </>
        ) : setup ? (
          <>
            <ol className="list-decimal space-y-1 ps-5 text-ink-700">
              <li>{tr('برنامهٔ احراز هویت (مانند Google Authenticator یا Microsoft Authenticator) را روی گوشی باز کنید.')}</li>
              <li>{tr('روی گوشی، پیوند زیر را بزنید؛ یا در برنامه «افزودن با کلید» را بزنید و این کلید را وارد کنید:')}</li>
            </ol>
            <p className="ltr select-all rounded-lg bg-ink-50 px-3 py-2 text-center font-mono tracking-wider text-ink-900" data-testid="mfa-secret">
              {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
            </p>
            <a href={setup.uri} className="block text-center text-brand-700 underline">{tr('افزودن به برنامهٔ احراز هویت این گوشی')}</a>
            <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
              <Field label={tr('کدی که برنامه نشان می‌دهد')}><Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} className="ltr text-center tracking-[0.3em]" /></Field>
              <Button size="sm" variant="primary" loading={busy} disabled={code.trim().length !== 6} onClick={() => void run(async () => {
                const r = await apiPost<{ recoveryCodes: string[] }>('/auth/mfa/enable', { code: code.trim() });
                setCodes(r.recoveryCodes); setSetup(null); setCode('');
                await refresh();
              })}>{tr('روشن کردن')}</Button>
            </div>
          </>
        ) : (
          <>
            {data.recommended && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800 ring-1 ring-inset ring-amber-200">{tr('حساب شما دسترسی مدیریتی دارد؛ روشن کردن ورود دومرحله‌ای سفارش جدی است.')}</p>}
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void run(async () => setSetup(await apiPost('/auth/mfa/setup')))}>{tr('راه‌اندازی')}</Button>
          </>
        )}
        {codes && (
          <div className="space-y-2 rounded-lg bg-emerald-50 p-3 ring-1 ring-inset ring-emerald-200" data-testid="mfa-recovery">
            <p className="font-medium text-emerald-900">{tr('ورود دومرحله‌ای روشن شد. این ده کد بازیابی را جای امنی نگه دارید؛ هر کدام یک بار کار می‌کند و دیگر نشان داده نمی‌شود.')}</p>
            <ul className="ltr grid grid-cols-2 gap-1 font-mono text-ink-900">{codes.map((c) => <li key={c} className="select-all">{c}</li>)}</ul>
            <Button size="sm" variant="secondary" onClick={() => setCodes(null)}>{tr('نوشتم')}</Button>
          </div>
        )}
      </div>
    </Card>
  );
}
