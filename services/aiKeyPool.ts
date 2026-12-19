import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type { DatabaseSync } from 'node:sqlite';
import { decryptSecret, encryptSecret, generateToken } from '../server/crypto.ts';
import { validateSafeExternalUrl } from './browser-workers/workerManager.ts';
import type { AiKeyProvider, AiKeyProviderBreakdown, AiKeyRecord, AiKeyStatus, AiKeyUsageLog } from '../packages/shared-types/index.ts';

export interface ProviderPreset {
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

export const AI_PROVIDER_PRESETS: Record<AiKeyProvider, ProviderPreset> = {
  gemini: {
    provider: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini-3.5-flash-lite',
    models: ['gemini-3.5-flash-lite', 'gemini-helium', 'gemini-4-hydrogen'],
    baseUrl: null,
    defaultFreeTier: true,
    defaultInputPricePer1m: 0.1,
    defaultOutputPricePer1m: 0.4,
    notes: 'Fastest responses with gemini-3.5-flash-lite / gemini-helium (minimal thinking).',
  },
  groq: {
    provider: 'groq',
    label: 'Groq (Ultra-Fast)',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'gemma2-9b-it'],
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    defaultFreeTier: true,
    defaultInputPricePer1m: 0.05,
    defaultOutputPricePer1m: 0.08,
    notes: 'Sub-second inference speeds with generous free tier rate limits.',
  },
  openrouter: {
    provider: 'openrouter',
    label: 'OpenRouter',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    models: [
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemini-2.5-flash-lite:free',
      'openai/gpt-4o-mini',
      'deepseek/deepseek-chat',
    ],
    baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    defaultFreeTier: true,
    defaultInputPricePer1m: 0,
    defaultOutputPricePer1m: 0,
    notes: 'Unified gateway to 100+ free and paid AI models using one key.',
  },
  openai: {
    provider: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1-nano'],
    baseUrl: 'https://api.openai.com/v1/chat/completions',
    defaultFreeTier: false,
    defaultInputPricePer1m: 0.15,
    defaultOutputPricePer1m: 0.6,
    notes: 'Pay-as-you-go credit billing per 1M input/output tokens.',
  },
  deepseek: {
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
  mistral: {
    provider: 'mistral',
    label: 'Mistral AI',
    defaultModel: 'mistral-small-latest',
    models: ['mistral-small-latest', 'open-mistral-nemo'],
    baseUrl: 'https://api.mistral.ai/v1/chat/completions',
    defaultFreeTier: true,
    defaultInputPricePer1m: 0.1,
    defaultOutputPricePer1m: 0.3,
    notes: 'Fast European LLM API with free experiment tier.',
  },
  anthropic: {
    provider: 'anthropic',
    label: 'Anthropic Claude',
    defaultModel: 'claude-3-5-haiku-latest',
    models: ['claude-3-5-haiku-latest', 'claude-3-7-sonnet-latest'],
    baseUrl: 'https://api.anthropic.com/v1/messages',
    defaultFreeTier: false,
    defaultInputPricePer1m: 0.8,
    defaultOutputPricePer1m: 4.0,
    notes: 'High-quality Claude models with exact token usage accounting.',
  },
  custom: {
    provider: 'custom',
    label: 'Custom OpenAI-Compatible',
    defaultModel: 'default',
    models: ['default'],
    baseUrl: '',
    defaultFreeTier: true,
    defaultInputPricePer1m: 0,
    defaultOutputPricePer1m: 0,
    notes: 'Any OpenAI-compatible HTTPS endpoint (Together, Fireworks, Ollama Cloud, etc.).',
  },
};

export interface RawAiKeyRow {
  id: string;
  owner_id: string;
  label: string;
  provider: AiKeyProvider;
  model: string;
  base_url: string | null;
  api_key_encrypted: string;
  api_key_masked: string;
  is_free_tier: number;
  credit_limit_usd: number;
  credit_used_usd: number;
  credit_limit_tokens: number;
  tokens_input_used: number;
  tokens_output_used: number;
  tokens_total_used: number;
  requests_total: number;
  requests_failed: number;
  input_price_per_1m: number;
  output_price_per_1m: number;
  priority: number;
  enabled: number;
  status: AiKeyStatus;
  cooldown_until: string | null;
  last_error: string | null;
  last_latency_ms: number | null;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

const geminiClientCache = new Map<string, GoogleGenAI>();

function getCachedGeminiClient(apiKey: string): GoogleGenAI {
  const hash = crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 24);
  const existing = geminiClientCache.get(hash);
  if (existing) return existing;
  if (geminiClientCache.size >= 120) {
    const oldestKey = geminiClientCache.keys().next().value;
    if (oldestKey) geminiClientCache.delete(oldestKey);
  }
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  geminiClientCache.set(hash, client);
  return client;
}

export function maskSecretApiKey(rawKey: string): string {
  const clean = rawKey.trim();
  if (clean.length <= 8) {
    return `${clean.slice(0, 2)}••••${clean.slice(-2)}`;
  }
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function mapRawKeyToRecord(row: RawAiKeyRow): AiKeyRecord {
  const creditRemaining =
    row.credit_limit_usd > 0 ? Math.max(0, Number((row.credit_limit_usd - row.credit_used_usd).toFixed(6))) : null;
  const tokensRemaining =
    row.credit_limit_tokens > 0 ? Math.max(0, row.credit_limit_tokens - row.tokens_total_used) : null;
  return {
    id: row.id,
    label: row.label,
    provider: row.provider,
    model: row.model,
    base_url: row.base_url,
    api_key_masked: row.api_key_masked,
    is_free_tier: row.is_free_tier === 1,
    credit_limit_usd: Number(row.credit_limit_usd || 0),
    credit_used_usd: Number((row.credit_used_usd || 0).toFixed(6)),
    credit_remaining_usd: creditRemaining,
    credit_limit_tokens: Number(row.credit_limit_tokens || 0),
    tokens_input_used: Number(row.tokens_input_used || 0),
    tokens_output_used: Number(row.tokens_output_used || 0),
    tokens_total_used: Number(row.tokens_total_used || 0),
    tokens_remaining: tokensRemaining,
    requests_total: Number(row.requests_total || 0),
    requests_failed: Number(row.requests_failed || 0),
    input_price_per_1m: Number(row.input_price_per_1m || 0),
    output_price_per_1m: Number(row.output_price_per_1m || 0),
    priority: Number(row.priority || 100),
    enabled: row.enabled === 1,
    status: row.status,
    cooldown_until: row.cooldown_until,
    last_error: row.last_error,
    last_latency_ms: row.last_latency_ms,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Bengali characters carry slightly higher token density than ASCII
  return Math.max(1, Math.ceil(text.length / 3.2));
}

function calculateCostUsd(
  isFreeTier: boolean,
  tokensIn: number,
  tokensOut: number,
  inputPricePer1m: number,
  outputPricePer1m: number
): number {
  if (isFreeTier) return 0;
  const cost = (tokensIn / 1_000_000) * inputPricePer1m + (tokensOut / 1_000_000) * outputPricePer1m;
  return Number(cost.toFixed(6));
}

function classifyUpstreamError(status: number | null, message: string): {
  nextStatus: AiKeyStatus;
  cooldownSeconds: number;
  shouldFailover: boolean;
} {
  const lower = message.toLowerCase();
  if (
    status === 402 ||
    lower.includes('insufficient_quota') ||
    lower.includes('insufficient balance') ||
    lower.includes('credit balance is too low') ||
    lower.includes('billing hard limit') ||
    lower.includes('exceeded your current quota')
  ) {
    return { nextStatus: 'exhausted', cooldownSeconds: 0, shouldFailover: true };
  }
  if (status === 429 || lower.includes('rate limit') || lower.includes('resource_exhausted') || lower.includes('too many requests')) {
    // Daily quota exhausted strings switch to exhausted; per-minute rate limits cool down 60s
    if (lower.includes('daily') || lower.includes('per day') || lower.includes('quota exceeded')) {
      return { nextStatus: 'exhausted', cooldownSeconds: 0, shouldFailover: true };
    }
    return { nextStatus: 'cooldown', cooldownSeconds: 60, shouldFailover: true };
  }
  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('unauthorized') ||
    lower.includes('permission_denied')
  ) {
    return { nextStatus: 'error', cooldownSeconds: 0, shouldFailover: true };
  }
  // Timeouts, 5xx, network errors failover cleanly without permanently killing the key
  return { nextStatus: 'cooldown', cooldownSeconds: 20, shouldFailover: true };
}

function normalizeGeminiFastModel(model?: string | null, fastMode?: boolean): string {
  if (model === 'gemini-helium') return 'gemini-helium';
  if (model === 'gemini-3.5-flash-lite') return 'gemini-3.5-flash-lite';
  if (model === 'gemini-4-hydrogen') return fastMode ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';
  return 'gemini-3.5-flash-lite';
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export interface InvokeSingleKeyResult {
  text: string;
  tokensInput: number;
  tokensOutput: number;
  tokensTotal: number;
  latencyMs: number;
  modelUsed: string;
}

class UpstreamKeyError extends Error {
  httpStatus: number | null;
  constructor(message: string, httpStatus: number | null = null) {
    super(message);
    this.httpStatus = httpStatus;
  }
}

async function invokeGeminiKey(
  apiKey: string,
  model: string,
  systemInstruction: string,
  prompt: string,
  fastMode: boolean,
  timeoutMs: number
): Promise<InvokeSingleKeyResult> {
  const startedAt = Date.now();
  const chosenModel = normalizeGeminiFastModel(model, fastMode);
  const thinkingLevel = chosenModel === 'gemini-4-hydrogen' ? 'low' : 'minimal';
  const client = getCachedGeminiClient(apiKey);

  try {
    const interaction = await withTimeout(
      client.interactions.create({
        model: chosenModel,
        system_instruction: systemInstruction,
        input: prompt,
        generation_config: { thinking_level: thinkingLevel },
        store: false,
      }),
      timeoutMs,
      `Gemini (${chosenModel})`
    );

    const text = interaction.output_text?.trim() || '';
    const usage = (interaction as unknown as {
      usage?: {
        total_input_tokens?: number;
        total_output_tokens?: number;
        input_tokens?: number;
        output_tokens?: number;
        total_tokens?: number;
      };
    }).usage;

    const tokensInput =
      Number(usage?.total_input_tokens ?? usage?.input_tokens ?? 0) || estimateTokens(`${systemInstruction}\n${prompt}`);
    const tokensOutput = Number(usage?.total_output_tokens ?? usage?.output_tokens ?? 0) || estimateTokens(text);
    const tokensTotal = Number(usage?.total_tokens ?? 0) || tokensInput + tokensOutput;

    return {
      text,
      tokensInput,
      tokensOutput,
      tokensTotal,
      latencyMs: Date.now() - startedAt,
      modelUsed: chosenModel,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const statusMatch = msg.match(/\b(400|401|402|403|404|429|500|502|503|504)\b/);
    const parsedStatus = statusMatch ? Number(statusMatch[1]) : null;
    throw new UpstreamKeyError(msg, parsedStatus);
  }
}

async function invokeOpenAiCompatibleKey(
  provider: AiKeyProvider,
  baseUrl: string,
  apiKey: string,
  model: string,
  systemInstruction: string,
  prompt: string,
  fastMode: boolean,
  timeoutMs: number
): Promise<InvokeSingleKeyResult> {
  const startedAt = Date.now();
  const safeCheck = await validateSafeExternalUrl(baseUrl);
  if (!safeCheck.ok) {
    throw new UpstreamKeyError(safeCheck.reason || 'Endpoint URL blocked by security policy', 400);
  }

  // Fast Mode avoids slow reasoning-chain models for instant ChatGPT-like responses
  const effectiveModel =
    fastMode && provider === 'deepseek' && model === 'deepseek-reasoner' ? 'deepseek-chat' : model;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Connection: 'keep-alive',
      Authorization: `Bearer ${apiKey}`,
    };
    if (provider === 'openrouter') {
      headers['X-Title'] = 'SwiftTask Pro';
    }

    const bodyPayload: Record<string, unknown> = {
      model: effectiveModel,
      max_tokens: fastMode ? 260 : 480,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: prompt },
      ],
    };

    // Route OpenRouter requests to highest-throughput (fastest) backend in Fast Mode
    if (fastMode && provider === 'openrouter') {
      bodyPayload.provider = { sort: 'throughput' };
    }

    const res = await fetch(baseUrl, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify(bodyPayload),
    });

