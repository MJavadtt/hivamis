import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiDelete, apiGet, apiPost } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Button, Card, Select, useToast } from './ui';
import { tr } from '../i18n';

interface Member { id: string; user: { id: string; fullName: string; jobTitle: string | null }; addedBy: { fullName: string } | null }

/**
 * Who shares a task besides its one accountable assignee (ADR-138). A co-assignee sees the task, moves
 * it as their role allows and hears when it runs late; whoever may assign tasks adds and removes them.
 */
export function TaskMembers({ taskId, assigneeId, finished }: { taskId: string; assigneeId: string | null; finished: boolean }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const manage = can('task.assign') && !finished;
  const { data: members } = useQuery<Member[]>({ queryKey: [`/tasks/${taskId}/members`], queryFn: () => apiGet(`/tasks/${taskId}/members`) });
  const { data: people } = useQuery<{ items: { id: string; fullName: string }[] }>({
    queryKey: ['/users', 'picker'], queryFn: () => apiGet('/users', { pageSize: 200, active: 'true' }), staleTime: 300_000, enabled: manage,
  });
  const taken = new Set([assigneeId, ...(members ?? []).map((m) => m.user.id)]);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: [`/tasks/${taskId}/members`] }), qc.invalidateQueries({ queryKey: [`/tasks/${taskId}`] })]);

  const add = async () => {
    if (!pick) return;
    setBusy(true);
    try { await apiPost(`/tasks/${taskId}/members`, { userId: pick }); setPick(''); await refresh(); toast(tr('همکار به وظیفه اضافه شد.'), 'success'); }
    catch (e: any) { toast(e?.message ?? tr('عملیات ناموفق بود.'), 'danger'); }
    finally { setBusy(false); }
  };
  const remove = async (userId: string) => {
    setBusy(true);
    try { await apiDelete(`/tasks/${taskId}/members/${userId}`); await refresh(); }
    catch (e: any) { toast(e?.message ?? tr('عملیات ناموفق بود.'), 'danger'); }
    finally { setBusy(false); }
  };

  if (!manage && !members?.length) return null;
  return (
    <Card title={tr('همکاران وظیفه')} subtitle={tr('کنار مسئول اصلی، در همین کار سهیم‌اند')}>
      <ul className="divide-y divide-ink-100 px-4" data-testid="task-members">
        {(members ?? []).map((m) => (
          <li key={m.id} className="flex items-center gap-2 py-2 text-sm">
            <span className="font-medium text-ink-800">{m.user.fullName}</span>
            {m.user.jobTitle && <span className="text-[12.5px] text-ink-400">{m.user.jobTitle}</span>}
            {manage && (
              <button type="button" disabled={busy} onClick={() => void remove(m.user.id)} className="ms-auto text-[12.5px] text-rose-700 hover:underline" aria-label={tr('برداشتن {0}', m.user.fullName)}>
                {tr('برداشتن')}
              </button>
            )}
          </li>
        ))}
        {!members?.length && <li className="py-2 text-[12.5px] text-ink-400">{tr('— همکاری اضافه نشده —')}</li>}
      </ul>
      {manage && (
        <div className="flex gap-2 px-4 pb-3 pt-1">
          <Select aria-label={tr('همکار تازه')} value={pick} onChange={(e) => setPick(e.target.value)} className="flex-1">
            <option value="">{tr('— افزودن همکار —')}</option>
            {people?.items.filter((p) => !taken.has(p.id)).map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
          </Select>
          <Button size="sm" disabled={!pick} loading={busy} onClick={() => void add()}>{tr('افزودن')}</Button>
        </div>
      )}
    </Card>
  );
}
