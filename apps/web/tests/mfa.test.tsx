import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../src/components/ui';
import { AuthProvider } from '../src/lib/auth';
import { LocaleProvider } from '../src/lib/locale';
import { getAccessToken, markSignedIn, setAccessToken, wasSignedIn } from '../src/lib/api';
import Login from '../src/pages/Login';
import GoogleReturn from '../src/pages/GoogleReturn';
import Me from '../src/pages/Me';

/** Two-step sign-in (security mission 2026-12-19): no session for the first step alone; set up from one's page. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ME = { id: 'u1', email: 'p@hiva.local', fullName: 'پریسا نیک', jobTitle: 'کارشناس', department: { code: 'S', nameFa: 'فروش' }, organization: { id: 'o', name: 'o', currency: 'IRR' }, roles: ['SALES_REP'], permissions: ['task.read', 'admin.users'], locale: 'fa', mustChangePassword: false };
const METHODS = { organization: 'هیوا', password: true, phone: false, google: false, signup: { open: false, phone: false, google: false } };

type Handler = (path: string, method: string, body: any) => Response | undefined;
function mount(ui: React.ReactNode, handler: Handler, { signedIn = false } = {}) {
  if (signedIn) { setAccessToken('t'); markSignedIn(true); } else { setAccessToken(null); markSignedIn(false); }
  const sent: { method: string; path: string; body: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const p = url.pathname.replace('/api/v1', '');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ method, path: p, body });
    if (p === '/auth/refresh') return signedIn ? json({ accessToken: 't' }) : json({ error: { code: 'UNAUTHORIZED', message: 'x' } }, 401);
    if (p === '/auth/me') return json(ME);
    if (p === '/auth/methods') return json(METHODS);
    if (p === '/departments') return json([]);
    return handler(p, method, body) ?? json({});
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider><LocaleProvider><AuthProvider>
        <MemoryRouter><Routes><Route path="*" element={ui} /></Routes></MemoryRouter>
      </AuthProvider></LocaleProvider></ToastProvider>
    </QueryClientProvider>,
  );
  return sent;
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); window.location.hash = ''; });

describe('Two-step sign-in', () => {
  it('asks for the code after the password, and only then signs in', async () => {
    const sent = mount(<Login />, (p) => {
      if (p === '/auth/login') return json({ mfaRequired: true, mfaToken: 'challenge-token-0123456789', expiresInSeconds: 300 });
      if (p === '/auth/mfa/verify') return json({ accessToken: 'a3' });
      return undefined;
    });
    fireEvent.change(await screen.findByPlaceholderText('name@hiva.local'), { target: { value: 'p@hiva.local' } });
    fireEvent.change(document.querySelector('input[type=password]')!, { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
    const input = await screen.findByLabelText('کد ورود دومرحله‌ای');
    expect(getAccessToken()).toBeNull();
    expect(wasSignedIn()).toBe(false);
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
    await waitFor(() => expect(getAccessToken()).toBe('a3'));
    expect(sent.find((x) => x.path === '/auth/mfa/verify')!.body).toEqual({ mfaToken: 'challenge-token-0123456789', code: '123456' });
  });

  it('sends a Google sign-in on to the code step, never into the app, and not through the address', async () => {
    const replace = vi.fn();
    vi.stubGlobal('location', { ...window.location, hash: '#ticket=abc', pathname: '/auth/google', replace });
    mount(<GoogleReturn />, (p) => (p === '/auth/ticket' ? json({ mfaRequired: true, mfaToken: 'g-challenge-0123456789' }) : undefined));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
    expect(wasSignedIn()).toBe(false);
    expect(sessionStorage.getItem('hiva.mfa-challenge')).toBe('g-challenge-0123456789');
    vi.unstubAllGlobals();
  });

  it('is set up from one’s page, and shows the recovery codes once', async () => {
    const PROFILE = { id: 'u1', phone: null, phoneVerified: false, hasPassword: true, identities: [], sessions: [], available: { phone: false, google: false } };
    const sent = mount(<Me />, (p) => {
      if (p === '/me/profile') return json(PROFILE);
      if (p === '/auth/mfa') return json({ enabled: false, enabledAt: null, recoveryLeft: 0, recommended: true });
      if (p === '/auth/mfa/setup') return json({ secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/Hivamis:p%40hiva.local?secret=JBSWY3DPEHPK3PXP' });
      if (p === '/auth/mfa/enable') return json({ enabled: true, recoveryCodes: ['abcde-fghij', 'klmno-pqrst'] });
      return undefined;
    }, { signedIn: true });
    expect(await screen.findByText(/دسترسی مدیریتی دارد/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'راه‌اندازی' }));
    expect((await screen.findByTestId('mfa-secret')).textContent).toBe('JBSW Y3DP EHPK 3PXP');
    fireEvent.change(screen.getByLabelText('کدی که برنامه نشان می‌دهد'), { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'روشن کردن' }));
    expect((await screen.findByTestId('mfa-recovery')).textContent).toContain('abcde-fghij');
    expect(sent.find((x) => x.path === '/auth/mfa/enable')!.body).toEqual({ code: '654321' });
  });
});