    const data = (await res.json().catch(() => null)) as
      | {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
          error?: { message?: string } | string;
        }
      | null;

    if (!res.ok) {
      const errMsg =
        typeof data?.error === 'string'
          ? data.error
          : data?.error?.message || `HTTP ${res.status} from ${provider}`;
      throw new UpstreamKeyError(errMsg, res.status);
    }

    const text = data?.choices?.[0]?.message?.content?.trim() || '';
    const tokensInput = Number(data?.usage?.prompt_tokens ?? 0) || estimateTokens(`${systemInstruction}\n${prompt}`);
    const tokensOutput = Number(data?.usage?.completion_tokens ?? 0) || estimateTokens(text);
    const tokensTotal = Number(data?.usage?.total_tokens ?? 0) || tokensInput + tokensOutput;

    return {
      text,
      tokensInput,
      tokensOutput,
      tokensTotal,
      latencyMs: Date.now() - startedAt,
      modelUsed: effectiveModel,
    };
  } catch (err) {
    if (err instanceof UpstreamKeyError) throw err;
    const msg = err instanceof Error ? (err.name === 'AbortError' ? `${provider} timed out after ${timeoutMs}ms` : err.message) : String(err);
    throw new UpstreamKeyError(msg, null);
  } finally {
    clearTimeout(timer);
  }
}

