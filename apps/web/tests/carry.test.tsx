import { describe, it, expect, beforeEach } from 'vitest';
import { useState } from 'react';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { carryScreen, restoreScreen } from '../src/lib/carry';

/** ADR-154: changing the language reloads the page, and the screen comes back as it was left. */
function Screen({ words }: { words: string[] }) {
  const [tab, setTab] = useState(0);
  const [on, setOn] = useState(false);
  const [q, setQ] = useState('');
  const [unit, setUnit] = useState('');
  return (
    <main>
      {[0, 1].map((i) => <button key={i} role="tab" aria-selected={tab === i} onClick={() => setTab(i)}>{words[i]}</button>)}
      <button aria-pressed={on} onClick={() => setOn(!on)}>{words[2]}</button>
      {tab === 1 && (
        <>
          <input aria-label={words[3]} value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="unit" value={unit} onChange={(e) => setUnit(e.target.value)}><option value="" /><option value="MEDIA">m</option></select>
          <input type="password" aria-label="pw" defaultValue="" />
        </>
      )}
      <output>{[tab, on, q, unit].join('|')}</output>
    </main>
  );
}

describe('the screen across a change of language', () => {
  beforeEach(() => sessionStorage.clear());

  it('puts back the tab, the pressed filters and what was typed, though every name has changed', async () => {
    render(<Screen words={['وظایف', 'افراد', 'دیرکرد', 'جست‌وجو']} />);
    fireEvent.click(screen.getByText('افراد'));
    fireEvent.click(screen.getByText('دیرکرد'));
    fireEvent.change(screen.getByLabelText('جست‌وجو'), { target: { value: 'آرمان' } });
    fireEvent.change(screen.getByLabelText('unit'), { target: { value: 'MEDIA' } });
    fireEvent.change(screen.getByLabelText('pw'), { target: { value: 'never-kept' } });
    await carryScreen();
    expect(sessionStorage.getItem('hiva.carry')).not.toContain('never-kept');
    cleanup();
    restoreScreen();
    render(<Screen words={['Tâches', 'Personnes', 'En retard', 'Recherche']} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('1|true|آرمان|MEDIA'), { timeout: 4000 });
  });

  it('leaves another page alone', async () => {
    render(<Screen words={['a', 'b', 'c', 'd']} />);
    fireEvent.click(screen.getByText('b'));
    await carryScreen();
    cleanup();
    window.history.pushState({}, '', '/elsewhere');
    restoreScreen();
    render(<Screen words={['a', 'b', 'c', 'd']} />);
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.getByRole('status').textContent).toBe('0|false||');
    window.history.pushState({}, '', '/');
  });
});
