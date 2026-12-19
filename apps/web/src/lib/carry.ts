import { flushDrafts } from './drafts';

/**
 * Switching the language reloads the page (every label is translated as its module loads), and nothing on the
 * screen may be lost to it (ADR-154). What is typed in a form is a draft on the server already (ADR-122) and
 * is sent off now rather than in a moment; the rest — filters, tabs, switches, a search, the place on the
 * page — is written down here, in this tab only, and put back once the page stands again. Controls are known
 * by their order among their kind, since their names are in another language. Passwords, codes and files are
 * never written down.
 */
const KEY = 'hiva.carry';
const WAIT_MS = 10_000;
const FIELDS = 'input:not([type=password]):not([type=file]):not([type=hidden]), select, textarea';
const PRESSED = 'button[aria-pressed]';
const TABS = '[role=tab]';
const SECRET = /pass|secret|token|otp|key|رمز|توکن|کد/i;

interface Carried { path: string; at: number; tabs: number[]; pressed: boolean[]; fields: (string | boolean | null)[]; scroll: number }

const all = <T extends Element>(selector: string): T[] => [...document.querySelectorAll<T>(`main ${selector.split(', ').join(', main ')}`)];
const isCheck = (el: Element): el is HTMLInputElement & { type: 'checkbox' | 'radio' } => el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio');
const secret = (el: Element) => SECRET.test(`${el.getAttribute('name') ?? ''} ${el.getAttribute('autocomplete') ?? ''} ${el.getAttribute('aria-label') ?? ''} ${(el as HTMLInputElement).labels?.[0]?.textContent ?? ''}`);
const here = () => window.location.pathname + window.location.search;

/** Writes the screen down, and waits for what was typed to reach the server. */
export async function carryScreen(): Promise<void> {
  try {
    const carried: Carried = {
      path: here(), at: Date.now(), scroll: window.scrollY,
      tabs: all(TABS).flatMap((t, i) => (t.getAttribute('aria-selected') === 'true' ? [i] : [])),
      pressed: all(PRESSED).map((b) => b.getAttribute('aria-pressed') === 'true'),
      fields: all<HTMLInputElement>(FIELDS).map((f) => (secret(f) ? null : isCheck(f) ? f.checked : f.value)),
    };
    sessionStorage.setItem(KEY, JSON.stringify(carried));
  } catch { /* private mode: the drafts still carry the forms */ }
  await flushDrafts();
}

/** As if the person had done it: React reads the change through its own handlers. */
function give(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string | boolean): boolean {
  if (isCheck(el)) { if (el.checked !== value) el.click(); return true; }
  if (el.value === value) return true;
  if (el instanceof HTMLSelectElement && ![...el.options].some((o) => o.value === value)) return false;
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  return true;
}

/** Puts the screen back after the reload; gives way the moment the person does anything themselves. */
export function restoreScreen(): void {
  let c: Carried;
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return;
    sessionStorage.removeItem(KEY);
    c = JSON.parse(raw) as Carried;
  } catch { return; }
  if (c.path !== here() || Date.now() - c.at > 60_000) return;
  const until = Date.now() + WAIT_MS;
  let stopped = false;
  const stop = (e?: Event) => { if (!e || e.isTrusted) { stopped = true; for (const t of ['pointerdown', 'keydown']) window.removeEventListener(t, stop, true); } };
  for (const t of ['pointerdown', 'keydown']) window.addEventListener(t, stop, true);
  const given = new Set<number>();
  const step = () => {
    if (stopped || here() !== c.path) return;
    if (Date.now() > until) { stop(); return; }
    const tabs = all<HTMLElement>(TABS);
    const tab = c.tabs.find((i) => tabs[i] && tabs[i]!.getAttribute('aria-selected') !== 'true');
    if (tab !== undefined) tabs[tab]!.click();
    else {
      const pressed = all<HTMLElement>(PRESSED);
      const button = pressed.length === c.pressed.length ? pressed.find((b, i) => (b.getAttribute('aria-pressed') === 'true') !== c.pressed[i]) : undefined;
      const fields = all<HTMLInputElement>(FIELDS);
      if (button) button.click();
      // Only a screen with the same fields is the same screen; one at a time, as each may change the next.
      else if (fields.length === c.fields.length) {
        const next = c.fields.findIndex((v, i) => v !== null && !given.has(i) && !fields[i]!.disabled);
        if (next < 0) { window.scrollTo({ top: c.scroll }); stop(); return; }
        if (give(fields[next]!, c.fields[next]!)) { given.add(next); setTimeout(step, 0); return; }
      }
    }
    setTimeout(step, 120);
  };
  setTimeout(step, 120);
}