async function invokeAnthropicKey(
  baseUrl: string,
  apiKey: string,
  model: string,
  systemInstruction: string,
  prompt: string,
  fastMode: boolean,
  timeoutMs: number
): Promise<InvokeSingleKeyResult> {
  const startedAt = Date.now();
  const safeCheck = await validateSafeExternalUrl(baseUrl);
  if (!safeCheck.ok) {
    throw new UpstreamKeyError(safeCheck.reason || 'Endpoint URL blocked by security policy', 400);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Connection: 'keep-alive',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        max_tokens: fastMode ? 260 : 480,
        system: systemInstruction,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    const data = (await res.json().catch(() => null)) as
      | {
          content?: Array<{ type?: string; text?: string }>;
          usage?: { input_tokens?: number; output_tokens?: number };
          error?: { message?: string };
        }
      | null;

    if (!res.ok) {
      throw new UpstreamKeyError(data?.error?.message || `HTTP ${res.status} from anthropic`, res.status);
    }

    const text = (data?.content || [])
      .filter((c) => c.type === 'text' && c.text)
      .map((c) => c.text)
      .join('')
      .trim();
    const tokensInput = Number(data?.usage?.input_tokens ?? 0) || estimateTokens(`${systemInstruction}\n${prompt}`);
    const tokensOutput = Number(data?.usage?.output_tokens ?? 0) || estimateTokens(text);
    return {
      text,
      tokensInput,
      tokensOutput,
      tokensTotal: tokensInput + tokensOutput,
      latencyMs: Date.now() - startedAt,
      modelUsed: model,
    };
  } catch (err) {
    if (err instanceof UpstreamKeyError) throw err;
    const msg = err instanceof Error ? (err.name === 'AbortError' ? `Anthropic timed out after ${timeoutMs}ms` : err.message) : String(err);
    throw new UpstreamKeyError(msg, null);
  } finally {
    clearTimeout(timer);
  }
}

