import React, { useEffect, useState } from 'react';
import { Download, KeyRound } from 'lucide-react';
import type { AccountRecord, TaskProviderAnalytics } from '../../packages/shared-types/index.ts';
import { apiRequest, getAuthToken } from '../lib/api';

interface AnalyticsData {
  totals: {
    total: number;
    completed: number;
    rejected: number;
    failed: number;
    pending: number;
    avgCompletionMinutes: number;
  };
  accounts: AccountRecord[];
}

export const AnalyticsView: React.FC = () => {
  const [range, setRange] = useState('30d');
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [providerAnalytics, setProviderAnalytics] = useState<TaskProviderAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      apiRequest<AnalyticsData>(`/api/analytics?range=${range}`),
      apiRequest<TaskProviderAnalytics>('/api/providers/analytics').catch(() => null),
    ])
      .then(([res, provRes]) => {
        if (active) {
          setData(res);
          setProviderAnalytics(provRes);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [range]);

  const handleDownloadCsv = async () => {
    const token = getAuthToken();
    const res = await fetch('/api/analytics/export.csv', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `automation-analytics-${range}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totals = data?.totals || { total: 0, completed: 0, rejected: 0, failed: 0, pending: 0, avgCompletionMinutes: 0 };
  const finished = totals.completed + totals.rejected + totals.failed;
  const completionRate = finished > 0 ? Math.round((totals.completed / finished) * 100) : 0;
  const rejectionRate = finished > 0 ? Math.round((totals.rejected / finished) * 100) : 0;
  const provSummary = providerAnalytics?.summary;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#121317] text-white px-5 py-4 border border-white/10">
        <div>
          <h1 className="text-lg font-semibold">Analytics & Reports</h1>
          <p className="text-xs text-zinc-400">Real-time database calculations · Per-account & API key performance</p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={range}
            onChange={(e) => setRange(e.target.value)}
            className="h-9 px-3 rounded-xl bg-[#0A0A0C] border border-white/15 text-xs text-white"
          >
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
          </select>
          <button
            type="button"
            onClick={handleDownloadCsv}
            className="h-9 px-4 rounded-full bg-white text-black text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-zinc-200"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Global Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          ['Total Tasks', totals.total],
          ['Completed', totals.completed],
          ['Rejected', totals.rejected],
          ['Failed', totals.failed],
          ['Completion Rate', `${completionRate}%`],
          ['Avg Time', `${totals.avgCompletionMinutes}m`],
        ].map(([label, val]) => (
          <div key={String(label)} className="rounded-2xl bg-white text-[#111215] border border-zinc-200 p-4">
            <p className="text-xs text-zinc-500">{label}</p>
            <p className="text-2xl font-bold tabular-nums mt-1">{loading && !data ? '—' : val}</p>
          </div>
        ))}
      </div>

      {/* Dedicated Provider API Key Analytics & Income Summary */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#111215]" />
            <h2 className="text-sm font-bold">Provider API Key Metrics & Income</h2>
          </div>
          <span className="text-xs font-mono font-bold text-emerald-700 tabular-nums">
            Total Earned: {provSummary?.currency || 'BDT'} {(provSummary?.total_earnings || 0).toFixed(2)}
          </span>
        </div>

        <div className="p-5 grid grid-cols-2 sm:grid-cols-5 gap-3 border-b border-zinc-100 text-xs">
          <div className="rounded-xl bg-zinc-50 p-3">
            <p className="text-zinc-500">API Tasks Received</p>
            <p className="text-lg font-bold tabular-nums mt-0.5">{provSummary?.total_received || 0}</p>
          </div>
          <div className="rounded-xl bg-zinc-50 p-3">
            <p className="text-zinc-500">Approved</p>
            <p className="text-lg font-bold tabular-nums text-sky-700 mt-0.5">{provSummary?.approved_count || 0}</p>
          </div>
          <div className="rounded-xl bg-zinc-50 p-3">
            <p className="text-zinc-500">Completed</p>
            <p className="text-lg font-bold tabular-nums text-emerald-700 mt-0.5">{provSummary?.completed_count || 0}</p>
          </div>
          <div className="rounded-xl bg-zinc-50 p-3">
            <p className="text-zinc-500">Rejected</p>
            <p className="text-lg font-bold tabular-nums text-red-600 mt-0.5">{provSummary?.rejected_count || 0}</p>
          </div>
          <div className="rounded-xl bg-zinc-50 p-3">
            <p className="text-zinc-500">Skipped</p>
            <p className="text-lg font-bold tabular-nums text-amber-700 mt-0.5">{provSummary?.skipped_count || 0}</p>
          </div>
        </div>

        {providerAnalytics && providerAnalytics.perProvider.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-50 border-b border-zinc-200 text-zinc-500">
                <tr>
                  <th className="py-2.5 px-5 font-semibold">Provider / API Key</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Received</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Approved</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Completed</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Rejected</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Skipped</th>
                  <th className="py-2.5 px-5 font-semibold text-right">Income Earned</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {providerAnalytics.perProvider.map((p) => (
                  <tr key={p.provider_id} className="hover:bg-zinc-50">
                    <td className="py-3 px-5 font-semibold">{p.provider_name}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{p.total_received}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-sky-700">{p.approved_count}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">{p.completed_count}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-red-600">{p.rejected_count}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700">{p.skipped_count}</td>
                    <td className="py-3 px-5 text-right font-mono tabular-nums font-bold text-emerald-700">
                      {p.currency} {p.total_earnings.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Per-Account Breakdown Table */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-200 flex items-center justify-between">
          <h2 className="text-sm font-bold">Account-Wise Performance Breakdown</h2>
          <span className="text-xs text-zinc-500 tabular-nums">Rejection rate overall: {rejectionRate}%</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-zinc-50 border-b border-zinc-200 text-zinc-500">
              <tr>
                <th className="py-3 px-5 font-semibold">Account</th>
                <th className="py-3 px-4 font-semibold">Platform</th>
                <th className="py-3 px-4 font-semibold text-right">Assigned</th>
                <th className="py-3 px-4 font-semibold text-right">Completed</th>
                <th className="py-3 px-4 font-semibold text-right">Rejected</th>
                <th className="py-3 px-4 font-semibold text-right">Skipped</th>
                <th className="py-3 px-4 font-semibold text-right">Failed</th>
                <th className="py-3 px-4 font-semibold text-right">Pending</th>
                <th className="py-3 px-5 font-semibold text-right">Success Rate</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {(data?.accounts || []).map((acc) => (
                <tr key={acc.id} className="hover:bg-zinc-50">
                  <td className="py-3.5 px-5 font-semibold">
                    {acc.display_name} <span className="text-zinc-500 font-normal">· {acc.username}</span>
                  </td>
                  <td className="py-3.5 px-4 capitalize text-zinc-600">{acc.platform}</td>
                  <td className="py-3.5 px-4 text-right font-mono tabular-nums">{acc.stats.total}</td>
                  <td className="py-3.5 px-4 text-right font-mono tabular-nums text-emerald-700">
                    {acc.stats.completed}
                  </td>
                  <td className="py-3.5 px-4 text-right font-mono tabular-nums text-red-600">{acc.stats.rejected}</td>
                  <td className="py-3.5 px-4 text-right font-mono tabular-nums text-amber-700">
                    {acc.stats.skipped || 0}
                  </td>
                  <td className="py-3.5 px-4 text-right font-mono tabular-nums text-amber-700">{acc.stats.failed}</td>
                  <td className="py-3.5 px-4 text-right font-mono tabular-nums">{acc.stats.pending}</td>
                  <td className="py-3.5 px-5 text-right font-mono tabular-nums font-bold">
                    {acc.stats.completion_rate}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
