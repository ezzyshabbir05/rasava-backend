import type { PoolClient } from 'pg';
import { PERMISSION_REGISTRY } from '../../permissions.ts';

const POS_PERMISSION_CODES: readonly string[] = PERMISSION_REGISTRY
  .filter((p) => p.scope === 'pos')
  .map((p) => p.code);

const POS_PERM_SET = new Set<string>(POS_PERMISSION_CODES);

/**
 * Filters a user's per-outlet permissions down to POS-relevant codes only.
 * Returns `{ hasPosAccess, posPermissions }`.
 */
export function filterPosPermissions(
  isOwner: boolean,
  rawPerms: string[],
): { hasPosAccess: boolean; posPermissions: string[] } {
  if (isOwner) {
    return {
      hasPosAccess: true,
      posPermissions: [...POS_PERMISSION_CODES],
    };
  }
  const hasPosAccess = rawPerms.includes('pos.access');
  const posPermissions = rawPerms.filter((p) => POS_PERM_SET.has(p));
  return { hasPosAccess, posPermissions };
}

/**
 * Builds the backward-compatible `{ roles, staff }` bundle for offline POS SQLite sync.
 *
 * STRICT HASH-SYNC MINIMIZATION:
 *   • Web-only users (no `pos.access`) and inactive/revoked users are COMPLETELY OMITTED
 *     so their Argon2id `password_hash` NEVER touches local POS SQLite.
 *   • `pos-desktop`'s `save_staff_bundle` replaces `staff_members` atomically and purges
 *     any sessions/approvals belonging to omitted users.
 *   • The immutable tenant Owner (`users.is_owner = TRUE`) is ALWAYS included on every outlet.
 */
export async function loadStaffSyncBundle(
  client: PoolClient,
  tenantId: string,
  outletId: string,
) {
  const roles: Array<{
    id: string;
    name: string;
    description: string;
    is_owner_role: boolean;
    permissions: string[];
    max_discount_bps: number;
    max_void_minor: number;
    version: number;
  }> = [];
  const staff: Array<{
    id: string;
    role_id: string;
    username: string;
    full_name: string;
    password_hash: string;
    is_active: boolean;
    version: number;
  }> = [];

  // 1. Always include the immutable tenant Owner
  const ownerRes = await client.query<{
    id: string;
    username: string;
    full_name: string;
    password: string;
    updated_at: Date;
  }>(
    `SELECT u.id, u.username, u.full_name, aa.password, aa.updated_at
     FROM users u
     JOIN auth_accounts aa
       ON aa.user_id = u.id
      AND aa.provider_id = 'credential'
      AND aa.password IS NOT NULL
     WHERE u.tenant_id = $1
       AND u.is_owner = TRUE
       AND u.is_active = TRUE
     LIMIT 1`,
    [tenantId],
  );
  const owner = ownerRes.rows[0];
  if (owner) {
    const ownerVersion = Math.max(1, Math.floor(owner.updated_at.getTime() / 1000));
    roles.push({
      id: owner.id,
      name: 'Owner',
      description: 'Immutable tenant owner — full control on all outlets',
      is_owner_role: true,
      permissions: [...POS_PERMISSION_CODES],
      max_discount_bps: 10_000,
      max_void_minor: 100_000_000,
      version: ownerVersion,
    });
    staff.push({
      id: owner.id,
      role_id: owner.id,
      username: owner.username,
      full_name: owner.full_name,
      password_hash: owner.password,
      is_active: true,
      version: ownerVersion,
    });
  }

  // 2. Include ONLY active users who explicitly hold `pos.access` on THIS outlet
  const rowsRes = await client.query<{
    access_id: string;
    user_id: string;
    username: string;
    full_name: string;
    password: string;
    title: string;
    max_discount_bps: number;
    max_void_minor: string;
    version: string;
    permissions: string[];
  }>(
    `SELECT
       uoa.id AS access_id,
       u.id AS user_id,
       u.username,
       u.full_name,
       aa.password,
       uoa.title,
       uoa.max_discount_bps,
       uoa.max_void_minor::text AS max_void_minor,
       uoa.version::text AS version,
       COALESCE(
         ARRAY_AGG(uop.permission_code) FILTER (WHERE uop.permission_code IS NOT NULL),
         ARRAY[]::text[]
       ) AS permissions
     FROM user_outlet_access uoa
     JOIN users u ON u.id = uoa.user_id AND u.tenant_id = uoa.tenant_id
     JOIN auth_accounts aa
       ON aa.user_id = u.id
      AND aa.provider_id = 'credential'
      AND aa.password IS NOT NULL
     LEFT JOIN user_outlet_permissions uop
       ON uop.user_id = uoa.user_id
      AND uop.outlet_id = uoa.outlet_id
      AND uop.tenant_id = uoa.tenant_id
     WHERE uoa.tenant_id = $1
       AND uoa.outlet_id = $2
       AND uoa.is_active = TRUE
       AND u.is_active = TRUE
       AND u.is_owner = FALSE
     GROUP BY uoa.id, u.id, aa.password
     ORDER BY u.full_name ASC, u.username ASC`,
    [tenantId, outletId],
  );

  for (const row of rowsRes.rows) {
    const { hasPosAccess, posPermissions } = filterPosPermissions(false, row.permissions);
    if (!hasPosAccess) {
      // Web-only user: NEVER sync their password hash to local POS SQLite.
      continue;
    }
    const ver = Number(row.version);
    roles.push({
      id: row.access_id,
      name: row.title,
      description: '',
      is_owner_role: false,
      permissions: posPermissions,
      max_discount_bps: Number(row.max_discount_bps),
      max_void_minor: Number(row.max_void_minor),
      version: ver,
    });
    staff.push({
      id: row.user_id,
      role_id: row.access_id,
      username: row.username,
      full_name: row.full_name,
      password_hash: row.password,
      is_active: true,
      version: ver,
    });
  }

  return { roles, staff };
}