export async function invokeSingleKeyRecord(
  row: RawAiKeyRow,
  systemInstruction: string,
  prompt: string,
  fastMode: boolean,
  timeoutMs: number
): Promise<InvokeSingleKeyResult> {
  const apiKey = decryptSecret(row.api_key_encrypted);
  if (!apiKey) {
    throw new UpstreamKeyError('Stored key could not be decrypted (check SESSION_ENCRYPTION_KEY)', 401);
  }
  const preset = AI_PROVIDER_PRESETS[row.provider] || AI_PROVIDER_PRESETS.custom;
  if (row.provider === 'gemini') {
    return invokeGeminiKey(apiKey, row.model || preset.defaultModel, systemInstruction, prompt, fastMode, timeoutMs);
  }
  const endpoint = (row.base_url || preset.baseUrl || '').trim();
  if (!endpoint) {
    throw new UpstreamKeyError(`Missing endpoint URL for provider "${row.provider}"`, 400);
  }
  if (row.provider === 'anthropic') {
    return invokeAnthropicKey(endpoint, apiKey, row.model || preset.defaultModel, systemInstruction, prompt, fastMode, timeoutMs);
  }
  return invokeOpenAiCompatibleKey(row.provider, endpoint, apiKey, row.model || preset.defaultModel, systemInstruction, prompt, fastMode, timeoutMs);
}

