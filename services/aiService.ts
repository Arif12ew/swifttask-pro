import { GoogleGenAI } from '@google/genai';
import type { DatabaseSync } from 'node:sqlite';
import { generateToken } from '../server/crypto.ts';

let sharedClient: GoogleGenAI | null = null;

export interface AssistantMemoryRecord {
  id: string;
  trigger_phrase: string;
  instruction_text: string;
  linked_workflow_id: string | null;
  source: string;
  usage_count: number;
  created_at: string;
  updated_at: string;
}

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

function normalizeModel(model?: string | null): string {
  if (model === 'gemini-3.5-flash-lite') return 'gemini-3.5-flash-lite';
  return 'gemini-4-hydrogen';
}

export function listAssistantMemories(db: DatabaseSync, ownerId: string): AssistantMemoryRecord[] {
  return db
    .prepare(`
      SELECT id, trigger_phrase, instruction_text, linked_workflow_id, source, usage_count, created_at, updated_at
      FROM assistant_memories
      WHERE owner_id = ?
      ORDER BY updated_at DESC, created_at DESC
      LIMIT 100
    `)
    .all(ownerId) as unknown as AssistantMemoryRecord[];
}

export function saveAssistantMemory(
  db: DatabaseSync,
  ownerId: string,
  input: {
    trigger_phrase: string;
    instruction_text: string;
    linked_workflow_id?: string | null;
    source?: string;
  }
): AssistantMemoryRecord {
  const id = `mem_${generateToken(8)}`;
  const triggerPhrase = input.trigger_phrase.trim().slice(0, 180);
  const instructionText = input.instruction_text.trim().slice(0, 1500);
  const source = input.source || 'chat_taught';
  const linkedWorkflowId = input.linked_workflow_id || null;

  db.prepare(`
    INSERT INTO assistant_memories (id, owner_id, trigger_phrase, instruction_text, linked_workflow_id, source, usage_count)
    VALUES (?, ?, ?, ?, ?, ?, 0)
  `).run(id, ownerId, triggerPhrase, instructionText, linkedWorkflowId, source);

  return db
    .prepare(`
      SELECT id, trigger_phrase, instruction_text, linked_workflow_id, source, usage_count, created_at, updated_at
      FROM assistant_memories
      WHERE id = ? AND owner_id = ?
    `)
    .get(id, ownerId) as unknown as AssistantMemoryRecord;
}

