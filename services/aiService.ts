import { GoogleGenAI } from '@google/genai';
import type { DatabaseSync } from 'node:sqlite';

let sharedClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!sharedClient) {
    sharedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return sharedClient;
}

export async function testAiProviderConnection(db: DatabaseSync, ownerId: string): Promise<{ ok: boolean; message: string; model: string }> {
  const settings = db
    .prepare(`SELECT model FROM ai_provider_settings WHERE owner_id = ?`)
    .get(ownerId) as { model: string } | undefined;
  const model = settings?.model || 'gemini-4-hydrogen';

  const client = getGeminiClient();
  if (!client) {
    db.prepare(`
      UPDATE ai_provider_settings
      SET last_test_status = 'missing_key', last_test_at = datetime('now'), updated_at = datetime('now')
      WHERE owner_id = ?
    `).run(ownerId);
    return {
      ok: false,
      model,
      message: 'External AI provider key is not configured in server secrets. Deterministic local rule mode remains active.',
    };
  }

  try {
    const interaction = await client.interactions.create({
      model,
      input: 'Reply with OK to verify connectivity.',
      generation_config: { thinking_level: 'low' },
      store: false,
    });
    const text = interaction.output_text?.trim() || 'OK';
    db.prepare(`
      UPDATE ai_provider_settings
      SET usage_requests = usage_requests + 1, last_test_status = 'connected', last_test_at = datetime('now'), updated_at = datetime('now')
      WHERE owner_id = ?
    `).run(ownerId);
    return { ok: true, model, message: `Verified (${text.slice(0, 40)})` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Connection failed';
    db.prepare(`
      UPDATE ai_provider_settings
      SET last_test_status = 'error', last_test_at = datetime('now'), updated_at = datetime('now')
      WHERE owner_id = ?
    `).run(ownerId);
    return { ok: false, model, message: msg };
  }
}

export async function runAssistantReasoning(
  db: DatabaseSync,
  ownerId: string,
  prompt: string,
  contextSummary: string
): Promise<{ reply: string; usedExternalAi: boolean; requiresConfirmation: boolean; suggestedAction?: string }> {
  const settings = db
    .prepare(`SELECT enabled, model FROM ai_provider_settings WHERE owner_id = ?`)
    .get(ownerId) as { enabled: number; model: string } | undefined;

  const client = getGeminiClient();
  const useExternal = Boolean(settings?.enabled === 1 && client);

  if (!useExternal || !client) {
    // Deterministic rule-based assistant when external AI provider is disabled
    const lower = prompt.toLowerCase();
    if (lower.includes('task') || lower.includes('pending')) {
      return {
        reply: `Deterministic Assistant (External AI Disabled): ${contextSummary} Please review pending tasks in Task Center before approving execution.`,
        usedExternalAi: false,
        requiresConfirmation: false,
        suggestedAction: 'open_task_center',
      };
    }
    if (lower.includes('train') || lower.includes('record')) {
      return {
        reply: 'Deterministic Assistant: Ready to record structured training events. Tap Start Live Training to capture screen state, actions, and voice notes into a Draft Workflow.',
        usedExternalAi: false,
        requiresConfirmation: true,
        suggestedAction: 'start_training',
      };
    }
    if (lower.includes('permission') || lower.includes('policy') || lower.includes('stop')) {
      return {
        reply: 'Deterministic Assistant: All automation steps are gated by Permission Center policies (Allow / Confirm / Block) and Emergency Stop.',
        usedExternalAi: false,
        requiresConfirmation: false,
        suggestedAction: 'open_permissions',
      };
    }
    return {
      reply: `External AI provider is currently disabled. I cannot interpret open-ended instructions without your review—please specify a supported command (Task Status, Open Workspace, Start Training, or Permission Policy) or enable the AI Provider in Settings. Context: ${contextSummary}`,
      usedExternalAi: false,
      requiresConfirmation: true,
    };
  }

  try {
    const interaction = await client.interactions.create({
      model: settings?.model || 'gemini-4-hydrogen',
      system_instruction:
        'You are the supervised AI Automation Platform assistant. Never claim to execute blocked actions or bypass platform security. Keep responses concise (2-4 sentences), actionable, and remind the owner when confirmation is required.',
      input: `Platform Context:\n${contextSummary}\n\nOwner Instruction:\n${prompt}`,
      generation_config: { thinking_level: 'low' },
      store: false,
    });

    db.prepare(`
      UPDATE ai_provider_settings
      SET usage_requests = usage_requests + 1, usage_tokens = usage_tokens + 250, updated_at = datetime('now')
      WHERE owner_id = ?
    `).run(ownerId);

    return {
      reply: interaction.output_text?.trim() || 'Instruction analyzed. Please confirm the next action.',
      usedExternalAi: true,
      requiresConfirmation: true,
    };
  } catch (err) {
    return {
      reply: `AI Provider error: ${err instanceof Error ? err.message : 'Request failed'}. Falling back to supervised manual confirmation.`,
      usedExternalAi: false,
      requiresConfirmation: true,
    };
  }
}