function logKeyUsage(
  db: DatabaseSync,
  ownerId: string,
  entry: {
    keyId: string | null;
    keyLabel: string;
    provider: string;
    model: string;
    purpose: string;
    status: 'success' | 'failover' | 'error';
    tokensInput: number;
    tokensOutput: number;
    tokensTotal: number;
    costUsd: number;
    isFreeTier: boolean;
    latencyMs: number;
    errorMessage?: string | null;
  }
) {
  db.prepare(`
    INSERT INTO ai_key_usage_logs (
      id, owner_id, key_id, key_label, provider, model, purpose, status,
      tokens_input, tokens_output, tokens_total, cost_usd, is_free_tier, latency_ms, error_message
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `ailog_${generateToken(8)}`,
    ownerId,
    entry.keyId,
    entry.keyLabel,
    entry.provider,
    entry.model,
    entry.purpose,
    entry.status,
    entry.tokensInput,
    entry.tokensOutput,
    entry.tokensTotal,
    entry.costUsd,
    entry.isFreeTier ? 1 : 0,
    entry.latencyMs,
    entry.errorMessage ? entry.errorMessage.slice(0, 400) : null
  );
}

function recoverExpiredCooldowns(db: DatabaseSync, ownerId: string) {
  const nowIso = new Date().toISOString();
  db.prepare(`
    UPDATE ai_api_keys
    SET status = 'active', cooldown_until = NULL, updated_at = datetime('now')
    WHERE owner_id = ? AND enabled = 1 AND status = 'cooldown' AND cooldown_until IS NOT NULL AND cooldown_until <= ?
  `).run(ownerId, nowIso);
}

function recordKeySuccess(
  db: DatabaseSync,
  ownerId: string,
  row: RawAiKeyRow,
  result: InvokeSingleKeyResult,
  purpose: string
): number {
  const costUsd = calculateCostUsd(
    row.is_free_tier === 1,
    result.tokensInput,
    result.tokensOutput,
    row.input_price_per_1m,
    row.output_price_per_1m
  );

  const nextCreditUsed = Number((Number(row.credit_used_usd || 0) + costUsd).toFixed(6));
  const nextTokensTotal = Number(row.tokens_total_used || 0) + result.tokensTotal;
  const hitUsdLimit = row.credit_limit_usd > 0 && nextCreditUsed >= row.credit_limit_usd;
  const hitTokenLimit = row.credit_limit_tokens > 0 && nextTokensTotal >= row.credit_limit_tokens;
  const nextStatus: AiKeyStatus = hitUsdLimit || hitTokenLimit ? 'exhausted' : 'active';

  db.prepare(`
    UPDATE ai_api_keys
    SET
      credit_used_usd = ?,
      tokens_input_used = tokens_input_used + ?,
      tokens_output_used = tokens_output_used + ?,
      tokens_total_used = ?,
      requests_total = requests_total + 1,
      status = ?,
      cooldown_until = NULL,
      last_error = ?,
      last_latency_ms = ?,
      last_used_at = datetime('now'),
      updated_at = datetime('now')
    WHERE id = ? AND owner_id = ?
  `).run(
    nextCreditUsed,
    result.tokensInput,
    result.tokensOutput,
    nextTokensTotal,
    nextStatus,
    hitUsdLimit || hitTokenLimit ? 'Credit or token limit reached; auto-switching next request.' : null,
    result.latencyMs,
    row.id,
    ownerId
  );

  db.prepare(`
    UPDATE ai_provider_settings
    SET usage_requests = usage_requests + 1, usage_tokens = usage_tokens + ?, updated_at = datetime('now')
    WHERE owner_id = ?
  `).run(result.tokensTotal, ownerId);

  logKeyUsage(db, ownerId, {
    keyId: row.id,
    keyLabel: row.label,
    provider: row.provider,
    model: result.modelUsed,
    purpose,
    status: 'success',
    tokensInput: result.tokensInput,
    tokensOutput: result.tokensOutput,
    tokensTotal: result.tokensTotal,
    costUsd,
    isFreeTier: row.is_free_tier === 1,
    latencyMs: result.latencyMs,
  });

  return costUsd;
}

function recordKeyFailure(
  db: DatabaseSync,
  ownerId: string,
  row: RawAiKeyRow,
  err: UpstreamKeyError,
  purpose: string,
  logStatus: 'failover' | 'error'
) {
  const { nextStatus, cooldownSeconds } = classifyUpstreamError(err.httpStatus, err.message);
  const cooldownUntil = cooldownSeconds > 0 ? new Date(Date.now() + cooldownSeconds * 1000).toISOString() : null;

  db.prepare(`
    UPDATE ai_api_keys
    SET
      requests_total = requests_total + 1,
      requests_failed = requests_failed + 1,
      status = ?,
      cooldown_until = ?,
      last_error = ?,
      last_used_at = datetime('now'),
      updated_at = datetime('now')
    WHERE id = ? AND owner_id = ?
  `).run(nextStatus, cooldownUntil, err.message.slice(0, 400), row.id, ownerId);

  logKeyUsage(db, ownerId, {
    keyId: row.id,
    keyLabel: row.label,
    provider: row.provider,
    model: row.model,
    purpose,
    status: logStatus,
    tokensInput: 0,
    tokensOutput: 0,
    tokensTotal: 0,
    costUsd: 0,
    isFreeTier: row.is_free_tier === 1,
    latencyMs: 0,
    errorMessage: err.message,
  });
}

export interface PoolExecutionResult {
  text: string;
  keyId: string | null;
  keyLabel: string;
  provider: string;
  model: string;
  tokensInput: number;
  tokensOutput: number;
  tokensTotal: number;
  costUsd: number;
  isFreeTier: boolean;
  latencyMs: number;
  failoverCount: number;
}

export async function executeWithKeyPool(
  db: DatabaseSync,
  ownerId: string,
  options: {
    systemInstruction: string;
    prompt: string;
    purpose: 'assistant_chat' | 'training_tutor' | 'connection_test' | 'pool_test';
    preferredModel?: string | null;
    maxAttempts?: number;
  }
): Promise<PoolExecutionResult | null> {
  const settings = db
    .prepare(`SELECT model, fast_mode, auto_failover, server_env_key_enabled FROM ai_provider_settings WHERE owner_id = ?`)
    .get(ownerId) as { model?: string; fast_mode?: number; auto_failover?: number; server_env_key_enabled?: number } | undefined;

  const fastMode = settings?.fast_mode !== 0;
  const autoFailover = settings?.auto_failover !== 0;
  const serverEnvKeyEnabled = settings?.server_env_key_enabled !== 0;
  const maxAttempts = autoFailover ? Math.max(1, options.maxAttempts ?? 6) : 1;
  // Tighter timeout in Fast Mode so a slow/hung key immediately jumps to the next fast key
  const timeoutMs = fastMode ? 6_500 : 18_000;

  recoverExpiredCooldowns(db, ownerId);

  const candidates = db
    .prepare(`
      SELECT * FROM ai_api_keys
      WHERE owner_id = ?
        AND enabled = 1
        AND status = 'active'
        AND (credit_limit_usd <= 0 OR credit_used_usd < credit_limit_usd)
        AND (credit_limit_tokens <= 0 OR tokens_total_used < credit_limit_tokens)
      ORDER BY priority ASC, CASE WHEN last_latency_ms > 0 THEN last_latency_ms ELSE 99999 END ASC, requests_total ASC, created_at ASC
      LIMIT ?
    `)
    .all(ownerId, maxAttempts) as unknown as RawAiKeyRow[];

  let failoverCount = 0;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      const result = await invokeSingleKeyRecord(
        candidate,
        options.systemInstruction,
        options.prompt,
        fastMode,
        timeoutMs
      );
      const costUsd = recordKeySuccess(db, ownerId, candidate, result, options.purpose);
      return {
        text: result.text,
        keyId: candidate.id,
        keyLabel: candidate.label,
        provider: candidate.provider,
        model: result.modelUsed,
        tokensInput: result.tokensInput,
        tokensOutput: result.tokensOutput,
        tokensTotal: result.tokensTotal,
        costUsd,
        isFreeTier: candidate.is_free_tier === 1,
        latencyMs: result.latencyMs,
        failoverCount,
      };
    } catch (err) {
      const upErr = err instanceof UpstreamKeyError ? err : new UpstreamKeyError(err instanceof Error ? err.message : String(err));
      const hasMore = i < candidates.length - 1 || Boolean(serverEnvKeyEnabled && getEnvGeminiKey());
      recordKeyFailure(db, ownerId, candidate, upErr, options.purpose, hasMore && autoFailover ? 'failover' : 'error');
      failoverCount += 1;
      if (!autoFailover) {
        throw upErr;
      }
    }
  }

  // Fallback to Server Secret GEMINI_API_KEY only when owner toggle switch is ON
  const envKey = serverEnvKeyEnabled ? getEnvGeminiKey() : null;
  if (envKey) {
    const envModel = normalizeGeminiFastModel(options.preferredModel || settings?.model, fastMode);
    const result = await invokeGeminiKey(envKey, envModel, options.systemInstruction, options.prompt, fastMode, timeoutMs);
    db.prepare(`
      UPDATE ai_provider_settings
      SET usage_requests = usage_requests + 1, usage_tokens = usage_tokens + ?, updated_at = datetime('now')
      WHERE owner_id = ?
    `).run(result.tokensTotal, ownerId);

    logKeyUsage(db, ownerId, {
      keyId: null,
      keyLabel: 'Server Secret (GEMINI_API_KEY)',
      provider: 'gemini',
      model: result.modelUsed,
      purpose: options.purpose,
      status: 'success',
      tokensInput: result.tokensInput,
      tokensOutput: result.tokensOutput,
      tokensTotal: result.tokensTotal,
      costUsd: 0,
      isFreeTier: true,
      latencyMs: result.latencyMs,
    });

    return {
      text: result.text,
      keyId: null,
      keyLabel: 'Server Secret (GEMINI_API_KEY)',
      provider: 'gemini',
      model: result.modelUsed,
      tokensInput: result.tokensInput,
      tokensOutput: result.tokensOutput,
      tokensTotal: result.tokensTotal,
      costUsd: 0,
      isFreeTier: true,
      latencyMs: result.latencyMs,
      failoverCount,
    };
  }

  return null;
}

export function getEnvGeminiKey(): string | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return apiKey;
}

export function isServerEnvKeyActive(db: DatabaseSync, ownerId: string): boolean {
  if (!getEnvGeminiKey()) return false;
  const row = db
    .prepare(`SELECT server_env_key_enabled FROM ai_provider_settings WHERE owner_id = ?`)
    .get(ownerId) as { server_env_key_enabled?: number } | undefined;
  return row?.server_env_key_enabled !== 0;
}

export async function testSinglePoolKey(
  db: DatabaseSync,
  ownerId: string,
  keyId: string
): Promise<{ ok: boolean; latencyMs: number; message: string; key: AiKeyRecord }> {
  const row = db
    .prepare(`SELECT * FROM ai_api_keys WHERE id = ? AND owner_id = ?`)
    .get(keyId, ownerId) as RawAiKeyRow | undefined;
  if (!row) {
    throw new Error('API key not found');
  }

  try {
    const result = await invokeSingleKeyRecord(
      row,
      'Reply strictly with OK.',
      'Ping',
      true,
      12_000
    );
    const costUsd = recordKeySuccess(db, ownerId, row, result, 'pool_test');
    const refreshed = db.prepare(`SELECT * FROM ai_api_keys WHERE id = ? AND owner_id = ?`).get(keyId, ownerId) as unknown as RawAiKeyRow;
    return {
      ok: true,
      latencyMs: result.latencyMs,
      message: `OK (${result.latencyMs}ms · ${result.tokensTotal} tok · ${row.is_free_tier === 1 ? 'FREE' : `$${costUsd.toFixed(6)}`})`,
      key: mapRawKeyToRecord(refreshed),
    };
  } catch (err) {
    const upErr = err instanceof UpstreamKeyError ? err : new UpstreamKeyError(err instanceof Error ? err.message : String(err));
    recordKeyFailure(db, ownerId, row, upErr, 'pool_test', 'error');
    const refreshed = db.prepare(`SELECT * FROM ai_api_keys WHERE id = ? AND owner_id = ?`).get(keyId, ownerId) as unknown as RawAiKeyRow;
    return {
      ok: false,
      latencyMs: 0,
      message: upErr.message,
      key: mapRawKeyToRecord(refreshed),
    };
  }
}

export function getAiKeyPoolSnapshot(
  db: DatabaseSync,
  ownerId: string,
  query: { search?: string; provider?: string; status?: string; page?: number; pageSize?: number }
) {
  recoverExpiredCooldowns(db, ownerId);

  const page = Math.max(1, Number(query.page || 1));
  const pageSize = Math.min(200, Math.max(10, Number(query.pageSize || 25)));
  const offset = (page - 1) * pageSize;

  const whereParts: string[] = ['owner_id = ?'];
  const params: Array<string | number> = [ownerId];

  if (query.provider && query.provider !== 'all') {
    whereParts.push('provider = ?');
    params.push(query.provider);
  }
  if (query.status && query.status !== 'all') {
    if (query.status === 'free') {
      whereParts.push('is_free_tier = 1');
    } else if (query.status === 'paid') {
      whereParts.push('is_free_tier = 0');
    } else {
      whereParts.push('status = ?');
      params.push(query.status);
    }
  }
  if (query.search && query.search.trim()) {
    const like = `%${query.search.trim()}%`;
    whereParts.push('(label LIKE ? OR api_key_masked LIKE ? OR model LIKE ? OR provider LIKE ?)');
    params.push(like, like, like, like);
  }

  const whereSql = whereParts.join(' AND ');

  const totalRow = db
    .prepare(`SELECT COUNT(*) as cnt FROM ai_api_keys WHERE ${whereSql}`)
    .get(...params) as { cnt: number };

  const keyRows = db
    .prepare(`
      SELECT * FROM ai_api_keys
      WHERE ${whereSql}
      ORDER BY priority ASC, created_at DESC
      LIMIT ? OFFSET ?
    `)
    .all(...params, pageSize, offset) as unknown as RawAiKeyRow[];

  const aggRow = db
    .prepare(`
      SELECT
        COUNT(*) as total_keys,
        SUM(CASE WHEN enabled = 1 AND status = 'active' THEN 1 ELSE 0 END) as active_keys,
        SUM(CASE WHEN status = 'cooldown' THEN 1 ELSE 0 END) as cooldown_keys,
        SUM(CASE WHEN status = 'exhausted' THEN 1 ELSE 0 END) as exhausted_keys,
        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error_keys,
        SUM(CASE WHEN enabled = 0 OR status = 'disabled' THEN 1 ELSE 0 END) as disabled_keys,
        SUM(CASE WHEN is_free_tier = 1 THEN 1 ELSE 0 END) as free_keys,
        SUM(CASE WHEN is_free_tier = 0 THEN 1 ELSE 0 END) as paid_keys,
        COALESCE(SUM(tokens_input_used), 0) as total_tokens_input,
        COALESCE(SUM(tokens_output_used), 0) as total_tokens_output,
        COALESCE(SUM(tokens_total_used), 0) as total_tokens_used,
        COALESCE(SUM(requests_total), 0) as total_requests,
        COALESCE(SUM(requests_failed), 0) as total_failed_requests,
        COALESCE(SUM(credit_limit_usd), 0) as total_credit_limit_usd,
        COALESCE(SUM(credit_used_usd), 0) as total_credit_used_usd,
        COALESCE(SUM(CASE WHEN credit_limit_usd > 0 THEN MAX(0, credit_limit_usd - credit_used_usd) ELSE 0 END), 0) as total_credit_remaining_usd,
        COALESCE(AVG(CASE WHEN last_latency_ms > 0 THEN last_latency_ms END), 0) as avg_latency_ms
      FROM ai_api_keys
      WHERE owner_id = ?
    `)
    .get(ownerId) as Record<string, number | null>;

  const providerRows = db
    .prepare(`
      SELECT
        provider,
        COUNT(*) as total_keys,
        SUM(CASE WHEN enabled = 1 AND status = 'active' THEN 1 ELSE 0 END) as active_keys,
        SUM(CASE WHEN status = 'exhausted' THEN 1 ELSE 0 END) as exhausted_keys,
        SUM(CASE WHEN status = 'cooldown' THEN 1 ELSE 0 END) as cooldown_keys,
        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error_keys,
        SUM(CASE WHEN enabled = 0 OR status = 'disabled' THEN 1 ELSE 0 END) as disabled_keys,
        SUM(CASE WHEN is_free_tier = 1 THEN 1 ELSE 0 END) as free_keys,
        SUM(CASE WHEN is_free_tier = 0 THEN 1 ELSE 0 END) as paid_keys,
        COALESCE(SUM(tokens_total_used), 0) as tokens_total_used,
        COALESCE(SUM(requests_total), 0) as requests_total,
        COALESCE(SUM(credit_limit_usd), 0) as credit_limit_usd,
        COALESCE(SUM(credit_used_usd), 0) as credit_used_usd,
        COALESCE(SUM(CASE WHEN credit_limit_usd > 0 THEN MAX(0, credit_limit_usd - credit_used_usd) ELSE 0 END), 0) as credit_remaining_usd,
        MAX(CASE WHEN is_free_tier = 1 AND credit_limit_usd <= 0 THEN 1 ELSE 0 END) as has_unlimited_free
      FROM ai_api_keys
      WHERE owner_id = ?
      GROUP BY provider
      ORDER BY total_keys DESC
    `)
    .all(ownerId) as unknown as Array<Record<string, string | number | null>>;

  const recentLogs = db
    .prepare(`
      SELECT id, key_id, key_label, provider, model, purpose, status,
             tokens_input, tokens_output, tokens_total, cost_usd, is_free_tier,
             latency_ms, error_message, created_at
      FROM ai_key_usage_logs
      WHERE owner_id = ?
      ORDER BY created_at DESC
      LIMIT 40
    `)
    .all(ownerId) as unknown as Array<Record<string, unknown>>;

  const settingsRow = db
    .prepare(`SELECT model, fast_mode, auto_failover, server_env_key_enabled, usd_to_bdt_rate FROM ai_provider_settings WHERE owner_id = ?`)
    .get(ownerId) as
    | { model?: string; fast_mode?: number; auto_failover?: number; server_env_key_enabled?: number; usd_to_bdt_rate?: number }
    | undefined;

  const providerBreakdown: AiKeyProviderBreakdown[] = providerRows.map((p) => ({
    provider: String(p.provider),
    total_keys: Number(p.total_keys || 0),
    active_keys: Number(p.active_keys || 0),
    exhausted_keys: Number(p.exhausted_keys || 0),
    cooldown_keys: Number(p.cooldown_keys || 0),
    error_keys: Number(p.error_keys || 0),
    disabled_keys: Number(p.disabled_keys || 0),
    free_keys: Number(p.free_keys || 0),
    paid_keys: Number(p.paid_keys || 0),
    tokens_total_used: Number(p.tokens_total_used || 0),
    requests_total: Number(p.requests_total || 0),
    credit_limit_usd: Number(Number(p.credit_limit_usd || 0).toFixed(4)),
    credit_used_usd: Number(Number(p.credit_used_usd || 0).toFixed(6)),
    credit_remaining_usd: Number(Number(p.credit_remaining_usd || 0).toFixed(4)),
    has_unlimited_free: Number(p.has_unlimited_free || 0) === 1,
  }));

  return {
    keys: keyRows.map(mapRawKeyToRecord),
    pagination: {
      page,
      pageSize,
      total: Number(totalRow?.cnt || 0),
      totalPages: Math.max(1, Math.ceil(Number(totalRow?.cnt || 0) / pageSize)),
    },
    summary: {
      total_keys: Number(aggRow?.total_keys || 0),
      active_keys: Number(aggRow?.active_keys || 0),
      cooldown_keys: Number(aggRow?.cooldown_keys || 0),
      exhausted_keys: Number(aggRow?.exhausted_keys || 0),
      error_keys: Number(aggRow?.error_keys || 0),
      disabled_keys: Number(aggRow?.disabled_keys || 0),
      free_keys: Number(aggRow?.free_keys || 0),
      paid_keys: Number(aggRow?.paid_keys || 0),
      total_tokens_input: Number(aggRow?.total_tokens_input || 0),
      total_tokens_output: Number(aggRow?.total_tokens_output || 0),
      total_tokens_used: Number(aggRow?.total_tokens_used || 0),
      total_requests: Number(aggRow?.total_requests || 0),
      total_failed_requests: Number(aggRow?.total_failed_requests || 0),
      total_credit_limit_usd: Number(Number(aggRow?.total_credit_limit_usd || 0).toFixed(4)),
      total_credit_used_usd: Number(Number(aggRow?.total_credit_used_usd || 0).toFixed(6)),
      total_credit_remaining_usd: Number(Number(aggRow?.total_credit_remaining_usd || 0).toFixed(4)),
      avg_latency_ms: Math.round(Number(aggRow?.avg_latency_ms || 0)),
      server_env_key_configured: Boolean(getEnvGeminiKey()),
      server_env_key_enabled: settingsRow?.server_env_key_enabled !== 0,
      fast_mode: settingsRow?.fast_mode !== 0,
      auto_failover: settingsRow?.auto_failover !== 0,
      usd_to_bdt_rate: Number(settingsRow?.usd_to_bdt_rate || 120),
      default_model: settingsRow?.model || 'gemini-3.5-flash-lite',
    },
    providerBreakdown,
    recentLogs: recentLogs.map((l) => ({
      ...(l as unknown as AiKeyUsageLog),
      is_free_tier: l.is_free_tier === 1,
    })),
  };
}

export function createAiPoolKey(
  db: DatabaseSync,
  ownerId: string,
  input: {
    label: string;
    provider: AiKeyProvider;
    model?: string;
    base_url?: string | null;
    api_key: string;
    is_free_tier?: boolean;
    credit_limit_usd?: number;
    credit_limit_tokens?: number;
    input_price_per_1m?: number;
    output_price_per_1m?: number;
    priority?: number;
    enabled?: boolean;
  }
): AiKeyRecord {
  const preset = AI_PROVIDER_PRESETS[input.provider] || AI_PROVIDER_PRESETS.custom;
  const id = `aikey_${generateToken(8)}`;
  const rawKey = input.api_key.trim();
  const masked = maskSecretApiKey(rawKey);
  const encrypted = encryptSecret(rawKey);
  const isFree = input.is_free_tier ?? preset.defaultFreeTier;
  const model = (input.model || preset.defaultModel).trim();
  const baseUrl = input.base_url !== undefined ? input.base_url?.trim() || null : preset.baseUrl;
  const inputPrice = isFree ? 0 : (input.input_price_per_1m ?? preset.defaultInputPricePer1m);
  const outputPrice = isFree ? 0 : (input.output_price_per_1m ?? preset.defaultOutputPricePer1m);

  db.prepare(`
    INSERT INTO ai_api_keys (
      id, owner_id, label, provider, model, base_url, api_key_encrypted, api_key_masked,
      is_free_tier, credit_limit_usd, credit_limit_tokens, input_price_per_1m, output_price_per_1m,
      priority, enabled, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    ownerId,
    input.label.trim().slice(0, 120),
    input.provider,
    model,
    baseUrl,
    encrypted,
    masked,
    isFree ? 1 : 0,
    Math.max(0, Number(input.credit_limit_usd || 0)),
    Math.max(0, Math.floor(Number(input.credit_limit_tokens || 0))),
    Math.max(0, Number(inputPrice || 0)),
    Math.max(0, Number(outputPrice || 0)),
    Math.max(1, Math.floor(Number(input.priority || 100))),
    input.enabled === false ? 0 : 1,
    input.enabled === false ? 'disabled' : 'active'
  );

  const created = db.prepare(`SELECT * FROM ai_api_keys WHERE id = ? AND owner_id = ?`).get(id, ownerId) as unknown as RawAiKeyRow;
  return mapRawKeyToRecord(created);
}
