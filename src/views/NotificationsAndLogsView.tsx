import React, { useEffect, useState } from 'react';
import { Bell, CheckCheck, Shield } from 'lucide-react';
import type { NotificationRecord } from '../../packages/shared-types/index.ts';
import { apiRequest } from '../lib/api';
import { VirtualList } from '../components/VirtualList';

export const NotificationsView: React.FC<{ onUpdated: () => void }> = ({ onUpdated }) => {
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ notifications: NotificationRecord[] }>('/api/notifications');
      setItems(res.notifications);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const markRead = async (id: string) => {
    await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
    await load();
    onUpdated();
  };

  const markAllRead = async () => {
    await apiRequest('/api/notifications/read-all', { method: 'POST' });
    await load();
    onUpdated();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#121317] text-white px-5 py-4 border border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          <Bell className="w-5 h-5 text-zinc-300 shrink-0" />
          <div className="min-w-0">
            <h1 className="text-lg font-semibold">Notifications</h1>
            <p className="text-xs text-zinc-400">Task arrivals, approvals, sessions, and training alerts</p>
          </div>
        </div>
        <button
          type="button"
          onClick={markAllRead}
          className="px-4 py-2 rounded-full bg-white text-black text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
        >
          <CheckCheck className="w-3.5 h-3.5" />
          Mark All Read
        </button>
      </div>

      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 divide-y divide-zinc-100 overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="p-6 text-xs text-zinc-500">Loading notifications...</div>
        ) : (
          items.map((n) => (
            <div
              key={n.id}
              className={`px-5 py-4 flex items-start justify-between gap-4 ${
                n.is_read ? 'bg-white' : 'bg-zinc-50'
              }`}
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#111215] break-words">
                  {!n.is_read && <span className="inline-block w-2 h-2 rounded-full bg-[#111215] mr-2" />}
                  {n.title}
                </p>
                <p className="text-xs text-zinc-600 mt-1 break-words">{n.message}</p>
                <p className="text-[11px] text-zinc-400 font-mono mt-1">
                  {new Date(n.created_at).toLocaleString()}
                </p>
              </div>
              {!n.is_read && (
                <button
                  type="button"
                  onClick={() => markRead(n.id)}
                  className="px-3 py-1 rounded-lg border border-zinc-200 text-xs font-semibold hover:bg-zinc-100 shrink-0"
                >
                  Mark Read
                </button>
              )}
            </div>
          ))
        )}
        {!loading && items.length === 0 && (
          <div className="p-10 text-center text-xs text-zinc-500">No notifications recorded yet.</div>
        )}
      </div>
    </div>
  );
};

interface AuditLog {
  id: string;
  actor: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  ip_address: string;
  created_at: string;
}

export const SecurityLogsView: React.FC = () => {
  const [logs, setLogs] = useState<AuditLog[]>([]);

  useEffect(() => {
    apiRequest<{ logs: AuditLog[] }>('/api/audit-logs').then((r) => setLogs(r.logs));
  }, []);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-[#121317] text-white px-5 py-4 border border-white/10 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Shield className="w-5 h-5 text-zinc-300 shrink-0" />
          <div className="min-w-0">
            <h1 className="text-lg font-semibold">Security & Activity Logs</h1>
            <p className="text-xs text-zinc-400">Auditable record of authentication, approvals, permissions, and sessions</p>
          </div>
        </div>
        <a
          href="/api/openapi.json"
          target="_blank"
          rel="noreferrer"
          className="px-3.5 py-2 rounded-full border border-white/15 text-xs font-semibold text-zinc-200 hover:bg-white/10 shrink-0"
        >
          OpenAPI Spec
        </a>
      </div>

      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 overflow-hidden">
        <VirtualList
          items={logs}
          itemHeight={60}
          containerHeight={480}
          getKey={(l) => l.id}
          emptyState={<div className="p-8 text-center text-xs text-zinc-500">No audit entries yet.</div>}
          renderItem={(l) => (
            <div className="h-[60px] px-5 border-b border-zinc-100 flex items-center justify-between gap-4 text-xs">
              <div className="min-w-0">
                <p className="font-semibold text-[#111215] truncate">
                  {l.action.replace(/_/g, ' ')} · <span className="font-mono text-zinc-500">{l.resource_type}</span>
                </p>
                <p className="text-[11px] text-zinc-500 truncate">
                  Actor: {l.actor} · IP: {l.ip_address}
                </p>
              </div>
              <span className="font-mono text-[11px] text-zinc-400 shrink-0">
                {new Date(l.created_at).toLocaleString()}
              </span>
            </div>
          )}
        />
      </div>
    </div>
  );
};
