import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Layers,
  MinusCircle,
  AlertOctagon,
  Shield,
  Sliders,
  ListTodo,
  Users,
} from 'lucide-react';
import type { AccountRecord, DashboardSummary } from '../../packages/shared-types/index.ts';

interface DashboardViewProps {
  data: DashboardSummary | null;
  loading: boolean;
  range: string;
  onRangeChange: (range: string, from?: string, to?: string) => void;
  onNavigate: (section: string, accountId?: string) => void;
}

const PerformanceLineChart: React.FC<{
  timeline: DashboardSummary['timeline'];
}> = ({ timeline }) => {
  const points = useMemo(() => {
    if (timeline.length === 0) {
      return [
        { label: 'Mon', completed: 0, rejected: 0 },
        { label: 'Tue', completed: 0, rejected: 0 },
        { label: 'Wed', completed: 0, rejected: 0 },
        { label: 'Thu', completed: 0, rejected: 0 },
        { label: 'Fri', completed: 0, rejected: 0 },
      ];
    }
    return timeline;
  }, [timeline]);

  const width = 560;
  const height = 210;
  const padX = 36;
  const padY = 24;
  const maxVal = Math.max(4, ...points.map((p) => Math.max(p.completed, p.rejected)));

  const buildCoords = (key: 'completed' | 'rejected') =>
    points.map((p, idx) => {
      const x =
        points.length === 1
          ? width / 2
          : padX + (idx / (points.length - 1)) * (width - padX * 2);
      const y = height - padY - (p[key] / maxVal) * (height - padY * 2);
      return { x, y, val: p[key], label: p.label };
    });

  const compCoords = buildCoords('completed');
  const rejCoords = buildCoords('rejected');

  const toPath = (coords: Array<{ x: number; y: number }>) => {
    if (coords.length === 0) return '';
    if (coords.length === 1) return `M ${coords[0].x} ${coords[0].y}`;
    let d = `M ${coords[0].x} ${coords[0].y}`;
    for (let i = 1; i < coords.length; i++) {
      const prev = coords[i - 1];
      const curr = coords[i];
      const midX = (prev.x + curr.x) / 2;
      d += ` C ${midX} ${prev.y}, ${midX} ${curr.y}, ${curr.x} ${curr.y}`;
    }
    return d;
  };

  const areaPath =
    compCoords.length > 0
      ? `${toPath(compCoords)} L ${compCoords[compCoords.length - 1].x} ${height - padY} L ${compCoords[0].x} ${height - padY} Z`
      : '';

  return (
    <div className="w-full">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-52 overflow-visible">
        <defs>
          <linearGradient id="perfAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#111215" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#111215" stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {[0, 0.25, 0.5, 0.75, 1].map((t, i) => {
          const y = height - padY - t * (height - padY * 2);
          const tickVal = Math.round(t * maxVal);
          return (
            <g key={i}>
              <line x1={padX} y1={y} x2={width - padX} y2={y} stroke="#E5E7EB" strokeWidth="1" />
              <text x={padX - 10} y={y + 4} textAnchor="end" className="fill-zinc-400 text-[10px] font-mono">
                {tickVal}
              </text>
            </g>
          );
        })}

        {areaPath && <path d={areaPath} fill="url(#perfAreaGrad)" />}
        <path d={toPath(rejCoords)} fill="none" stroke="#9CA3AF" strokeWidth="1.75" strokeDasharray="4 4" />
        <path d={toPath(compCoords)} fill="none" stroke="#111215" strokeWidth="2.5" strokeLinecap="round" />

        {compCoords.map((pt, i) => (
          <g key={i}>
            <circle cx={pt.x} cy={pt.y} r="4" fill="#111215" stroke="#FFFFFF" strokeWidth="2" />
            <text x={pt.x} y={height - 4} textAnchor="middle" className="fill-zinc-500 text-[10px]">
              {pt.label.split(',')[0]}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
};

export const DashboardView: React.FC<DashboardViewProps> = ({
  data,
  loading,
  range,
  onRangeChange,
  onNavigate,
}) => {
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');

  if (loading && !data) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-32 rounded-2xl bg-zinc-200/80 lg:bg-white border border-zinc-200" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-72 rounded-2xl bg-zinc-200/80 lg:bg-white border border-zinc-200" />
          <div className="h-72 rounded-2xl bg-zinc-200/80 lg:bg-white border border-zinc-200" />
        </div>
      </div>
    );
  }

  const totals = data?.totals || {
    totalAccounts: 0,
    activeAccounts: 0,
    totalTasks: 0,
    completedTasks: 0,
    pendingTasks: 0,
    rejectedTasks: 0,
    failedTasks: 0,
    awaitingApproval: 0,
  };
  const accounts: AccountRecord[] = data?.accounts || [];

  return (
    <div className="space-y-6">
      {/* MOBILE LAYOUT (Matches Reference Image 1 & Screenshot Update 1) */}
      <div className="lg:hidden space-y-5">
        <div className="rounded-[26px] bg-gradient-to-br from-[#272A34] via-[#12141A] to-[#08090C] border border-white/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_14px_34px_rgba(0,0,0,0.45)] p-5 text-white">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[13px] text-zinc-200 font-semibold">Active Accounts</p>
              <p className="text-[38px] font-bold tabular-nums leading-none mt-2">{totals.activeAccounts}</p>
              <p className="text-xs text-zinc-400 mt-1.5 tabular-nums">
                {totals.totalAccounts} total connected
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('accounts')}
              className="px-4 py-2 rounded-full bg-[#1C1F27] hover:bg-[#252934] border border-white/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.1)] text-xs font-semibold text-white transition-colors min-h-[38px] shrink-0"
            >
              Manage
            </button>
          </div>
          <div className="flex items-center gap-3 mt-5 overflow-x-auto pb-1">
            {accounts.slice(0, 5).map((acc) => {
              const platform = (acc.platform || 'web').toLowerCase();
              const ringClass =
                platform === 'instagram'
                  ? 'bg-gradient-to-tr from-[#FEDA75] via-[#D62976] to-[#4F5BD5]'
                  : platform === 'youtube'
                  ? 'bg-gradient-to-tr from-[#EF4444] to-[#B91C1C]'
                  : platform === 'tiktok'
                  ? 'bg-gradient-to-tr from-[#25F4EE] via-[#111318] to-[#FE2C55]'
                  : 'bg-gradient-to-tr from-[#60A5FA] to-[#3B82F6]';

              return (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => onNavigate('accounts', acc.id)}
                  className={`w-11 h-11 rounded-full p-[2.5px] ${ringClass} shrink-0 hover:scale-105 active:scale-95 transition-transform shadow-md`}
                  title={`${acc.display_name} (${acc.username})`}
                  aria-label={`${acc.display_name} (${acc.platform})`}
                >
                  <span className="w-full h-full rounded-full bg-[#0F1117] flex items-center justify-center text-white">
                    {platform === 'instagram' ? (
                      <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2">
                        <rect x="3" y="3" width="18" height="18" rx="5" />
                        <circle cx="12" cy="12" r="4" />
                        <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
                      </svg>
                    ) : platform === 'youtube' ? (
                      <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2">
                        <rect x="2.5" y="5" width="19" height="14" rx="4" />
                        <polygon points="10,9 16,12 10,15" fill="currentColor" stroke="none" />
                      </svg>
                    ) : (
                      <span className="text-xs font-semibold font-mono">0{acc.account_number}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-bold text-white">Task Overview</h2>
            <select
              value={range}
              onChange={(e) => onRangeChange(e.target.value)}
              aria-label="Task overview date range"
              className="bg-[#181B22] border border-white/12 rounded-full px-3.5 py-1.5 text-xs font-medium text-zinc-200 focus:outline-none min-h-[34px]"
            >
              <option value="today">Today</option>
              <option value="yesterday">Yesterday</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
            </select>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => onNavigate('tasks')}
              className="rounded-[22px] bg-gradient-to-b from-[#1E2028] to-[#111318] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] py-4 px-2.5 flex flex-col items-center text-center"
            >
              <div className="w-9 h-9 rounded-full bg-emerald-500/20 border border-emerald-400/25 flex items-center justify-center mb-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              </div>
              <p className="text-[11px] font-medium text-zinc-300">Completed</p>
              <p className="text-xl font-bold text-white tabular-nums mt-0.5">{totals.completedTasks}</p>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('tasks')}
              className="rounded-[22px] bg-gradient-to-b from-[#1E2028] to-[#111318] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] py-4 px-2.5 flex flex-col items-center text-center"
            >
              <div className="w-9 h-9 rounded-full bg-amber-500/20 border border-amber-400/25 flex items-center justify-center mb-2">
                <Clock className="w-4 h-4 text-amber-400" />
              </div>
              <p className="text-[11px] font-medium text-zinc-300">Pending</p>
              <p className="text-xl font-bold text-white tabular-nums mt-0.5">{totals.pendingTasks}</p>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('tasks')}
              className="rounded-[22px] bg-gradient-to-b from-[#1E2028] to-[#111318] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] py-4 px-2.5 flex flex-col items-center text-center"
            >
              <div className="w-9 h-9 rounded-full bg-rose-500/20 border border-rose-400/25 flex items-center justify-center mb-2">
                <MinusCircle className="w-4 h-4 text-rose-400" />
              </div>
              <p className="text-[11px] font-medium text-zinc-300">Rejected</p>
              <p className="text-xl font-bold text-white tabular-nums mt-0.5">{totals.rejectedTasks}</p>
            </button>
          </div>
        </div>

        <div className="space-y-3">
          <h2 className="text-base font-bold text-white">Quick Actions</h2>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => onNavigate('training')}
              className="rounded-[22px] bg-gradient-to-b from-[#1C1E25] to-[#101116] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] p-3.5 flex items-center gap-3 text-left min-h-[68px]"
            >
              <div className="w-10 h-10 rounded-full bg-[#24324F]/90 border border-[#60A5FA]/20 flex items-center justify-center shrink-0">
                <Sliders className="w-4 h-4 text-[#60A5FA]" />
              </div>
              <span className="text-[13px] font-semibold text-white leading-tight min-w-0">Training Center</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('permissions')}
              className="rounded-[22px] bg-gradient-to-b from-[#1C1E25] to-[#101116] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] p-3.5 flex items-center gap-3 text-left min-h-[68px]"
            >
              <div className="w-10 h-10 rounded-full bg-[#24324F]/90 border border-[#60A5FA]/20 flex items-center justify-center shrink-0">
                <Shield className="w-4 h-4 text-[#60A5FA]" />
              </div>
              <span className="text-[13px] font-semibold text-white leading-tight min-w-0">Permission Center</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('tasks')}
              className="rounded-[22px] bg-gradient-to-b from-[#1C1E25] to-[#101116] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] p-3.5 flex items-center gap-3 text-left min-h-[68px]"
            >
              <div className="w-10 h-10 rounded-full bg-[#24324F]/90 border border-[#60A5FA]/20 flex items-center justify-center shrink-0">
                <ListTodo className="w-4 h-4 text-[#60A5FA]" />
              </div>
              <span className="text-[13px] font-semibold text-white leading-tight min-w-0">Task Center</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('accounts')}
              className="rounded-[22px] bg-gradient-to-b from-[#1C1E25] to-[#101116] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] p-3.5 flex items-center gap-3 text-left min-h-[68px]"
            >
              <div className="w-10 h-10 rounded-full bg-[#24324F]/90 border border-[#60A5FA]/20 flex items-center justify-center shrink-0">
                <Users className="w-4 h-4 text-[#60A5FA]" />
              </div>
              <span className="text-[13px] font-semibold text-white leading-tight min-w-0">Account Manager</span>
            </button>
          </div>
        </div>
      </div>

      {/* DESKTOP LAYOUT (Matches Reference Image 2) */}
      <div className="hidden lg:block space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-[#111215] tracking-tight">Dashboard</h1>
            <p className="text-sm text-zinc-500">Your AI Automation Hub · Live database metrics</p>
          </div>

          <div className="flex items-center gap-2">
            {range === 'custom' && (
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="h-9 px-2.5 rounded-xl border border-zinc-200 bg-white text-xs text-zinc-800"
                />
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="h-9 px-2.5 rounded-xl border border-zinc-200 bg-white text-xs text-zinc-800"
                />
                <button
                  type="button"
                  onClick={() => onRangeChange('custom', customFrom, customTo)}
                  className="h-9 px-3 rounded-xl bg-[#111215] text-white text-xs font-semibold"
                >
                  Apply
                </button>
              </div>
            )}
            <select
              value={range}
              onChange={(e) => onRangeChange(e.target.value)}
              className="h-10 px-4 rounded-xl bg-white border border-zinc-200 text-xs font-semibold text-[#111215] focus:outline-none hover:border-zinc-300"
            >
              <option value="today">Today</option>
              <option value="yesterday">Yesterday</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
              <option value="custom">Custom Date Range</option>
            </select>
          </div>
        </div>

        {/* Top 4 Primary KPI Cards + Secondary Strip */}
        <div className="grid grid-cols-4 gap-4">
          <button
            type="button"
            onClick={() => onNavigate('accounts')}
            className="text-left rounded-2xl bg-white border border-zinc-200/80 p-5 hover:border-zinc-300 transition-colors"
          >
            <div className="w-9 h-9 rounded-full bg-[#111215] text-white flex items-center justify-center mb-4">
              <Layers className="w-4 h-4" />
            </div>
            <p className="text-3xl font-bold text-[#111215] tabular-nums">{totals.totalAccounts}</p>
            <p className="text-xs text-zinc-500 mt-1">
              Accounts · {totals.activeAccounts} active
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('tasks')}
            className="text-left rounded-2xl bg-white border border-zinc-200/80 p-5 hover:border-zinc-300 transition-colors"
          >
            <div className="w-9 h-9 rounded-full bg-[#111215] text-white flex items-center justify-center mb-4">
              <CheckCircle2 className="w-4 h-4" />
            </div>
            <p className="text-3xl font-bold text-[#111215] tabular-nums">{totals.completedTasks}</p>
            <p className="text-xs text-zinc-500 mt-1">
              Tasks Completed · {totals.totalTasks} total
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('tasks')}
            className="text-left rounded-2xl bg-white border border-zinc-200/80 p-5 hover:border-zinc-300 transition-colors"
          >
            <div className="w-9 h-9 rounded-full bg-[#111215] text-white flex items-center justify-center mb-4">
              <MinusCircle className="w-4 h-4" />
            </div>
            <p className="text-3xl font-bold text-[#111215] tabular-nums">{totals.rejectedTasks}</p>
            <p className="text-xs text-zinc-500 mt-1">
              Rejected · {totals.failedTasks} failed
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('tasks')}
            className="text-left rounded-2xl bg-white border border-zinc-200/80 p-5 hover:border-zinc-300 transition-colors"
          >
            <div className="w-9 h-9 rounded-full bg-[#111215] text-white flex items-center justify-center mb-4">
              <Clock className="w-4 h-4" />
            </div>
            <p className="text-3xl font-bold text-[#111215] tabular-nums">{totals.pendingTasks}</p>
            <p className="text-xs text-zinc-500 mt-1">
              Pending · {totals.awaitingApproval} awaiting approval
            </p>
          </button>
        </div>

        {/* Performance Overview + Account Status */}
        <div className="grid grid-cols-12 gap-5">
          <div className="col-span-7 rounded-2xl bg-white border border-zinc-200/80 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-[#111215]">Performance Overview</h2>
              <div className="flex items-center gap-4 text-xs text-zinc-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#111215]" />
                  Completed
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-zinc-400" />
                  Rejected
                </span>
              </div>
            </div>
            <PerformanceLineChart timeline={data?.timeline || []} />
          </div>

          <div className="col-span-5 rounded-2xl bg-white border border-zinc-200/80 p-6 flex flex-col">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-[#111215]">Account Status</h2>
              <button
                type="button"
                onClick={() => onNavigate('accounts')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-zinc-600 hover:text-[#111215]"
              >
                <span>View All</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-4 flex-1">
              {accounts.slice(0, 5).map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => onNavigate('accounts', acc.id)}
                  className="w-full flex items-center gap-3 text-left group"
                >
                  <div className="w-8 h-8 rounded-full bg-[#111215] text-white flex items-center justify-center text-[11px] font-mono shrink-0">
                    0{acc.account_number}
                  </div>
                  <div className="min-w-0 w-28 shrink-0">
                    <p className="text-xs font-semibold text-[#111215] truncate group-hover:underline">
                      {acc.display_name}
                    </p>
                    <p className="text-[11px] text-zinc-500 truncate">{acc.username}</p>
                  </div>
                  <div className="flex-1 h-2 rounded-full bg-zinc-100 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#111215] transition-all duration-300"
                      style={{ width: `${acc.stats.completion_rate}%` }}
                    />
                  </div>
                  <span className="text-xs font-semibold text-[#111215] tabular-nums w-9 text-right">
                    {acc.stats.completion_rate}%
                  </span>
                </button>
              ))}
              {accounts.length === 0 && (
                <div className="text-xs text-zinc-500 py-8 text-center">
                  No accounts connected yet. Add an account in Account Center.
                </div>
              )}
            </div>

            {totals.failedTasks > 0 && (
              <div className="mt-4 pt-3 border-t border-zinc-100 flex items-center justify-between text-xs text-zinc-600">
                <span className="inline-flex items-center gap-1.5">
                  <AlertOctagon className="w-3.5 h-3.5 text-red-600" />
                  {totals.failedTasks} task failure(s) recorded
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate('tasks')}
                  className="font-semibold text-[#111215] hover:underline"
                >
                  Inspect
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
