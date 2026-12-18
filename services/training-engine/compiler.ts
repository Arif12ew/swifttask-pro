import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { generateToken } from '../../server/crypto.ts';
import type { WorkflowStep } from '../../packages/shared-types/index.ts';

export const WorkflowStepSchema = z.object({
  step_order: z.number().int().positive(),
  universal_action: z.enum([
    'navigation',
    'scroll',
    'search',
    'text_entry',
    'page_recognition',
    'element_recognition',
    'screen_state_detection',
    'wait_for_loading',
    'error_detection',
    'completion_verification',
  ]),
  target_selector: z.string().min(1).max(512),
  parameters: z.record(z.string(), z.unknown()).default({}),
  wait_condition: z
    .object({
      type: z.string().min(1).max(64),
      timeoutMs: z.number().int().min(0).max(60000),
    })
    .default({ type: 'wait_for_loading', timeoutMs: 3000 }),
  error_policy: z.enum(['stop_and_notify', 'retry', 'skip']).default('stop_and_notify'),
});

export const WorkflowPackageSchema = z.object({
  schema_version: z.literal('1.0.0'),
  name: z.string().min(2).max(160),
  target_app: z.string().min(1).max(100),
  target_platform: z.string().min(1).max(60),
  adapter_id: z.string().min(1).max(80).nullable().optional(),
  required_permissions: z.array(z.string().min(1).max(64)).default(['navigation', 'screen_observation']),
  steps: z.array(WorkflowStepSchema).min(1).max(100),
});

export function containsUnsafeExecutableCode(raw: string): boolean {
  const lowered = raw.toLowerCase();
  return (
    lowered.includes('<script') ||
    lowered.includes('eval(') ||
    lowered.includes('new function') ||
    lowered.includes('require(') ||
    lowered.includes('process.exit')
  );
}

export function compileTrainingEventsToDraftSteps(
  events: Array<{
    seq: number;
    spoken_instruction: string | null;
    screen_state: string;
    action_type: string;
    element_selector: string | null;
    resulting_state: string | null;
  }>
): WorkflowStep[] {
  const mapAction = (action: string): WorkflowStep['universal_action'] => {
    const normalized = action.toLowerCase();
    if (normalized.includes('nav') || normalized.includes('open')) return 'navigation';
    if (normalized.includes('scroll')) return 'scroll';
    if (normalized.includes('search')) return 'search';
    if (normalized.includes('type') || normalized.includes('input') || normalized.includes('text')) return 'text_entry';
    if (normalized.includes('wait')) return 'wait_for_loading';
    if (normalized.includes('verify') || normalized.includes('complete')) return 'completion_verification';
    return 'element_recognition';
  };

  return events.map((ev, idx) => ({
    step_order: idx + 1,
    universal_action: mapAction(ev.action_type),
    target_selector: ev.element_selector || `screen:${ev.screen_state}`,
    parameters: {
      spoken_instruction: ev.spoken_instruction || '',
      expected_resulting_state: ev.resulting_state || ev.screen_state,
    },
    wait_condition: {
      type: 'screen_state_detection',
      timeoutMs: 4000,
    },
    error_policy: 'stop_and_notify',
  }));
}

export function validateAdapterCompatibility(
  db: DatabaseSync,
  targetPlatform: string,
  adapterId: string | null | undefined,
  steps: WorkflowStep[]
): { compatible: boolean; adapter: { id: string; app_name: string } | null; warnings: string[] } {
  const warnings: string[] = [];
  let adapter: { id: string; app_name: string; platform: string; capabilities_json: string } | undefined;

  if (adapterId) {
    adapter = db
      .prepare(`SELECT id, app_name, platform, capabilities_json FROM app_adapters WHERE id = ?`)
      .get(adapterId) as typeof adapter;
  }
  if (!adapter) {
    adapter = db
      .prepare(`SELECT id, app_name, platform, capabilities_json FROM app_adapters WHERE platform = ? LIMIT 1`)
      .get(targetPlatform) as typeof adapter;
  }
  if (!adapter && targetPlatform !== 'web') {
    adapter = db
      .prepare(`SELECT id, app_name, platform, capabilities_json FROM app_adapters WHERE id = 'adapter_phone_home' LIMIT 1`)
      .get() as typeof adapter;
  }

  if (!adapter) {
    return {
      compatible: false,
      adapter: null,
      warnings: [`No registered app adapter found for platform "${targetPlatform}". Configure an adapter before activation.`],
    };
  }

  const caps = JSON.parse(adapter.capabilities_json) as string[];
  for (const s of steps) {
    if (s.universal_action === 'text_entry' && !caps.includes('text_entry')) {
      warnings.push(`Step ${s.step_order} uses text_entry, which is not verified on ${adapter.app_name} adapter.`);
    }
  }

  return {
    compatible: warnings.length === 0,
    adapter: { id: adapter.id, app_name: adapter.app_name },
    warnings,
  };
}

export function createWorkflowVersionRecord(
  db: DatabaseSync,
  workflowId: string,
  versionNumber: number,
  steps: WorkflowStep[],
  changelog: string
) {
  db.prepare(`
    INSERT INTO workflow_versions (id, workflow_id, version_number, schema_version, steps_json, validation_rules_json, error_handling_json, changelog)
    VALUES (?, ?, ?, '1.0.0', ?, ?, ?, ?)
  `).run(
    `wv_${generateToken(8)}`,
    workflowId,
    versionNumber,
    JSON.stringify(steps),
    JSON.stringify({ requireAdapterMatch: true }),
    JSON.stringify({ defaultPolicy: 'stop_and_notify' }),
    changelog
  );

  const insStep = db.prepare(`
    INSERT INTO workflow_steps (id, workflow_id, version_number, step_order, universal_action, target_selector, parameters_json, wait_condition_json, error_policy)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const s of steps) {
    insStep.run(
      `ws_${generateToken(8)}`,
      workflowId,
      versionNumber,
      s.step_order,
      s.universal_action,
      s.target_selector,
      JSON.stringify(s.parameters || {}),
      JSON.stringify(s.wait_condition || { type: 'none', timeoutMs: 1000 }),
      s.error_policy
    );
  }
}
