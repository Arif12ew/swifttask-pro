import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { generateToken } from '../server/crypto.ts';
import type { PermissionRule, PermissionScope } from '../packages/shared-types/index.ts';

export const PermissionRuleSchema = z.enum(['allow', 'confirm', 'block']);

export const PermissionPolicySchema = z.record(z.string().min(1).max(64), PermissionRuleSchema);

export interface EffectivePermissionCheck {
  action: string;
  decision: PermissionRule;
  sourceScope: PermissionScope | 'emergency_stop';
  allowedImmediate: boolean;
  requiresConfirmation: boolean;
  blocked: boolean;
  emergencyStopActive: boolean;
}

export function getEffectivePermission(
  db: DatabaseSync,
  ownerId: string,
  action: string,
  accountId?: string,
  workflowId?: string
): EffectivePermissionCheck {
  const globalRow = db
    .prepare(`SELECT policy_json, emergency_stop FROM permissions WHERE owner_id = ? AND scope_level = 'global' AND scope_target_id = 'global'`)
    .get(ownerId) as { policy_json: string; emergency_stop: number } | undefined;

  if (globalRow?.emergency_stop === 1) {
    return {
      action,
      decision: 'block',
      sourceScope: 'emergency_stop',
      allowedImmediate: false,
      requiresConfirmation: false,
      blocked: true,
      emergencyStopActive: true,
    };
  }

  const globalPolicy = globalRow ? (JSON.parse(globalRow.policy_json) as Record<string, PermissionRule>) : {};

  let accountPolicy: Record<string, PermissionRule> = {};
  if (accountId) {
    const accRow = db
      .prepare(`SELECT policy_json, emergency_stop FROM permissions WHERE owner_id = ? AND scope_level = 'account' AND scope_target_id = ?`)
      .get(ownerId, accountId) as { policy_json: string; emergency_stop: number } | undefined;
    if (accRow?.emergency_stop === 1) {
      return {
        action,
        decision: 'block',
        sourceScope: 'emergency_stop',
        allowedImmediate: false,
        requiresConfirmation: false,
        blocked: true,
        emergencyStopActive: true,
      };
    }
    if (accRow) {
      accountPolicy = JSON.parse(accRow.policy_json) as Record<string, PermissionRule>;
    }
  }

  let workflowPolicy: Record<string, PermissionRule> = {};
  if (workflowId) {
    const wfRow = db
      .prepare(`SELECT policy_json, emergency_stop FROM permissions WHERE owner_id = ? AND scope_level = 'workflow' AND scope_target_id = ?`)
      .get(ownerId, workflowId) as { policy_json: string; emergency_stop: number } | undefined;
    if (wfRow?.emergency_stop === 1) {
      return {
        action,
        decision: 'block',
        sourceScope: 'emergency_stop',
        allowedImmediate: false,
        requiresConfirmation: false,
        blocked: true,
        emergencyStopActive: true,
      };
    }
    if (wfRow) {
      workflowPolicy = JSON.parse(wfRow.policy_json) as Record<string, PermissionRule>;
    }
  }

  // Precedence: Global 'block' cannot be silently escalated without updating Global;
  // otherwise Workflow -> Account -> Global
  if (globalPolicy[action] === 'block') {
    return {
      action,
      decision: 'block',
      sourceScope: 'global',
      allowedImmediate: false,
      requiresConfirmation: false,
      blocked: true,
      emergencyStopActive: false,
    };
  }

  if (accountPolicy[action] === 'block') {
    return {
      action,
      decision: 'block',
      sourceScope: 'account',
      allowedImmediate: false,
      requiresConfirmation: false,
      blocked: true,
      emergencyStopActive: false,
    };
  }

  let decision: PermissionRule = 'confirm';
  let sourceScope: PermissionScope = 'global';

  if (workflowPolicy[action]) {
    decision = workflowPolicy[action];
    sourceScope = 'workflow';
  } else if (accountPolicy[action]) {
    decision = accountPolicy[action];
    sourceScope = 'account';
  } else if (globalPolicy[action]) {
    decision = globalPolicy[action];
    sourceScope = 'global';
  }

  return {
    action,
    decision,
    sourceScope,
    allowedImmediate: decision === 'allow',
    requiresConfirmation: decision === 'confirm',
    blocked: decision === 'block',
    emergencyStopActive: false,
  };
}

export function upsertPermissionPolicy(
  db: DatabaseSync,
  ownerId: string,
  scopeLevel: PermissionScope,
  scopeTargetId: string,
  policy: Record<string, PermissionRule>,
  actor: string,
  reason = 'Manual policy update'
) {
  const parsed = PermissionPolicySchema.parse(policy);
  const existing = db
    .prepare(`SELECT id, version_number FROM permissions WHERE owner_id = ? AND scope_level = ? AND scope_target_id = ?`)
    .get(ownerId, scopeLevel, scopeTargetId) as { id: string; version_number: number } | undefined;

  if (existing) {
    const nextVersion = existing.version_number + 1;
    db.prepare(`UPDATE permissions SET policy_json = ?, version_number = ?, updated_at = datetime('now') WHERE id = ?`).run(
      JSON.stringify(parsed),
      nextVersion,
      existing.id
    );
    db.prepare(`
      INSERT INTO permission_versions (id, permission_id, version_number, policy_json, changed_by, change_reason)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(`pv_${generateToken(8)}`, existing.id, nextVersion, JSON.stringify(parsed), actor, reason);
    return { id: existing.id, version_number: nextVersion, policy: parsed };
  }

  const newId = `perm_${scopeLevel}_${generateToken(6)}`;
  db.prepare(`
    INSERT INTO permissions (id, owner_id, scope_level, scope_target_id, policy_json, emergency_stop, version_number)
    VALUES (?, ?, ?, ?, ?, 0, 1)
  `).run(newId, ownerId, scopeLevel, scopeTargetId, JSON.stringify(parsed));

  db.prepare(`
    INSERT INTO permission_versions (id, permission_id, version_number, policy_json, changed_by, change_reason)
    VALUES (?, ?, 1, ?, ?, ?)
  `).run(`pv_${generateToken(8)}`, newId, JSON.stringify(parsed), actor, reason);

  return { id: newId, version_number: 1, policy: parsed };
}
