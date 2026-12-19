import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Coins,
  Cpu,
  Edit3,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  AiKeyPoolResponse,
  AiKeyProvider,
  AiKeyRecord,
} from '../../packages/shared-types/index.ts';

interface ProviderPreset {
  provider: AiKeyProvider;
  label: string;
  defaultModel: string;
  models: string[];
  baseUrl: string | null;
  defaultFreeTier: boolean;
  defaultInputPricePer1m: number;
  defaultOutputPricePer1m: number;
  notes: string;
}

const FALLBACK_PROVIDERS: ProviderPreset[] = [
  {
    provider: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini-3.5-flash-lite',
    models: ['gemini-3.5-flash-lite', 'gemini-helium', 'gemini-4-hydrogen'],
    baseUrl: null,
    defaultFreeTier: true,
    defaultInputPricePer1m: 0.1,
    defaultOutputPricePer1m: 0.4,
    notes: 'Fastest responses with gemini-3.5-flash-lite (minimal thinking).',
  },
  {
    provider: 'groq',
    label: 'Groq (Ultra-Fast)',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'gemma2-9b-it'],
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    defaultFreeTier: true,
    defaultInputPricePer1m: 0.05,
    defaultOutputPricePer1m: 0.08,
    notes: 'Sub-second speeds with generous free tier.',
  },
  {
    provider: 'openrouter',
    label: 'OpenRouter',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    models: ['meta-llama/llama-3.3-70b-instruct:free', 'google/gemini-2.5-flash-lite:free', 'openai/gpt-4o-mini'],
    baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    defaultFreeTier: true,
    defaultInputPricePer1m: 0,
    defaultOutputPricePer1m: 0,
    notes: 'One key for 100+ free & paid AI models.',
  },
  {
    provider: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1-nano'],
    baseUrl: 'https://api.openai.com/v1/chat/completions',
    defaultFreeTier: false,
    defaultInputPricePer1m: 0.15,
    defaultOutputPricePer1m: 0.6,
    notes: 'Pay-as-you-go token billing.',
  },
  {
    provider: 'deepseek',
    label: 'DeepSeek',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    baseUrl: 'https://api.deepseek.com/chat/completions',
    defaultFreeTier: false,
    defaultInputPricePer1m: 0.27,
    defaultOutputPricePer1m: 1.1,
    notes: 'Low-cost OpenAI-compatible API.',
  },
  {
    provider: 'mistral',
    label: 'Mistral AI',
    defaultModel: 'mistral-small-latest',
    models: ['mistral-small-latest', 'open-mistral-nemo'],
    baseUrl: 'https://api.mistral.ai/v1/chat/completions',
    defaultFreeTier: true,
    defaultInputPricePer1m: 0.1,
    defaultOutputPricePer1m: 0.3,
    notes: 'Fast API with free experiment tier.',
  },
  {
    provider: 'anthropic',
    label: 'Anthropic Claude',
    defaultModel: 'claude-3-5-haiku-latest',
    models: ['claude-3-5-haiku-latest', 'claude-3-7-sonnet-latest'],
    baseUrl: 'https://api.anthropic.com/v1/messages',
    defaultFreeTier: false,
    defaultInputPricePer1m: 0.8,
    defaultOutputPricePer1m: 4.0,
    notes: 'Claude API with exact token usage tracking.',
  },
  {
    provider: 'custom',
    label: 'Custom OpenAI-Compatible',
    defaultModel: 'default',
    models: ['default'],
    baseUrl: '',
    defaultFreeTier: true,
    defaultInputPricePer1m: 0,
    defaultOutputPricePer1m: 0,
    notes: 'Any HTTPS OpenAI-compatible endpoint.',
  },
];

const STATUS_STYLE: Record<string, string> = {
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cooldown: 'bg-amber-50 text-amber-700 border-amber-200',
  exhausted: 'bg-rose-50 text-rose-700 border-rose-200',
  error: 'bg-red-50 text-red-700 border-red-200',
  disabled: 'bg-zinc-100 text-zinc-600 border-zinc-200',
};

