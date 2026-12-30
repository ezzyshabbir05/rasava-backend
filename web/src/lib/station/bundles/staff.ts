import type { PoolClient } from 'pg';
import { PERMISSION_REGISTRY } from '../../permissions.ts';

const POS_PERMISSION_CODES: readonly string[] = PERMISSION_REGISTRY
  .filter((p) => p.scope === 'pos')
  .map((p) => p.code);

const POS_PERM_SET = new Set<string>(POS_PERMISSION_CODES);

/**
 * Filters a role's full permission list down to POS-relevant codes only.
 * Returns `{ hasPosAccess, posPermissions }`.
 */
export function filterPosPermissions(
  isOwnerRole: boolean,
  rawPerms: string[],
): { hasPosAccess: boolean; posPermissions: string[] } {
  if (isOwnerRole) {
    return {
      hasPosAccess: true,
      posPermissions: [...POS_PERMISSION_CODES],
    };
  }
  const hasPosAccess = rawPerms.includes('pos.access');
  const posPermissions = rawPerms.filter((p) => POS_PERM_SET.has(p));
  return { hasPosAccess, posPermissions };
}

export async function loadStaffSyncBundle(
  client: PoolClient,
  tenantId: string,
  outletId: string,
) {
  const roleRes = await client.query<{
    id: string;
    name: string;
    description: string;
    is_owner_role: boolean;
    max_discount_bps: number;
    max_void_minor: string;
    version: string;
  }>(
    `SELECT id, name, description, is_owner_role, max_discount_bps,
            max_void_minor::text AS max_void_minor,
            version::text AS version
     FROM staff_roles
     WHERE tenant_id = $1
     ORDER BY is_owner_role DESC, name ASC`,
    [tenantId],
  );
  const permRes = await client.query<{ role_id: string; permission_code: string }>(
    'SELECT role_id, permission_code FROM staff_role_permissions WHERE tenant_id = $1 ORDER BY permission_code ASC',
    [tenantId],
  );
  const staffRes = await client.query<{
    id: string;
    role_id: string;
    username: string;
    full_name: string;
    password: string;
    is_active: boolean;
    version: string;
  }>(
    `SELECT
       u.id,
       uoa.role_id,
       u.username,
       u.full_name,
       aa.password,
       (u.is_active AND uoa.is_active) AS is_active,
       uoa.version::text AS version
     FROM user_outlet_assignments uoa
     JOIN users u ON u.id = uoa.user_id
     JOIN auth_accounts aa
       ON aa.user_id = u.id
      AND aa.provider_id = 'credential'
      AND aa.password IS NOT NULL
     WHERE uoa.tenant_id = $1
       AND uoa.outlet_id = $2
     ORDER BY u.full_name ASC, u.username ASC`,
    [tenantId, outletId],
  );

  const permsByRole = new Map<string, string[]>();
  for (const row of permRes.rows) {
    const arr = permsByRole.get(row.role_id) ?? [];
    arr.push(row.permission_code);
    permsByRole.set(row.role_id, arr);
  }

  const posEnabledRoles = new Map<string, boolean>();
  const roles = roleRes.rows.map((r) => {
    const raw = permsByRole.get(r.id) ?? [];
    const { hasPosAccess, posPermissions } = filterPosPermissions(Boolean(r.is_owner_role), raw);
    posEnabledRoles.set(r.id, hasPosAccess);
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      is_owner_role: Boolean(r.is_owner_role),
      permissions: posPermissions,
      max_discount_bps: Number(r.max_discount_bps),
      max_void_minor: Number(r.max_void_minor),
      version: Number(r.version),
    };
  });

  const staff = staffRes.rows.map((s) => {
    const roleAllowsPos = posEnabledRoles.get(s.role_id) ?? false;
    return {
      id: s.id,
      role_id: s.role_id,
      username: s.username,
      full_name: s.full_name,
      password_hash: s.password,
      // Explicitly false for inactive or non-POS roles so POS purges stale sessions.
      is_active: Boolean(s.is_active) && roleAllowsPos,
      version: Number(s.version),
    };
  });

  return { roles, staff };
}