function tokenizeText(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function extractTeachingRule(prompt: string): { triggerPhrase: string; instructionText: string; isBengali: boolean } | null {
  const trimmed = prompt.trim();
  const lower = trimmed.toLowerCase();
  const hasBengali = /[\u0980-\u09FF]/.test(trimmed);

  const prefixes = [
    'remember that ',
    'remember: ',
    'remember ',
    'learn that ',
    'learn: ',
    'learn ',
    'save rule: ',
    'save rule ',
    'teach: ',
    'teach ',
    'মনে রাখো:',
    'মনে রাখো ',
    'মনে রাখবে ',
    'শিখে রাখো:',
    'শিখে রাখো ',
    'শিখো ',
    'নিয়ম সেভ করো ',
    'সেভ করো ',
  ];

  let body = '';
  for (const p of prefixes) {
    if (lower.startsWith(p)) {
      body = trimmed.slice(p.length).trim();
      break;
    }
  }

  if (!body) {
    const enWhen = trimmed.match(/^when\s+(.+?)\s+(?:then|do|run)\s+(.+)$/i);
    if (enWhen) {
      return {
        triggerPhrase: enWhen[1].trim(),
        instructionText: enWhen[2].trim(),
        isBengali: hasBengali,
      };
    }
    const bnWhen = trimmed.match(/^যখন\s+(.+?)\s+(?:তখন|করবে)\s+(.+)$/);
    if (bnWhen) {
      return {
        triggerPhrase: bnWhen[1].trim(),
        instructionText: bnWhen[2].trim(),
        isBengali: true,
      };
    }
    return null;
  }

  const arrowParts = body.split(/->|=>|:/);
  if (arrowParts.length >= 2 && arrowParts[0].trim().length >= 2) {
    return {
      triggerPhrase: arrowParts[0].trim().slice(0, 120),
      instructionText: arrowParts.slice(1).join(':').trim(),
      isBengali: hasBengali,
    };
  }

  const words = body.split(/\s+/);
  const triggerPhrase = words.slice(0, Math.min(5, words.length)).join(' ');
  return {
    triggerPhrase,
    instructionText: body,
    isBengali: hasBengali,
  };
}

function findBestMemoryAndWorkflow(
  db: DatabaseSync,
  ownerId: string,
  prompt: string
): {
  matchedMemory: AssistantMemoryRecord | null;
  matchedWorkflow: { id: string; name: string; target_app: string; status: string; action_count: number } | null;
} {
  const tokens = tokenizeText(prompt);
  if (tokens.length === 0) return { matchedMemory: null, matchedWorkflow: null };

  const memories = listAssistantMemories(db, ownerId);
  let bestMem: AssistantMemoryRecord | null = null;
  let bestMemScore = 0;

  for (const m of memories) {
    const hay = `${m.trigger_phrase} ${m.instruction_text}`.toLowerCase();
    let hits = 0;
    for (const t of tokens) {
      if (hay.includes(t)) hits += 1;
    }
    if (hits > bestMemScore && hits >= 1) {
      bestMemScore = hits;
      bestMem = m;
    }
  }

  if (bestMem) {
    db.prepare(`UPDATE assistant_memories SET usage_count = usage_count + 1, updated_at = datetime('now') WHERE id = ?`).run(
      bestMem.id
    );
  }

  const workflows = db
    .prepare(`SELECT id, name, target_app, status, action_count FROM training_workflows WHERE owner_id = ? ORDER BY updated_at DESC`)
    .all(ownerId) as Array<{ id: string; name: string; target_app: string; status: string; action_count: number }>;

  let bestWf: (typeof workflows)[number] | null = null;
  let bestWfScore = 0;
  for (const w of workflows) {
    const hay = `${w.name} ${w.target_app}`.toLowerCase();
    let hits = 0;
    for (const t of tokens) {
      if (hay.includes(t)) hits += 1;
    }
    if (hits > bestWfScore && hits >= 1) {
      bestWfScore = hits;
      bestWf = w;
    }
  }

  return { matchedMemory: bestMem, matchedWorkflow: bestWf };
}

export async function testAiProviderConnection(db: DatabaseSync, ownerId: string): Promise<{ ok: boolean; message: string; model: string }> {
  const settings = db
    .prepare(`SELECT model FROM ai_provider_settings WHERE owner_id = ?`)
    .get(ownerId) as { model: string } | undefined;
  const model = normalizeModel(settings?.model);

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
      message: 'GEMINI_API_KEY is not set in Server Secrets. Local Assistant Mind, Voice Training, and Phone Screen Observer remain 100% active without an API key.',
    };
  }

  try {
    const interaction = await client.interactions.create({
      model,
      input: 'Reply with OK to verify training-only tutor connectivity.',
      generation_config: { thinking_level: 'low' },
      store: false,
    });
    const text = interaction.output_text?.trim() || 'OK';
    db.prepare(`
      UPDATE ai_provider_settings
      SET usage_requests = usage_requests + 1, last_test_status = 'connected', last_test_at = datetime('now'), updated_at = datetime('now')
      WHERE owner_id = ?
    `).run(ownerId);
    return { ok: true, model, message: `Connected (Training-Only Tutor Verified: ${text.slice(0, 40)})` };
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

/**
 * Interactive two-way Training Tutor ("তুমি কি বুঝতে পেরেছ?").
 * Strictly isolated to Live Training & Teaching Q&A — NEVER accesses or blocks external automation tasks, providers, or execution!
 */
export async function runTrainingTutorComprehension(
  db: DatabaseSync,
  ownerId: string,
  input: {
    sessionName: string;
    targetApp: string;
    targetPlatform: string;
    events: Array<{
      seq: number;
      spoken_instruction: string | null;
      screen_state: string;
      action_type: string;
      element_selector: string | null;
    }>;
    question?: string;
    screenContext?: string;
    preferredLang?: 'bn-BD' | 'en-US';
  }
): Promise<{
  understood: boolean;
  reply: string;
  followUpQuestions: string[];
  usedExternalAi: boolean;
  scope: 'training_only';
}> {
  const isBengali =
    input.preferredLang === 'bn-BD' ||
    /[\u0980-\u09FF]/.test(`${input.question || ''} ${input.events.map((e) => e.spoken_instruction || '').join(' ')}`);

  const events = input.events;
  const hasNavigationOrScreen = events.some(
    (e) => e.action_type === 'navigation' || e.screen_state.toLowerCase().includes('home') || e.screen_state.length > 0
  );
  const hasInteractiveAction = events.some((e) =>
    ['element_recognition', 'search', 'text_entry', 'scroll', 'completion_verification'].includes(e.action_type)
  );
  const hasVerificationOrMultiple =
    events.length >= 2 ||
    events.some((e) => e.action_type === 'completion_verification' || Boolean(e.spoken_instruction?.trim()));

  const qLower = (input.question || '').toLowerCase();
  const qRaw = input.question || '';
  if (
    qLower.includes('hear me') ||
    qLower.includes('listening') ||
    qRaw.includes('শুনতে পাচ্ছ') ||
    qRaw.includes('শুনতে পারছ') ||
    qRaw.includes('কথা শুনছ')
  ) {
    return {
      understood: true,
      reply: isBengali
        ? `হ্যাঁ, আমি আপনার কথা স্পষ্ট শুনতে পাচ্ছি! ${
            events.length > 0
              ? `ইতোমধ্যে "${input.sessionName}"-এর ${events.length}টি ধাপ পেয়েছি।`
              : `এখন ফোনের হোম স্ক্রিন বা অ্যাপ থেকে কাজের ধাপ দেখান ও বলুন।`
          }`
        : `Yes, I can hear you clearly! ${
            events.length > 0
              ? `I already recorded ${events.length} step(s) for "${input.sessionName}".`
              : `Show or tell me the first step from your phone Home screen or app.`
          }`,
      followUpQuestions: [],
      usedExternalAi: false,
      scope: 'training_only',
    };
  }

  // Check if user is asking for external automation bypass or if there are missing details
  if (events.length === 0) {
    const q1 = isBengali
      ? 'আপনি ফোনের হোম স্ক্রিন বা টার্গেট অ্যাপ খুলে অন্তত প্রথম ধাপটি স্ক্রিনে দেখান এবং ভয়েসে বলুন।'
      : 'Please show the first step from your phone Home screen or target app and speak or enter the instruction.';
    return {
      understood: false,
      reply: isBengali
        ? `না, আমি এখনো "${input.sessionName}"-এর কোনো স্ক্রিন ধাপ পাইনি। ${q1}`
        : `Not yet — I haven't observed any screen steps for "${input.sessionName}". ${q1}`,
      followUpQuestions: [q1],
      usedExternalAi: false,
      scope: 'training_only',
    };
  }

  const missingDetails: string[] = [];
  if (!hasNavigationOrScreen) {
    missingDetails.push(
      isBengali ? 'কোন স্ক্রিন বা অ্যাপ থেকে কাজটি শুরু হবে (যেমন ফোনের হোম স্ক্রিন নাকি সরাসরি অ্যাপ)?' : 'Which screen or app starts this task (Phone Home screen or inside the app)?'
    );
  }
  if (!hasInteractiveAction) {
    missingDetails.push(
      isBengali ? 'স্ক্রিন ওপেন করার পর কোন বাটন বা অপশনে ক্লিক/সার্চ/স্ক্রল করতে হবে?' : 'After opening the screen, which button or element should be tapped, searched, or scrolled?'
    );
  }
  if (events.length < 2 && !hasVerificationOrMultiple) {
    missingDetails.push(
      isBengali ? 'কাজটি সম্পূর্ণ হয়েছে সেটা কীভাবে চেক করবো?' : 'How should I verify that the task finished successfully?'
    );
  }

  // Optional Training-Only Gemini AI comprehension (strictly sandboxed to training evaluation only)
  const settings = db
    .prepare(`SELECT enabled, model FROM ai_provider_settings WHERE owner_id = ?`)
    .get(ownerId) as { enabled: number; model: string } | undefined;
  const client = getGeminiClient();

  if (settings?.enabled === 1 && client) {
    try {
      const stepsSummary = events
        .map(
          (e) =>
            `#${e.seq} [${e.action_type}] screen="${e.screen_state}" selector="${e.element_selector || ''}" spoken="${
              e.spoken_instruction || ''
            }"`
        )
        .join('\n');

      const interaction = await client.interactions.create({
        model: normalizeModel(settings.model),
        system_instruction:
          'You are a Training-Only AI Tutor. You ONLY help verify whether a human-taught phone or browser workflow is clear. You have ZERO access to automated task execution, providers, or accounts outside this training chat. If the user asks "তুমি কি বুঝতে পেরেছ?" / "Did you understand?" and steps are clear, start with "হ্যাঁ, আমি বুঝতে পেরেছি..." (or "Yes, I understood...") and briefly summarize what you learned. If anything critical is ambiguous or missing, honestly say what is unclear and ask 1-2 short clarifying questions in the owner language (Bengali or English). Keep replies concise (2-4 sentences) suitable for voice readout.',
        input: `Target App/Scope: ${input.targetApp} (${input.targetPlatform})\nWorkflow: ${input.sessionName}\nLive Screen Context: ${
          input.screenContext || 'Not provided'
        }\nObserved Steps:\n${stepsSummary}\n\nUser Question/Note: ${
          input.question || (isBengali ? 'তুমি কি কাজটি বুঝতে পেরেছ?' : 'Did you understand the workflow?')
        }`,
        generation_config: { thinking_level: 'low' },
        store: false,
      });

      db.prepare(`
        UPDATE ai_provider_settings
        SET usage_requests = usage_requests + 1, usage_tokens = usage_tokens + 250, updated_at = datetime('now')
        WHERE owner_id = ?
      `).run(ownerId);

      const text = interaction.output_text?.trim() || '';
      const hasQuestionMark = text.includes('?') || text.includes('？');
      const looksNegative =
        text.toLowerCase().startsWith('no') ||
        text.startsWith('না') ||
        missingDetails.length > 0 && hasQuestionMark;

      return {
        understood: !looksNegative && missingDetails.length === 0,
        reply: text || (isBengali ? 'হ্যাঁ, আমি ধাপগুলো বুঝতে পেরেছি।' : 'Yes, I understood the steps.'),
        followUpQuestions: looksNegative || hasQuestionMark ? missingDetails : [],
        usedExternalAi: true,
        scope: 'training_only',
      };
    } catch {
      // Fall through cleanly to deterministic Zero-Key Tutor (never blocks training!)
    }
  }

  // Deterministic Zero-API-Key Two-Way Comprehension
  if (missingDetails.length > 0) {
    return {
      understood: false,
      reply: isBengali
        ? `আমি ${events.length}টি ধাপ দেখেছি (${input.targetApp}), তবে নিশ্চিত হওয়ার জন্য আমার একটি ছোট প্রশ্ন আছে: ${missingDetails[0]}`
        : `I captured ${events.length} step(s) for ${input.targetApp}, but I have a quick question before saving: ${missingDetails[0]}`,
      followUpQuestions: missingDetails,
      usedExternalAi: false,
      scope: 'training_only',
    };
  }

  const spokenSummary = events
    .map((e) => e.spoken_instruction || `${e.action_type} on ${e.screen_state}`)
    .slice(0, 4)
    .join(' -> ');

  return {
    understood: true,
    reply: isBengali
      ? `হ্যাঁ, আমি পুরো কাজটি বুঝতে পেরেছি! "${input.sessionName}" (${input.targetApp})-এর জন্য ${events.length}টি ধাপ শিখেছি: ${spokenSummary}। আপনি চাইলে এখন Finish & Compile চাপলে এটি সেভ হয়ে যাবে।`
      : `Yes, I understood! For "${input.sessionName}" (${input.targetApp}), I learned ${events.length} step(s): ${spokenSummary}. Tap Finish & Compile when ready to save.`,
    followUpQuestions: [],
    usedExternalAi: false,
    scope: 'training_only',
  };
}

export async function runAssistantReasoning(
  db: DatabaseSync,
  ownerId: string,
  prompt: string,
  contextSummary: string
): Promise<{
  reply: string;
  usedExternalAi: boolean;
  requiresConfirmation: boolean;
  aiScope: 'training_only';
  suggestedAction?: string;
  savedMemory?: AssistantMemoryRecord;
  matchedMemory?: AssistantMemoryRecord | null;
  matchedWorkflow?: { id: string; name: string; target_app: string; status: string; action_count: number } | null;
}> {
  const isBengali = /[\u0980-\u09FF]/.test(prompt);
  const lower = prompt.toLowerCase();

  // 1. Teach / Remember directly into persistent Assistant Mind (Zero AI API Key needed)
  const teaching = extractTeachingRule(prompt);
  if (teaching) {
    const savedMemory = saveAssistantMemory(db, ownerId, {
      trigger_phrase: teaching.triggerPhrase,
      instruction_text: teaching.instructionText,
      source: 'chat_taught',
    });
    return {
      reply: teaching.isBengali
        ? `হ্যাঁ, আমি বুঝতে পেরেছি এবং আমার মাইন্ডে স্থায়ীভাবে সেভ করেছি — ট্রিগার: "${savedMemory.trigger_phrase}" -> নির্দেশনা: "${savedMemory.instruction_text}"।`
        : `Yes, I understood and saved this permanently to Assistant Mind — Trigger: "${savedMemory.trigger_phrase}" -> Rule: "${savedMemory.instruction_text}".`,
      usedExternalAi: false,
      requiresConfirmation: false,
      aiScope: 'training_only',
      savedMemory,
      suggestedAction: 'open_assistant',
    };
  }

  // 2. Inspect Assistant Mind memories
  if (
    lower.includes('what do you remember') ||
    lower.includes('show memory') ||
    lower.includes('list memory') ||
    lower.includes('my rules') ||
    lower.includes('মনে রেখেছো') ||
    lower.includes('কি শিখেছো') ||
    lower.includes('মেমোরি')
  ) {
    const memories = listAssistantMemories(db, ownerId);
    if (memories.length === 0) {
      return {
        reply: isBengali
          ? 'এখনো আমার মাইন্ডে কোনো নিয়ম বা ভয়েস ট্রেনিং সেভ করা হয়নি। "মনে রাখো..." বলে অথবা Training Center-এ ফোনের স্ক্রিন দেখিয়ে শেখান।'
          : 'Assistant Mind currently has 0 saved rules. Teach me using "Remember: ..." or show me steps in Training Center.',
        usedExternalAi: false,
        requiresConfirmation: false,
        aiScope: 'training_only',
        suggestedAction: 'start_training',
      };
    }
    const preview = memories
      .slice(0, 5)
      .map((m, idx) => `${idx + 1}. [${m.trigger_phrase}] -> ${m.instruction_text}`)
      .join(' | ');
    return {
      reply: isBengali
        ? `হ্যাঁ, আমার মাইন্ডে ${memories.length}টি কাজ ও নিয়ম সেভ আছে: ${preview}`
        : `Assistant Mind has ${memories.length} saved rule(s): ${preview}`,
      usedExternalAi: false,
      requiresConfirmation: false,
      aiScope: 'training_only',
      suggestedAction: 'open_assistant',
    };
  }

  // Direct audio/hearing readiness check ("তুমি কি আমার কথা শুনতে পাচ্ছ?" / "Can you hear me?")
  if (
    lower.includes('hear me') ||
    lower.includes('are you listening') ||
    prompt.includes('শুনতে পাচ্ছ') ||
    prompt.includes('শুনতে পারছ') ||
    prompt.includes('কথা শুনছ') ||
    lower === 'hello' ||
    lower === 'hi' ||
    prompt === 'হ্যালো' ||
    prompt === 'হাই'
  ) {
    return {
      reply: isBengali
        ? 'হ্যাঁ, আমি আপনার কথা স্পষ্ট শুনতে পাচ্ছি এবং উত্তর দিতে প্রস্তুত! আপনি এখন ট্রেনিংয়ের ধাপ বা যেকোনো প্রশ্ন বলতে পারেন।'
        : 'Yes, I can hear you clearly and I am ready to reply! Tell me your workflow steps or ask any question.',
      usedExternalAi: false,
      requiresConfirmation: false,
      aiScope: 'training_only',
      suggestedAction: 'start_training',
    };
  }

  // Match against existing memories & trained workflows
  const { matchedMemory, matchedWorkflow } = findBestMemoryAndWorkflow(db, ownerId, prompt);

  // Check if user is asking "Did you understand?" in chat directly
  if (
    lower.includes('did you understand') ||
    lower.includes('do you understand') ||
    lower.includes('বুঝতে পেরেছ') ||
    lower.includes('বুঝেছ')
  ) {
    if (matchedMemory) {
      return {
        reply: isBengali
          ? `হ্যাঁ, আমি বুঝতে পেরেছি: "${matchedMemory.trigger_phrase}"-এর জন্য আপনার নিয়ম হলো "${matchedMemory.instruction_text}"। কোনো পরিবর্তন লাগলে বলুন।`
          : `Yes, I understood: for "${matchedMemory.trigger_phrase}", your rule is "${matchedMemory.instruction_text}".`,
        usedExternalAi: false,
        requiresConfirmation: false,
        aiScope: 'training_only',
        matchedMemory,
      };
    }
    const latestMem = listAssistantMemories(db, ownerId)[0];
    if (latestMem) {
      return {
        reply: isBengali
          ? `হ্যাঁ, সর্বশেষ শেখানো কাজ "${latestMem.trigger_phrase}" বুঝতে পেরেছি: ${latestMem.instruction_text}। কোথাও কোনো বাড়তি শর্ত থাকলে আমাকে বলুন।`
          : `Yes, I understood your latest trained rule "${latestMem.trigger_phrase}": ${latestMem.instruction_text}. Let me know if you want to refine any step.`,
        usedExternalAi: false,
        requiresConfirmation: false,
        aiScope: 'training_only',
        matchedMemory: latestMem,
      };
    }
    return {
      reply: isBengali
        ? 'আপনি এখনো কোনো নির্দিষ্ট কাজ দেখাননি। ফোনের স্ক্রিন বা Training Center থেকে ধাপ দেখিয়ে বলুন, না বুঝলে আমি প্রশ্ন করবো।'
        : 'Could you share or record the first step in Training Center? Once I see it, I will confirm or ask clarifying questions.',
      usedExternalAi: false,
      requiresConfirmation: false,
      aiScope: 'training_only',
      suggestedAction: 'start_training',
    };
  }

  const settings = db
    .prepare(`SELECT enabled, model, training_only_isolation FROM ai_provider_settings WHERE owner_id = ?`)
    .get(ownerId) as { enabled: number; model: string; training_only_isolation: number } | undefined;

  const client = getGeminiClient();
  const useExternal = Boolean(settings?.enabled === 1 && client);

  if (useExternal && client) {
    try {
      const memories = listAssistantMemories(db, ownerId).slice(0, 12);
      const memoryBlock = memories.length
        ? memories.map((m) => `- [${m.trigger_phrase}] => ${m.instruction_text}`).join('\n')
        : 'None yet.';
      const workflows = db
        .prepare(`SELECT name, target_app, status, action_count FROM training_workflows WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 8`)
        .all(ownerId) as Array<{ name: string; target_app: string; status: string; action_count: number }>;
      const workflowBlock = workflows.length
        ? workflows.map((w) => `- ${w.name} (${w.target_app}, ${w.status}, ${w.action_count} steps)`).join('\n')
        : 'None yet.';

      const interaction = await client.interactions.create({
        model: normalizeModel(settings?.model),
        system_instruction:
          'You are the Training-Only & Manual Q&A Voice Assistant. You help teach workflows (from Phone Home screen, YouTube, or any app), verify understanding by saying "Yes, I understood" or asking concise clarifying questions, and answer manual owner questions for voice playback. You have ZERO access to automated task execution, providers, or permissions outside training—never block automation or claim to bypass Permission Center. Reply in the owner language (Bengali or English) in 2-3 clear spoken-friendly sentences.',
        input: `Training Context Summary:\n${contextSummary}\n\nSaved Assistant Mind Rules:\n${memoryBlock}\n\nTrained Workflows:\n${workflowBlock}\n\nOwner Question / Instruction:\n${prompt}`,
        generation_config: { thinking_level: 'low' },
        store: false,
      });

      db.prepare(`
        UPDATE ai_provider_settings
        SET usage_requests = usage_requests + 1, usage_tokens = usage_tokens + 250, updated_at = datetime('now')
        WHERE owner_id = ?
      `).run(ownerId);

      return {
        reply: interaction.output_text?.trim() || 'Instruction analyzed.',
        usedExternalAi: true,
        requiresConfirmation: true,
        aiScope: 'training_only',
        matchedMemory,
        matchedWorkflow,
      };
    } catch (err) {
      return {
        reply: isBengali
          ? `ট্রেনিং AI উত্তর দিতে পারেনি (${err instanceof Error ? err.message : 'error'}), তবে আপনার অটোমেশন সম্পূর্ণ নিরাপদ ও সচল আছে।`
          : `Training AI unavailable (${err instanceof Error ? err.message : 'error'}); falling back to Local Assistant Mind without affecting any automation.`,
        usedExternalAi: false,
        requiresConfirmation: true,
        aiScope: 'training_only',
        matchedMemory,
        matchedWorkflow,
      };
    }
  }

  // 3. Zero-API-Key Local Assistant Mind recall & intent routing
  if (matchedMemory) {
    return {
      reply: isBengali
        ? `লোকাল মাইন্ড থেকে বলছি ("${matchedMemory.trigger_phrase}"): ${matchedMemory.instruction_text}।`
        : `From Assistant Mind ("${matchedMemory.trigger_phrase}"): ${matchedMemory.instruction_text}.`,
      usedExternalAi: false,
      requiresConfirmation: true,
      aiScope: 'training_only',
      matchedMemory,
      matchedWorkflow,
      suggestedAction: matchedWorkflow ? 'start_training' : 'open_assistant',
    };
  }

  if (matchedWorkflow) {
    return {
      reply: isBengali
        ? `ট্রেইন করা ওয়ার্কফ্লো পাওয়া গেছে: "${matchedWorkflow.name}" (${matchedWorkflow.target_app}, ${matchedWorkflow.action_count} ধাপ, স্ট্যাটাস: ${matchedWorkflow.status})।`
        : `Matched trained workflow "${matchedWorkflow.name}" (${matchedWorkflow.target_app}, ${matchedWorkflow.action_count} steps, status: ${matchedWorkflow.status}).`,
      usedExternalAi: false,
      requiresConfirmation: true,
      aiScope: 'training_only',
      matchedWorkflow,
      suggestedAction: 'start_training',
    };
  }

  if (lower.includes('task') || lower.includes('pending') || prompt.includes('টাস্ক')) {
    return {
      reply: isBengali
        ? `বর্তমান অবস্থা: ${contextSummary} Task Center থেকে পেন্ডিং টাস্ক দেখতে ও অনুমোদন করতে পারেন।`
        : `Current workspace summary: ${contextSummary} Review and manage tasks in Task Center.`,
      usedExternalAi: false,
      requiresConfirmation: false,
      aiScope: 'training_only',
      suggestedAction: 'open_task_center',
    };
  }
  if (lower.includes('train') || lower.includes('record') || lower.includes('voice') || prompt.includes('ট্রেনিং') || prompt.includes('ভয়েস') || prompt.includes('স্ক্রিন') || prompt.includes('ফোন')) {
    return {
      reply: isBengali
        ? 'আপনি ফোনের হোম স্ক্রিন, ইউটিউব বা যেকোনো অ্যাপ থেকেই লাইভ ট্রেনিং দিতে পারবেন। Training Center-এ গিয়ে কাজ দেখান এবং "তুমি কি বুঝতে পেরেছ?" জিজ্ঞাসা করুন।'
        : 'You can train directly from your Phone Home screen, YouTube, or any app inside Training Center and test understanding anytime.',
      usedExternalAi: false,
      requiresConfirmation: true,
      aiScope: 'training_only',
      suggestedAction: 'start_training',
    };
  }
  if (lower.includes('provider') || lower.includes('api') || prompt.includes('প্রোভাইডার') || prompt.includes('এপিআই')) {
    return {
      reply: isBengali
        ? 'আপনার AI API Key কেবল ট্রেনিং-এর মধ্যে সীমাবদ্ধ থাকবে এবং অটোমেশনে কোনো বাধা দিবে না। আর টাস্ক প্রোভাইডার API দেখতে Task Providers খুলুন।'
        : 'External AI keys are strictly isolated to Training & Q&A and never block automation. Manage task provider keys in Task Providers.',
      usedExternalAi: false,
      requiresConfirmation: false,
      aiScope: 'training_only',
      suggestedAction: 'open_providers',
    };
  }
  if (lower.includes('account') || prompt.includes('অ্যাকাউন্ট')) {
    return {
      reply: isBengali
        ? 'প্রতিটি অ্যাকাউন্ট আলাদা ব্রাউজার পার্টিশনে লগইন ও পরিচালনা করতে Account Center খুলুন।'
        : 'Open Account Center to manage isolated multi-account sessions and workspaces.',
      usedExternalAi: false,
      requiresConfirmation: false,
      aiScope: 'training_only',
      suggestedAction: 'open_accounts',
    };
  }
  if (lower.includes('permission') || lower.includes('policy') || lower.includes('stop') || prompt.includes('পারমিশন')) {
    return {
      reply: isBengali
        ? 'সব অটোমেশন Permission Center-এর নীতি (Allow / Confirm / Block) ও Emergency Stop দ্বারা নিয়ন্ত্রিত।'
        : 'All automation actions are strictly gated by Permission Center policies (Allow / Confirm / Block) and Emergency Stop.',
      usedExternalAi: false,
      requiresConfirmation: false,
      aiScope: 'training_only',
      suggestedAction: 'open_permissions',
    };
  }

  return {
    reply: isBengali
      ? `আমি শুনছি এবং ভয়েসে উত্তর দিতে প্রস্তুত (${contextSummary})। আমাকে শেখাতে বলুন "মনে রাখো: ..." অথবা Training Center-এ ফোনের স্ক্রিন দেখিয়ে কাজ শেখান।`
      : `I am ready to listen and reply by voice (${contextSummary}). Teach me with "Remember: <rule>" or open Live Training to show steps on your phone screen.`,
    usedExternalAi: false,
    requiresConfirmation: true,
    aiScope: 'training_only',
    suggestedAction: 'open_assistant',
  };
}
