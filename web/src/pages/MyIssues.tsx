import { useState } from 'react';
import type { IssueFilters } from '../api';
import { cx } from '../ui';
import { IssuesExplorer } from './IssuesExplorer';

const TABS: { id: string; label: string; filters: IssueFilters; extra?: Record<string, string> }[] = [
  { id: 'open', label: 'Open', filters: { assignee: ['me'], category: ['backlog', 'unstarted', 'started'] } },
  { id: 'progress', label: 'In progress', filters: { assignee: ['me'], category: ['started'] } },
  { id: 'all', label: 'All assigned', filters: { assignee: ['me'] } },
  { id: 'created', label: 'Created', filters: {}, extra: { reporter: 'me' } },
  { id: 'watching', label: 'Watching', filters: { category: ['backlog', 'unstarted', 'started'] }, extra: { watching: 'me' } },
];

export function MyIssuesPage() {
  const [tab, setTab] = useState('open');
  const current = TABS.find((t) => t.id === tab)!;
  return (
    <IssuesExplorer
      key={tab}
      storageKey={`my-issues-${tab}`}
      baseFilters={current.filters}
      extraQuery={current.extra}
      title="My issues"
      layouts={['list', 'board', 'spreadsheet', 'calendar']}
      headerExtra={
        <div className="flex rounded-md bg-zinc-100 p-0.5 text-xs dark:bg-zinc-800">
          {TABS.map((t) => (
            <button key={t.id} onClick={() => setTab(t.id)} className={cx('rounded px-2 py-1', tab === t.id && 'bg-white shadow-sm dark:bg-zinc-700')}>
              {t.label}
            </button>
          ))}
        </div>
      }
    />
  );
}
