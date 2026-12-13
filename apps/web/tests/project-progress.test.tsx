import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ProjectProgress } from '../src/pages/Projects';

/** ADR-144: the bar says how far a project is from its tasks, and says plainly when it has none. */
describe('A project’s progress bar', () => {
  it('shows the share of finished tasks, with the counts it comes from', () => {
    render(<ProjectProgress progress={{ done: 3, total: 4, percent: 75 }} />);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('75');
    expect(screen.getByTestId('project-progress').textContent).toContain('۷۵٪ — ۳ از ۴');
  });

  it('says a project has no tasks yet instead of showing 0%', () => {
    render(<ProjectProgress progress={{ done: 0, total: 0, percent: null }} />);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText('بدون وظیفه')).toBeTruthy();
  });
});
