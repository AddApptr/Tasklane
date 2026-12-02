import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AtSign, Bell, CheckCheck, MessageSquare, MoveRight, Pencil, UserPlus } from '../icons';
import { api, useUserMap, type Notification } from '../api';
import { Avatar, Button, Empty, Spinner, cx, timeAgo, toastError } from '../ui';

const KIND_ICON: Record<string, React.ReactNode> = {
  assigned: <UserPlus className="size-3.5" />,
  mention: <AtSign className="size-3.5" />,
  comment: <MessageSquare className="size-3.5" />,
  state: <MoveRight className="size-3.5" />,
  updated: <Pencil className="size-3.5" />,
};

function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(Date.now() - 86400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

export function InboxPage() {
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const qc = useQueryClient();
  const users = useUserMap();
  const [params, setParams] = useSearchParams();
  const { data = [], isLoading } = useQuery({
    queryKey: ['notifications', 'list', tab],
    queryFn: () => api<Notification[]>(`/api/notifications${tab === 'unread' ? '?unread=1' : ''}`),
  });

  const markRead = async (ids?: string[]) => {
    try {
      await api('/api/notifications/read', { body: ids ? { ids } : {} });
      qc.invalidateQueries({ queryKey: ['notifications'] });
    } catch (e) {
      toastError(e);
    }
  };

  const groups: [string, Notification[]][] = [];
  for (const n of data) {
    const label = dayLabel(n.created_at);
    const last = groups[groups.length - 1];
    if (last && last[0] === label) last[1].push(n);
    else groups.push([label, [n]]);
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <span className="font-medium">Inbox</span>
        <div className="flex rounded-md bg-zinc-100 p-0.5 text-xs dark:bg-zinc-800">
          {(['all', 'unread'] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={cx('rounded px-2 py-1 capitalize', tab === t && 'bg-white shadow-sm dark:bg-zinc-700')}>
              {t}
            </button>
          ))}
        </div>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => markRead()}>
          <CheckCheck className="size-3.5" /> Mark all read
        </Button>
      </div>
      <div className="flex-1 overflow-auto">
        <div className="w-full max-w-5xl px-6 py-4 lg:px-8">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <Spinner />
            </div>
          ) : !data.length ? (
            <Empty icon={<Bell className="size-10" />} title={tab === 'unread' ? 'No unread notifications' : 'Your inbox is empty'}>
              You'll be notified when you're assigned, mentioned with @handle, or when issues you watch change.
            </Empty>
          ) : (
            groups.map(([label, items]) => (
              <div key={label} className="mb-6">
                <div className="mb-1 px-2 text-xs font-semibold uppercase tracking-wide text-zinc-400">{label}</div>
                <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                  {items.map((n) => {
                    const actor = n.actor_id ? users.get(n.actor_id) : null;
                    return (
                      <button
                        key={n.id}
                        onClick={() => {
                          if (!n.read_at) markRead([n.id]);
                          if (n.issue_key) {
                            params.set('peek', n.issue_key);
                            setParams(params);
                          }
                        }}
                        className={cx('flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900', !n.read_at && 'bg-brand-50/50 dark:bg-brand-600/10')}
                      >
                        <span className="relative mt-0.5">
                          <Avatar user={actor} size={24} />
                          <span className="absolute -bottom-1 -right-1 rounded-full bg-white p-0.5 text-zinc-500 dark:bg-zinc-900">{KIND_ICON[n.kind] ?? <Bell className="size-3.5" />}</span>
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={cx('block whitespace-pre-line text-sm', !n.read_at && 'font-medium')}>{n.message}</span>
                          {n.issue_title && (
                            <span className="block truncate text-xs text-zinc-500">
                              {n.issue_key} · {n.issue_title}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-xs text-zinc-400">{timeAgo(n.created_at)}</span>
                        {!n.read_at && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand-600" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