function formatCompactNum(num: number): string {
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

const SwitchToggle: React.FC<{
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  label: string;
  showText?: boolean;
  activeColor?: string;
}> = ({ checked, onChange, disabled, label, showText = false, activeColor = 'bg-emerald-600' }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={onChange}
    className="inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111215]/30 rounded-full"
  >
    <span
      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
        checked ? activeColor : 'bg-zinc-300'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-[18px]' : 'translate-x-0.5'
        }`}
      />
    </span>
    {showText && (
      <span className={`text-[10px] font-bold uppercase ${checked ? 'text-emerald-700' : 'text-zinc-500'}`}>
        {checked ? 'ON' : 'OFF'}
      </span>
    )}
  </button>
);

export const AiKeysPoolView: React.FC = () => {
  const [data, setData] = useState<AiKeyPoolResponse | null>(null);
  const [providers, setProviders] = useState<ProviderPreset[]>(FALLBACK_PROVIDERS);
  const [loading, setLoading] = useState(true);
  const [currencyView, setCurrencyView] = useState<'BOTH' | 'USD' | 'BDT'>('BOTH');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters & pagination (smooth for 500-2000+ keys)
  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Settings controls
  const [rateDraft, setRateDraft] = useState('120');
  const [testingFailover, setTestingFailover] = useState(false);
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Add / Edit single key modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingKey, setEditingKey] = useState<AiKeyRecord | null>(null);
  const [formLabel, setFormLabel] = useState('');
  const [formProvider, setFormProvider] = useState<AiKeyProvider>('gemini');
  const [formModel, setFormModel] = useState('gemini-3.5-flash-lite');
  const [formBaseUrl, setFormBaseUrl] = useState('');
  const [formApiKey, setFormApiKey] = useState('');
  const [formFreeTier, setFormFreeTier] = useState(true);
  const [formCreditLimitUsd, setFormCreditLimitUsd] = useState('0');
  const [formCreditLimitTokens, setFormCreditLimitTokens] = useState('0');
  const [formInPrice, setFormInPrice] = useState('0');
  const [formOutPrice, setFormOutPrice] = useState('0');
  const [formPriority, setFormPriority] = useState('10');

  // Bulk import modal
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkProvider, setBulkProvider] = useState<AiKeyProvider>('gemini');
  const [bulkModel, setBulkModel] = useState('gemini-3.5-flash-lite');
  const [bulkBaseUrl, setBulkBaseUrl] = useState('');
  const [bulkPrefix, setBulkPrefix] = useState('Gemini Key');
  const [bulkFreeTier, setBulkFreeTier] = useState(true);
  const [bulkCreditLimitUsd, setBulkCreditLimitUsd] = useState('0');
  const [bulkCreditLimitTokens, setBulkCreditLimitTokens] = useState('0');
  const [bulkInPrice, setBulkInPrice] = useState('0');
  const [bulkOutPrice, setBulkOutPrice] = useState('0');
  const [bulkStartPriority, setBulkStartPriority] = useState('1');

  const rate = data?.summary.usd_to_bdt_rate || 120;

  const formatMoney = useCallback(
    (usd: number, isFree?: boolean) => {
      if (isFree && usd === 0) return 'FREE (৳0 / $0)';
      const bdt = usd * rate;
      const usdStr = usd === 0 ? '$0' : usd < 0.01 ? `$${usd.toFixed(5)}` : `$${usd.toFixed(3)}`;
      const bdtStr = bdt === 0 ? '৳0' : bdt < 1 ? `৳${bdt.toFixed(3)}` : `৳${bdt.toFixed(2)}`;
      if (currencyView === 'USD') return usdStr;
      if (currencyView === 'BDT') return bdtStr;
      return `${usdStr} · ${bdtStr}`;
    },
    [currencyView, rate]
  );

  const loadPool = useCallback(async () => {
    try {
      setLoading(true);
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (search.trim()) qs.set('search', search.trim());
      if (providerFilter !== 'all') qs.set('provider', providerFilter);
      if (statusFilter !== 'all') qs.set('status', statusFilter);

      const res = await apiRequest<AiKeyPoolResponse>(`/api/ai-keys?${qs.toString()}`);
      setData(res);
      setRateDraft(String(res.summary.usd_to_bdt_rate || 120));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load AI key pool');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, search, providerFilter, statusFilter]);

  useEffect(() => {
    loadPool();
  }, [loadPool]);

  useEffect(() => {
    apiRequest<{ providers: ProviderPreset[] }>('/api/ai-keys/providers')
      .then((res) => {
        if (res.providers?.length) setProviders(res.providers);
      })
      .catch(() => {
        // Fallback preset list already populated
      });
  }, []);

  const parsedBulkLines = useMemo(() => {
    return bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#')).length;
  }, [bulkText]);

  const openAddModal = () => {
    setEditingKey(null);
    const preset = providers.find((p) => p.provider === 'gemini') || FALLBACK_PROVIDERS[0];
    setFormLabel(`Gemini Key #${String((data?.summary.total_keys || 0) + 1).padStart(3, '0')}`);
    setFormProvider('gemini');
    setFormModel(preset.defaultModel);
    setFormBaseUrl('');
    setFormApiKey('');
    setFormFreeTier(preset.defaultFreeTier);
    setFormCreditLimitUsd('0');
    setFormCreditLimitTokens('0');
    setFormInPrice(String(preset.defaultFreeTier ? 0 : preset.defaultInputPricePer1m));
    setFormOutPrice(String(preset.defaultFreeTier ? 0 : preset.defaultOutputPricePer1m));
    setFormPriority(String((data?.summary.total_keys || 0) + 1));
    setShowAddModal(true);
  };

  const openEditModal = (k: AiKeyRecord) => {
    setEditingKey(k);
    setFormLabel(k.label);
    setFormProvider(k.provider);
    setFormModel(k.model);
    setFormBaseUrl(k.base_url || '');
    setFormApiKey('');
    setFormFreeTier(k.is_free_tier);
    setFormCreditLimitUsd(String(k.credit_limit_usd));
    setFormCreditLimitTokens(String(k.credit_limit_tokens));
    setFormInPrice(String(k.input_price_per_1m));
    setFormOutPrice(String(k.output_price_per_1m));
    setFormPriority(String(k.priority));
    setShowAddModal(true);
  };

  const handleProviderSelectInForm = (nextProv: AiKeyProvider) => {
    setFormProvider(nextProv);
    const preset = providers.find((p) => p.provider === nextProv);
    if (preset) {
      setFormModel(preset.defaultModel);
      setFormBaseUrl(nextProv === 'custom' ? '' : preset.baseUrl || '');
      if (!editingKey) {
        setFormFreeTier(preset.defaultFreeTier);
        setFormInPrice(String(preset.defaultFreeTier ? 0 : preset.defaultInputPricePer1m));
        setFormOutPrice(String(preset.defaultFreeTier ? 0 : preset.defaultOutputPricePer1m));
      }
    }
  };

  const handleProviderSelectInBulk = (nextProv: AiKeyProvider) => {
    setBulkProvider(nextProv);
    const preset = providers.find((p) => p.provider === nextProv);
    if (preset) {
      setBulkModel(preset.defaultModel);
      setBulkBaseUrl(nextProv === 'custom' ? '' : preset.baseUrl || '');
      setBulkPrefix(`${preset.label.split(' ')[0]} Key`);
      setBulkFreeTier(preset.defaultFreeTier);
      setBulkInPrice(String(preset.defaultFreeTier ? 0 : preset.defaultInputPricePer1m));
      setBulkOutPrice(String(preset.defaultFreeTier ? 0 : preset.defaultOutputPricePer1m));
    }
  };

  const handleSaveSingleKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = {
        label: formLabel.trim(),
        provider: formProvider,
        model: formModel.trim(),
        base_url: formBaseUrl.trim() || null,
        is_free_tier: formFreeTier,
        credit_limit_usd: Number(formCreditLimitUsd) || 0,
        credit_limit_tokens: Number(formCreditLimitTokens) || 0,
        input_price_per_1m: formFreeTier ? 0 : Number(formInPrice) || 0,
        output_price_per_1m: formFreeTier ? 0 : Number(formOutPrice) || 0,
        priority: Math.max(1, Math.floor(Number(formPriority) || 10)),
      };
      if (formApiKey.trim()) {
        payload.api_key = formApiKey.trim();
      }
      if (editingKey) {
        await apiRequest(`/api/ai-keys/${editingKey.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setNotice(`Updated "${formLabel.trim()}".`);
      } else {
        await apiRequest('/api/ai-keys', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice(`Added "${formLabel.trim()}" (encrypted & ready for auto-failover).`);
      }
      setShowAddModal(false);
      await loadPool();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save API key');
    } finally {
      setBusyAction(false);
    }
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bulkText.trim()) return;
    setBusyAction(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ imported: number; skipped: number }>('/api/ai-keys/bulk', {
        method: 'POST',
        body: JSON.stringify({
          raw_text: bulkText,
          default_provider: bulkProvider,
          default_model: bulkModel.trim(),
          default_base_url: bulkBaseUrl.trim() || null,
          default_is_free_tier: bulkFreeTier,
          default_credit_limit_usd: Number(bulkCreditLimitUsd) || 0,
          default_credit_limit_tokens: Number(bulkCreditLimitTokens) || 0,
          default_input_price_per_1m: bulkFreeTier ? 0 : Number(bulkInPrice) || 0,
          default_output_price_per_1m: bulkFreeTier ? 0 : Number(bulkOutPrice) || 0,
          start_priority: Math.max(1, Math.floor(Number(bulkStartPriority) || 1)),
          label_prefix: bulkPrefix.trim() || 'Key',
        }),
      });
      setBulkText('');
      setShowBulkModal(false);
      setPage(1);
      await loadPool();
      setNotice(`Imported ${res.imported} API key(s) cleanly (skipped ${res.skipped}). All keys encrypted at rest.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk import failed');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePoolSetting = async (patch: Record<string, unknown>, msg: string) => {
    setErrorMsg(null);
    try {
      await apiRequest('/api/ai-keys/pool-settings', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      await loadPool();
      setNotice(msg);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update setting');
    }
  };

  const handleTestFailover = async () => {
    setTestingFailover(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/ai-keys/test-failover', {
        method: 'POST',
      });
      if (res.ok) setNotice(res.message);
      else setErrorMsg(res.message);
      await loadPool();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failover test failed');
    } finally {
      setTestingFailover(false);
    }
  };

  const handleTestKey = async (k: AiKeyRecord) => {
    setTestingKeyId(k.id);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(`/api/ai-keys/${k.id}/test`, {
        method: 'POST',
      });
      if (res.ok) setNotice(`${k.label}: ${res.message}`);
      else setErrorMsg(`${k.label}: ${res.message}`);
      await loadPool();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Key test failed');
    } finally {
      setTestingKeyId(null);
    }
  };

  const handleResetKey = async (k: AiKeyRecord, resetUsage = false) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/api/ai-keys/${k.id}/reset`, {
        method: 'POST',
        body: JSON.stringify({ resetUsage }),
      });
      await loadPool();
      setNotice(resetUsage ? `Reset status & usage counters for ${k.label}.` : `Reactivated ${k.label}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not reset key');
    }
  };

  const handleToggleKey = async (k: AiKeyRecord) => {
    try {
      await apiRequest(`/api/ai-keys/${k.id}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled: !k.enabled }),
      });
      await loadPool();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not toggle key');
    }
  };

  const handleDeleteKey = async (k: AiKeyRecord) => {
    try {
      await apiRequest(`/api/ai-keys/${k.id}`, { method: 'DELETE' });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(k.id);
        return next;
      });
      await loadPool();
      setNotice(`Removed ${k.label}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete key');
    }
  };

  const handleBulkAction = async (
    action:
      | 'reset_exhausted'
      | 'reset_all_status'
      | 'enable_all'
      | 'disable_all'
      | 'enable_provider'
      | 'disable_provider'
      | 'delete_ids',
    provider?: string
  ) => {
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const payload: Record<string, unknown> = { action };
      if (action === 'delete_ids') {
        payload.ids = Array.from(selectedIds);
      }
      if (provider) {
        payload.provider = provider;
      }
      const res = await apiRequest<{ affected: number }>('/api/ai-keys/bulk-action', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (action === 'delete_ids') setSelectedIds(new Set());
      await loadPool();
      const label =
        action === 'enable_provider'
          ? `Turned ON ${res.affected} ${provider?.toUpperCase()} key(s).`
          : action === 'disable_provider'
            ? `Turned OFF ${res.affected} ${provider?.toUpperCase()} key(s).`
            : `Bulk action completed on ${res.affected} key(s).`;
      setNotice(label);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk action failed');
    } finally {
      setBusyAction(false);
    }
  };

  const summary = data?.summary;
  const allVisibleSelected =
    (data?.keys?.length || 0) > 0 && data!.keys.every((k) => selectedIds.has(k.id));

  const toggleSelectAllVisible = () => {
    if (!data?.keys) return;
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(data.keys.map((k) => k.id)));
    }
  };

  const activePreset = providers.find((p) => p.provider === formProvider);
  const activeBulkPreset = providers.find((p) => p.provider === bulkProvider);

  return (
    <div className="space-y-5 min-w-0">
      {/* Obsidian Top Header */}
      <div className="rounded-2xl bg-[#121317] text-white px-4 py-4 sm:px-5 border border-white/10 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-white/10 flex items-center justify-center shrink-0">
            <Layers className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-semibold">AI API Keys &amp; Credit Pool</h1>
            <p className="text-xs text-zinc-400">
              Add 430, 500, or unlimited custom AI API keys · Live token, USD/BDT &amp; FREE credit monitor · Instant automatic failover
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex rounded-xl bg-white/10 p-0.5 text-[11px] font-semibold">
            {(['BOTH', 'USD', 'BDT'] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCurrencyView(c)}
                className={`px-2.5 py-1.5 rounded-lg transition-colors ${
                  currencyView === c ? 'bg-white text-black' : 'text-zinc-300 hover:text-white'
                }`}
              >
                {c === 'BOTH' ? '$ / ৳' : c === 'USD' ? 'USD ($)' : 'BDT (৳)'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleTestFailover}
            disabled={testingFailover}
            className="h-9 px-3.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Zap className={`w-3.5 h-3.5 ${testingFailover ? 'animate-pulse' : ''}`} />
            <span>{testingFailover ? 'Testing...' : 'Test Speed & Failover'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowBulkModal(true)}
            className="h-9 px-3.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Bulk Import (500+)</span>
          </button>

          <button
            type="button"
            onClick={openAddModal}
            className="h-9 px-4 rounded-xl bg-white text-black hover:bg-zinc-200 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add API Key</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs text-emerald-800 flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-2 min-w-0 break-words">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-700 font-semibold shrink-0">
            Close
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-800 flex items-center justify-between gap-3">
          <span className="min-w-0 break-words">{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="text-red-700 font-semibold shrink-0">
            Close
          </button>
        </div>
      )}

      {/* Top Credit / Cost / Token / Pool KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-2xl bg-white text-[#111215] border border-zinc-200 p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>Credits Remaining</span>
            <Coins className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-xl font-bold font-mono tabular-nums">
            {summary
              ? summary.total_credit_limit_usd > 0
                ? formatMoney(summary.total_credit_remaining_usd, false)
                : summary.free_keys > 0
                  ? 'FREE / Unlimited'
                  : '$0 · ৳0'
              : '—'}
          </p>
          <p className="text-[11px] text-zinc-500 tabular-nums">
            {summary
              ? `Total Cap: ${summary.total_credit_limit_usd > 0 ? formatMoney(summary.total_credit_limit_usd, false) : 'Uncapped'} · ${summary.free_keys} Free key(s)`
              : 'Loading...'}
          </p>
        </div>

        <div className="rounded-2xl bg-white text-[#111215] border border-zinc-200 p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>Credits Spent (Cost)</span>
            <Activity className="w-4 h-4 text-zinc-700" />
          </div>
          <p className="text-xl font-bold font-mono tabular-nums">
            {summary ? formatMoney(summary.total_credit_used_usd, summary.total_credit_used_usd === 0) : '—'}
          </p>
          <p className="text-[11px] text-zinc-500 tabular-nums">
            {summary
              ? `${summary.total_requests} requests (${summary.total_failed_requests} failed/rotated)`
              : 'Loading...'}
          </p>
        </div>

        <div className="rounded-2xl bg-white text-[#111215] border border-zinc-200 p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>Total Tokens Used</span>
            <Cpu className="w-4 h-4 text-zinc-700" />
          </div>
          <p className="text-xl font-bold font-mono tabular-nums">
            {summary ? formatCompactNum(summary.total_tokens_used) : '—'}
          </p>
          <p className="text-[11px] text-zinc-500 font-mono tabular-nums">
            {summary
              ? `In: ${formatCompactNum(summary.total_tokens_input)} · Out: ${formatCompactNum(summary.total_tokens_output)}`
              : 'Loading...'}
          </p>
        </div>

        <div className="rounded-2xl bg-white text-[#111215] border border-zinc-200 p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>Key Pool &amp; Speed</span>
            <Zap className="w-4 h-4 text-amber-500" />
          </div>
          <p className="text-xl font-bold font-mono tabular-nums">
            {summary ? `${summary.active_keys} / ${summary.total_keys} Active` : '—'}
          </p>
          <p className="text-[11px] text-zinc-500 font-mono tabular-nums">
            {summary
              ? `CD: ${summary.cooldown_keys} · Exh: ${summary.exhausted_keys} · Err: ${summary.error_keys} · ${
                  summary.avg_latency_ms > 0 ? `${summary.avg_latency_ms}ms avg` : 'Fast ready'
                }`
              : 'Loading...'}
          </p>
        </div>
      </div>

      {/* Fast Response & Auto-Failover Controls + Built-in Server Gemini Key Switch */}
      {summary && (
        <div className="space-y-3">
          {/* Built-in Pre-Configured Server GEMINI_API_KEY Master Switch */}
          <div
            className={`rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs transition-colors ${
              summary.server_env_key_enabled && summary.server_env_key_configured
                ? 'bg-emerald-50/70 border-emerald-200 text-[#111215]'
                : 'bg-white border-zinc-200 text-[#111215]'
            }`}
          >
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  summary.server_env_key_enabled && summary.server_env_key_configured
                    ? 'bg-emerald-600 text-white'
                    : 'bg-zinc-100 text-zinc-500'
                }`}
              >
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-sm">Built-in Server Gemini API Key</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                      !summary.server_env_key_configured
                        ? 'bg-zinc-100 text-zinc-500 border-zinc-200'
                        : summary.server_env_key_enabled
                          ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                    }`}
                  >
                    {!summary.server_env_key_configured
                      ? 'Not Set in Env'
                      : summary.server_env_key_enabled
                        ? 'ON · Fallback Ready'
                        : 'OFF · Disabled'}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-600">
                  {summary.server_env_key_enabled
                    ? 'Pre-configured GEMINI_API_KEY secret is enabled and will be used as automatic backup when custom keys are empty or limited.'
                    : 'Pre-configured GEMINI_API_KEY is completely OFF and will NEVER be called. Only your enabled custom keys below will run.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="text-[11px] font-semibold text-zinc-600">
                {summary.server_env_key_enabled ? 'Turn OFF' : 'Turn ON'}
              </span>
              <SwitchToggle
                checked={summary.server_env_key_enabled}
                label="Toggle built-in server Gemini API key"
                showText
                onChange={() =>
                  handlePoolSetting(
                    { server_env_key_enabled: !summary.server_env_key_enabled },
                    !summary.server_env_key_enabled
                      ? 'Built-in Server GEMINI_API_KEY turned ON.'
                      : 'Built-in Server GEMINI_API_KEY turned OFF — it will not be called.'
                  )
                }
              />
            </div>
          </div>

          <div className="rounded-2xl bg-white text-[#111215] border border-zinc-200 p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 text-xs">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-2 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={summary.fast_mode}
                    onChange={(e) =>
                      handlePoolSetting(
                        { fast_mode: e.target.checked },
                        e.target.checked
                          ? 'Universal Fast Mode ON: Keep-alive, 6.5s failover, speed-sorted keys, throughput routing & fast models active for ALL providers.'
                          : 'Fast Mode OFF: Standard depth & timeout enabled.'
                      )
                    }
                    className="w-4 h-4 accent-[#111215]"
                  />
                  <span className="inline-flex items-center gap-1">
                    <Zap className="w-3.5 h-3.5 text-amber-500" />
                    Universal Fast Mode (All AI Tools)
                  </span>
                </label>

                <label className="inline-flex items-center gap-2 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={summary.auto_failover}
                    onChange={(e) =>
                      handlePoolSetting(
                        { auto_failover: e.target.checked },
                        e.target.checked
                          ? 'Auto-Failover ON: Switches to next fastest healthy key automatically on limit/error.'
                          : 'Auto-Failover OFF: Uses only top-priority key.'
                      )
                    }
                    className="w-4 h-4 accent-[#111215]"
                  />
                  <span>Auto-Failover Rotation</span>
                </label>

                <div className="inline-flex items-center gap-2">
                  <span className="text-zinc-500 font-medium">Default Gemini:</span>
                  <select
                    value={summary.default_model}
                    onChange={(e) =>
                      handlePoolSetting(
                        { model: e.target.value },
                        `Default Gemini model set to ${e.target.value}.`
                      )
                    }
                    className="h-8 px-2.5 rounded-lg border border-zinc-200 bg-zinc-50 font-semibold"
                  >
                    <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash-Lite (Fastest)</option>
                    <option value="gemini-helium">Gemini Helium (Fast Flash)</option>
                    <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (Deeper)</option>
                  </select>
                </div>
              </div>
              <p className="text-[11px] text-zinc-500">
                Optimizes Gemini, OpenAI/ChatGPT, Groq, OpenRouter, DeepSeek, Mistral, Claude &amp; Custom endpoints with keep-alive, 6.5s timeout failover, throughput routing &amp; fastest-key-first selection.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <span className="text-zinc-500">1 USD =</span>
              <input
                type="number"
                min={1}
                max={10000}
                step="0.5"
                value={rateDraft}
                onChange={(e) => setRateDraft(e.target.value)}
                className="w-20 h-8 px-2 rounded-lg border border-zinc-200 bg-zinc-50 font-mono text-right"
              />
              <span className="text-zinc-500">BDT (৳)</span>
              <button
                type="button"
                onClick={() => {
                  const n = Number(rateDraft);
                  if (Number.isFinite(n) && n >= 1) {
                    handlePoolSetting({ usd_to_bdt_rate: n }, `Exchange rate updated to ৳${n} per $1.`);
                  }
                }}
                className="h-8 px-3 rounded-lg bg-[#111215] text-white font-semibold hover:bg-zinc-800"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Per-Tool / Provider Credit Breakdown with Group ON/OFF Switches */}
      {data && data.providerBreakdown.length > 0 && (
        <div className="space-y-2.5">
          <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-500 lg:text-zinc-600 px-1">
            Tool / Provider Credit Breakdown &amp; Group Switches
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {data.providerBreakdown.map((p) => {
              const preset = providers.find((x) => x.provider === p.provider);
              const pctUsed =
                p.credit_limit_usd > 0
                  ? Math.min(100, Math.round((p.credit_used_usd / p.credit_limit_usd) * 100))
                  : 0;
              const groupEnabled = p.disabled_keys < p.total_keys;
              return (
                <div
                  key={p.provider}
                  className={`rounded-2xl border p-4 space-y-2.5 text-xs transition-colors ${
                    groupEnabled
                      ? 'bg-white text-[#111215] border-zinc-200'
                      : 'bg-zinc-50 text-zinc-500 border-zinc-200/80'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-bold truncate block">{preset?.label || p.provider.toUpperCase()}</span>
                      <span className="font-mono text-[10px] text-zinc-500">
                        {p.active_keys}/{p.total_keys} active
                      </span>
                    </div>
                    <SwitchToggle
                      checked={groupEnabled}
                      disabled={busyAction}
                      label={`Toggle all ${p.provider} keys`}
                      showText
                      onChange={() =>
                        handleBulkAction(groupEnabled ? 'disable_provider' : 'enable_provider', p.provider)
                      }
                    />
                  </div>

                  <div className="space-y-1 font-mono text-[11px]">
                    <div className="flex justify-between">
                      <span className="text-zinc-500">Spent:</span>
                      <span className="font-semibold">
                        {p.credit_used_usd === 0 ? 'FREE ($0 / ৳0)' : formatMoney(p.credit_used_usd, false)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-500">Remaining:</span>
                      <span className="font-semibold text-emerald-700">
                        {p.credit_limit_usd > 0
                          ? formatMoney(p.credit_remaining_usd, false)
                          : p.has_unlimited_free
                            ? 'FREE · Unlimited'
                            : 'Uncapped'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-500">Tokens:</span>
                      <span>{formatCompactNum(p.tokens_total_used)} ({p.requests_total} req)</span>
                    </div>
                  </div>

                  {p.credit_limit_usd > 0 && (
                    <div className="h-1.5 rounded-full bg-zinc-100 overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          pctUsed >= 90 ? 'bg-rose-500' : pctUsed >= 70 ? 'bg-amber-500' : 'bg-emerald-500'
                        }`}
                        style={{ width: `${pctUsed}%` }}
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5 text-[10px] font-semibold">
                    {p.free_keys > 0 && (
                      <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                        {p.free_keys} FREE
                      </span>
                    )}
                    {p.paid_keys > 0 && (
                      <span className="px-2 py-0.5 rounded bg-zinc-100 text-zinc-700 border border-zinc-200">
                        {p.paid_keys} Paid
                      </span>
                    )}
                    {p.disabled_keys > 0 && (
                      <span className="px-2 py-0.5 rounded bg-zinc-200 text-zinc-700 border border-zinc-300">
                        {p.disabled_keys} OFF
                      </span>
                    )}
                    {p.exhausted_keys > 0 && (
                      <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                        {p.exhausted_keys} Exhausted
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Search, Filter, Bulk Controls & Scalable Key Table */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 overflow-hidden">
        <div className="p-4 border-b border-zinc-100 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
            <div className="relative flex-1 min-w-[180px] max-w-xs">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search label, masked key, model..."
                className="w-full h-9 pl-8 pr-3 rounded-xl border border-zinc-200 bg-zinc-50 text-xs"
              />
            </div>

            <select
              value={providerFilter}
              onChange={(e) => {
                setProviderFilter(e.target.value);
                setPage(1);
              }}
              className="h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 text-xs font-medium"
            >
              <option value="all">All Providers</option>
              {providers.map((p) => (
                <option key={p.provider} value={p.provider}>
                  {p.label}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 text-xs font-medium"
            >
              <option value="all">All Status</option>
              <option value="active">Active</option>
              <option value="cooldown">Cooldown (429)</option>
              <option value="exhausted">Exhausted</option>
              <option value="error">Error</option>
              <option value="disabled">Disabled</option>
              <option value="free">Free Tier Only</option>
              <option value="paid">Paid Tier Only</option>
            </select>

            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="h-9 px-2.5 rounded-xl border border-zinc-200 bg-zinc-50 text-xs font-mono"
            >
              <option value={25}>25 / page</option>
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => handleBulkAction('reset_exhausted')}
              disabled={busyAction}
              className="h-8 px-3 rounded-lg border border-zinc-200 hover:bg-zinc-50 font-semibold inline-flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" />
              Reset Limits
            </button>
            <button
              type="button"
              onClick={() => handleBulkAction('enable_all')}
              disabled={busyAction}
              className="h-8 px-3 rounded-lg border border-zinc-200 hover:bg-zinc-50 font-semibold"
            >
              Enable All
            </button>
            <button
              type="button"
              onClick={() => handleBulkAction('disable_all')}
              disabled={busyAction}
              className="h-8 px-3 rounded-lg border border-zinc-200 hover:bg-zinc-50 font-semibold text-zinc-600"
            >
              Disable All
            </button>
            {selectedIds.size > 0 && (
              <button
                type="button"
                onClick={() => handleBulkAction('delete_ids')}
                disabled={busyAction}
                className="h-8 px-3 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700 inline-flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                Delete ({selectedIds.size})
              </button>
            )}
            <button
              type="button"
              onClick={loadPool}
              aria-label="Refresh key pool"
              className="w-8 h-8 rounded-lg border border-zinc-200 hover:bg-zinc-50 flex items-center justify-center"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-zinc-50 text-zinc-500 text-left border-b border-zinc-200">
              <tr>
                <th className="py-3 pl-4 pr-2 w-8">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAllVisible}
                    className="accent-[#111215]"
                  />
                </th>
                <th className="py-3 px-2">#</th>
                <th className="py-3 px-3">Label &amp; Key</th>
                <th className="py-3 px-3">Tool / Model</th>
                <th className="py-3 px-3">ON / OFF</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-3">Credits (Spent / Left)</th>
                <th className="py-3 px-3">Tokens (In/Out)</th>
                <th className="py-3 px-3">Latency</th>
                <th className="py-3 pl-3 pr-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {data?.keys.map((k) => {
                const usedPct =
                  k.credit_limit_usd > 0
                    ? Math.min(100, Math.round((k.credit_used_usd / k.credit_limit_usd) * 100))
                    : 0;
                return (
                  <tr key={k.id} className="hover:bg-zinc-50/70">
                    <td className="py-3 pl-4 pr-2">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(k.id)}
                        onChange={() =>
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(k.id)) next.delete(k.id);
                            else next.add(k.id);
                            return next;
                          })
                        }
                        className="accent-[#111215]"
                      />
                    </td>
                    <td className="py-3 px-2 font-mono text-zinc-500">{k.priority}</td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-[#111215]">{k.label}</div>
                      <div className="font-mono text-[11px] text-zinc-500">{k.api_key_masked}</div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-semibold uppercase text-[11px] text-zinc-700">{k.provider}</div>
                      <div className="font-mono text-[11px] text-zinc-500 truncate max-w-[180px]">{k.model}</div>
                    </td>
                    <td className="py-3 px-3">
                      <SwitchToggle
                        checked={k.enabled}
                        label={`Toggle ${k.label}`}
                        showText
                        onChange={() => handleToggleKey(k)}
                      />
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${
                          STATUS_STYLE[k.status] || STATUS_STYLE.disabled
                        }`}
                      >
                        {k.status}
                      </span>
                      {k.last_error && (
                        <p className="text-[10px] text-rose-600 mt-0.5 max-w-[160px] truncate" title={k.last_error}>
                          {k.last_error}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-3 min-w-[170px]">
                      {k.is_free_tier && k.credit_limit_usd <= 0 ? (
                        <div>
                          <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                            FREE · Unlimited
                          </span>
                          {k.credit_limit_tokens > 0 && (
                            <div className="text-[10px] font-mono text-zinc-500 mt-1">
                              Left: {formatCompactNum(k.tokens_remaining ?? 0)} tok
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <div className="flex justify-between font-mono text-[10px]">
                            <span>{formatMoney(k.credit_used_usd, k.is_free_tier)}</span>
                            <span className="text-emerald-700 font-semibold">
                              {k.credit_remaining_usd !== null
                                ? formatMoney(k.credit_remaining_usd, false)
                                : 'No cap'}
                            </span>
                          </div>
                          {k.credit_limit_usd > 0 && (
                            <div className="h-1.5 rounded-full bg-zinc-100 overflow-hidden">
                              <div
                                className={`h-full ${
                                  usedPct >= 90 ? 'bg-rose-500' : usedPct >= 70 ? 'bg-amber-500' : 'bg-emerald-500'
                                }`}
                                style={{ width: `${usedPct}%` }}
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 font-mono text-[11px] tabular-nums">
                      <div>{formatCompactNum(k.tokens_total_used)}</div>
                      <div className="text-[10px] text-zinc-500">
                        {formatCompactNum(k.tokens_input_used)} / {formatCompactNum(k.tokens_output_used)} · {k.requests_total}r
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono text-[11px] tabular-nums">
                      {k.last_latency_ms ? `${k.last_latency_ms}ms` : '—'}
                    </td>
                    <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleTestKey(k)}
                          disabled={testingKeyId === k.id}
                          title="Test this key"
                          className="p-1.5 rounded-lg hover:bg-zinc-100 text-zinc-600 hover:text-black disabled:opacity-40"
                        >
                          <Zap className={`w-3.5 h-3.5 ${testingKeyId === k.id ? 'animate-pulse' : ''}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleResetKey(k, false)}
                          title="Reactivate / Clear Cooldown"
                          className="p-1.5 rounded-lg hover:bg-zinc-100 text-zinc-600 hover:text-black"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(k)}
                          title="Edit key & credit limit"
                          className="p-1.5 rounded-lg hover:bg-zinc-100 text-zinc-600 hover:text-black"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteKey(k)}
                          title="Delete key"
                          className="p-1.5 rounded-lg hover:bg-red-50 text-zinc-400 hover:text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!loading && (!data || data.keys.length === 0) && (
                <tr>
                  <td colSpan={10} className="py-12 px-4 text-center text-zinc-500">
                    No custom AI API keys added yet. Click <strong>Add API Key</strong> or{' '}
                    <strong>Bulk Import (500+)</strong> to add keys for Gemini, Groq, OpenRouter, OpenAI, DeepSeek, or Claude.
                    {summary?.server_env_key_configured && (
                      <div className={`mt-2 font-medium ${summary.server_env_key_enabled ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {summary.server_env_key_enabled
                          ? 'Built-in server GEMINI_API_KEY is ON as automatic backup fallback.'
                          : 'Built-in server GEMINI_API_KEY is currently turned OFF.'}
                      </div>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards */}
        <div className="md:hidden divide-y divide-zinc-100">
          {data?.keys.map((k) => (
            <div key={k.id} className="p-4 space-y-2.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-[#111215] truncate">
                    #{k.priority} · {k.label}
                  </div>
                  <div className="font-mono text-[11px] text-zinc-500">
                    {k.provider.toUpperCase()} · {k.api_key_masked}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <SwitchToggle
                    checked={k.enabled}
                    label={`Toggle ${k.label}`}
                    onChange={() => handleToggleKey(k)}
                  />
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase shrink-0 ${
                      STATUS_STYLE[k.status] || STATUS_STYLE.disabled
                    }`}
                  >
                    {k.status}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono text-[11px] bg-zinc-50 p-2.5 rounded-xl">
                <div>
                  <span className="text-zinc-500 block">Spent</span>
                  <span>{formatMoney(k.credit_used_usd, k.is_free_tier)}</span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Remaining</span>
                  <span className="text-emerald-700 font-semibold">
                    {k.is_free_tier && k.credit_limit_usd <= 0
                      ? 'FREE'
                      : k.credit_remaining_usd !== null
                        ? formatMoney(k.credit_remaining_usd, false)
                        : 'Uncapped'}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Tokens</span>
                  <span>{formatCompactNum(k.tokens_total_used)} ({k.requests_total}r)</span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Speed</span>
                  <span>{k.last_latency_ms ? `${k.last_latency_ms}ms` : '—'}</span>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleTestKey(k)}
                  className="h-8 px-3 rounded-lg bg-[#111215] text-white font-semibold"
                >
                  {testingKeyId === k.id ? '...' : 'Test'}
                </button>
                <button
                  type="button"
                  onClick={() => handleResetKey(k, false)}
                  className="h-8 px-2.5 rounded-lg border border-zinc-200 font-semibold"
                >
                  Reset
                </button>
                <button
                  type="button"
                  onClick={() => openEditModal(k)}
                  className="h-8 px-2.5 rounded-lg border border-zinc-200 font-semibold"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteKey(k)}
                  className="h-8 px-2.5 rounded-lg border border-red-200 text-red-600 font-semibold ml-auto"
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
          {!loading && (!data || data.keys.length === 0) && (
            <div className="p-8 text-center text-xs text-zinc-500">
              No custom AI API keys yet. Tap <strong>Add API Key</strong> or <strong>Bulk Import</strong> above.
            </div>
          )}
        </div>

        {/* Pagination Bar */}
        {data && data.pagination.total > 0 && (
          <div className="px-4 py-3 border-t border-zinc-100 flex items-center justify-between text-xs text-zinc-600">
            <span className="font-mono tabular-nums">
              Showing {data.keys.length} of {data.pagination.total} keys (Page {data.pagination.page}/{data.pagination.totalPages})
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-8 px-3 rounded-lg border border-zinc-200 font-semibold disabled:opacity-40"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="h-8 px-3 rounded-lg border border-zinc-200 font-semibold disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Live Failover & Token Cost History */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold">Live Usage &amp; Auto-Failover Log</h2>
            <p className="text-xs text-zinc-500">
              Tracks every AI call, exact token count, USD/BDT cost (or FREE), response speed, and automatic key switches.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full shrink-0">
            <ShieldCheck className="w-3.5 h-3.5" />
            Keys Encrypted (AES-256-GCM)
          </span>
        </div>

        <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-2xl max-h-72 overflow-y-auto text-xs">
          {data?.recentLogs.map((log) => (
            <div key={log.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                      log.status === 'success'
                        ? 'bg-emerald-50 text-emerald-700'
                        : log.status === 'failover'
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-red-50 text-red-700'
                    }`}
                  >
                    {log.status}
                  </span>
                  <span className="font-semibold">{log.key_label}</span>
                  <span className="font-mono text-[11px] text-zinc-500">
                    {log.provider} · {log.model}
                  </span>
                </div>
                {log.error_message && <p className="text-[11px] text-rose-600 break-words">{log.error_message}</p>}
              </div>
              <div className="font-mono text-[11px] text-zinc-600 tabular-nums shrink-0 text-right">
                <div>
                  {log.tokens_total} tok · {log.is_free_tier && log.cost_usd === 0 ? 'FREE' : formatMoney(log.cost_usd, false)}
                </div>
                <div className="text-[10px] text-zinc-400">
                  {log.latency_ms > 0 ? `${log.latency_ms}ms · ` : ''}
                  {log.created_at}
                </div>
              </div>
            </div>
          ))}
          {(!data || data.recentLogs.length === 0) && (
            <div className="p-6 text-center text-zinc-500">
              No AI requests logged yet. Tap <strong>Test Speed &amp; Failover</strong> or ask the AI Assistant a question to see live token, cost, and speed tracking.
            </div>
          )}
        </div>
      </div>

      {/* Add / Edit Single Key Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveSingleKey}
            className="w-full max-w-lg rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 space-y-4 max-h-[90vh] overflow-y-auto text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">{editingKey ? 'Edit API Key & Credit Limit' : 'Add Custom AI API Key'}</h3>
              <button type="button" onClick={() => setShowAddModal(false)} className="p-1.5 rounded-lg hover:bg-zinc-100">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold mb-1">Label / Name</label>
                <input
                  required
                  type="text"
                  value={formLabel}
                  onChange={(e) => setFormLabel(e.target.value)}
                  placeholder="Gemini Free #001"
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">AI Provider</label>
                <select
                  value={formProvider}
                  onChange={(e) => handleProviderSelectInForm(e.target.value as AiKeyProvider)}
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-semibold"
                >
                  {providers.map((p) => (
                    <option key={p.provider} value={p.provider}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold mb-1">Model</label>
                <input
                  required
                  type="text"
                  list="ai-model-suggestions"
                  value={formModel}
                  onChange={(e) => setFormModel(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
                <datalist id="ai-model-suggestions">
                  {(activePreset?.models || []).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block font-semibold mb-1">Priority (1 = Tried First)</label>
                <input
                  required
                  type="number"
                  min={1}
                  max={100000}
                  value={formPriority}
                  onChange={(e) => setFormPriority(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold mb-1">
                API Key {editingKey ? '(leave blank to keep existing)' : ''}
              </label>
              <input
                type="password"
                required={!editingKey}
                value={formApiKey}
                onChange={(e) => setFormApiKey(e.target.value)}
                placeholder="AIza... / gsk_... / sk-..."
                autoComplete="off"
                className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
              />
            </div>

            {formProvider === 'custom' && (
              <div>
                <label className="block font-semibold mb-1">Custom HTTPS Endpoint URL</label>
                <input
                  required
                  type="url"
                  value={formBaseUrl}
                  onChange={(e) => setFormBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1/chat/completions"
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
              </div>
            )}

            <label className="flex items-center gap-2 font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={formFreeTier}
                onChange={(e) => {
                  const isFree = e.target.checked;
                  setFormFreeTier(isFree);
                  if (isFree) {
                    setFormInPrice('0');
                    setFormOutPrice('0');
                  } else if (activePreset) {
                    setFormInPrice(String(activePreset.defaultInputPricePer1m));
                    setFormOutPrice(String(activePreset.defaultOutputPricePer1m));
                  }
                }}
                className="w-4 h-4 accent-[#111215]"
              />
              <span>Free Tier Key (shows cost as FREE / ৳0)</span>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold mb-1">Credit Limit (USD, 0 = none)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={formCreditLimitUsd}
                  onChange={(e) => setFormCreditLimitUsd(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Token Limit (0 = none)</label>
                <input
                  type="number"
                  min={0}
                  value={formCreditLimitTokens}
                  onChange={(e) => setFormCreditLimitTokens(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
              </div>
            </div>

            {!formFreeTier && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Input $ / 1M tokens</label>
                  <input
                    type="number"
                    min={0}
                    step="0.001"
                    value={formInPrice}
                    onChange={(e) => setFormInPrice(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Output $ / 1M tokens</label>
                  <input
                    type="number"
                    min={0}
                    step="0.001"
                    value={formOutPrice}
                    onChange={(e) => setFormOutPrice(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="h-9 px-4 rounded-xl border border-zinc-200 font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction}
                className="h-9 px-5 rounded-xl bg-[#111215] text-white font-bold disabled:opacity-50"
              >
                {busyAction ? 'Saving...' : editingKey ? 'Save Changes' : 'Encrypt & Add Key'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Bulk Import Modal (Up to 1000 keys per batch) */}
      {showBulkModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleBulkImport}
            className="w-full max-w-2xl rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 space-y-4 max-h-[92vh] overflow-y-auto text-xs"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold">Bulk Import AI API Keys (Up to 1,000 / batch)</h3>
                <p className="text-[11px] text-zinc-500">
                  Paste 10, 430, 500+ keys at once — repeat batches anytime for unlimited keys.
                </p>
              </div>
              <button type="button" onClick={() => setShowBulkModal(false)} className="p-1.5 rounded-lg hover:bg-zinc-100">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold mb-1">Default Provider</label>
                <select
                  value={bulkProvider}
                  onChange={(e) => handleProviderSelectInBulk(e.target.value as AiKeyProvider)}
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-semibold"
                >
                  {providers.map((p) => (
                    <option key={p.provider} value={p.provider}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Default Model</label>
                <input
                  type="text"
                  list="ai-bulk-model-suggestions"
                  value={bulkModel}
                  onChange={(e) => setBulkModel(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
                <datalist id="ai-bulk-model-suggestions">
                  {(activeBulkPreset?.models || []).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block font-semibold mb-1">Label Prefix</label>
                <input
                  type="text"
                  value={bulkPrefix}
                  onChange={(e) => setBulkPrefix(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50"
                />
              </div>
            </div>

            {bulkProvider === 'custom' && (
              <div>
                <label className="block font-semibold mb-1">Default Custom HTTPS Endpoint</label>
                <input
                  type="url"
                  required
                  value={bulkBaseUrl}
                  onChange={(e) => setBulkBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1/chat/completions"
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block font-semibold mb-1">Start Priority</label>
                <input
                  type="number"
                  min={1}
                  value={bulkStartPriority}
                  onChange={(e) => setBulkStartPriority(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Credit Cap ($)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={bulkCreditLimitUsd}
                  onChange={(e) => setBulkCreditLimitUsd(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Token Cap</label>
                <input
                  type="number"
                  min={0}
                  value={bulkCreditLimitTokens}
                  onChange={(e) => setBulkCreditLimitTokens(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
              </div>
              <label className="flex items-center gap-2 font-semibold cursor-pointer pt-5">
                <input
                  type="checkbox"
                  checked={bulkFreeTier}
                  onChange={(e) => setBulkFreeTier(e.target.checked)}
                  className="w-4 h-4 accent-[#111215]"
                />
                <span>Free Tier</span>
              </label>
            </div>

            {!bulkFreeTier && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Input $ / 1M tokens</label>
                  <input
                    type="number"
                    min={0}
                    step="0.001"
                    value={bulkInPrice}
                    onChange={(e) => setBulkInPrice(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Output $ / 1M tokens</label>
                  <input
                    type="number"
                    min={0}
                    step="0.001"
                    value={bulkOutPrice}
                    onChange={(e) => setBulkOutPrice(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                  />
                </div>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold">Paste Keys (one per line)</label>
                <span className="font-mono text-emerald-700 font-bold">{parsedBulkLines} key(s) detected</span>
              </div>
              <textarea
                required
                rows={7}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder={`Formats supported:\nAIzaSyKeyOne...\nMy Label,AIzaSyKeyTwo...\nPaid OpenAI,openai,sk-proj-...,5.00,paid`}
                className="w-full p-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono text-[11px]"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBulkModal(false)}
                className="h-9 px-4 rounded-xl border border-zinc-200 font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction || parsedBulkLines === 0}
                className="h-9 px-5 rounded-xl bg-[#111215] text-white font-bold disabled:opacity-50"
              >
                {busyAction ? 'Importing...' : `Import ${parsedBulkLines} Key(s)`}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
