import { and, asc, eq, isNotNull } from 'drizzle-orm';
import type { DbOrTx } from '../../../db/index.ts';
import {
  authAccounts,
  userOutletAccess,
  userOutletPermissions,
  users,
} from '../../../db/schema/index.ts';
import { PERMISSION_REGISTRY } from '../../permissions.ts';

const POS_PERMISSION_CODES: readonly string[] = PERMISSION_REGISTRY
  .filter((p) => p.scope === 'pos')
  .map((p) => p.code);

const POS_PERM_SET = new Set<string>(POS_PERMISSION_CODES);

export interface StaffOwnerInput {
  id: string;
  username: string;
  fullName: string;
  password: string;
  updatedAt: Date;
}

export interface StaffAccessInput {
  accessId: string;
  userId: string;
  username: string;
  fullName: string;
  password: string;
  title: string;
  maxDiscountBps: number;
  maxVoidMinor: number;
  version: number;
  permissions: string[];
}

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

/** Pure builder implementing strict hash-sync minimization. */
export function buildStaffSyncBundle(
  owner: StaffOwnerInput | null,
  accessRows: StaffAccessInput[],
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

  if (owner) {
    const ownerVersion = Math.max(1, Math.floor(owner.updatedAt.getTime() / 1000));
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
      full_name: owner.fullName,
      password_hash: owner.password,
      is_active: true,
      version: ownerVersion,
    });
  }

  for (const row of accessRows) {
    const { hasPosAccess, posPermissions } = filterPosPermissions(false, row.permissions);
    if (!hasPosAccess) continue; // Web-only user: NEVER sync password hash to POS SQLite.
    roles.push({
      id: row.accessId,
      name: row.title,
      description: '',
      is_owner_role: false,
      permissions: posPermissions,
      max_discount_bps: Number(row.maxDiscountBps),
      max_void_minor: Number(row.maxVoidMinor),
      version: Number(row.version),
    });
    staff.push({
      id: row.userId,
      role_id: row.accessId,
      username: row.username,
      full_name: row.fullName,
      password_hash: row.password,
      is_active: true,
      version: Number(row.version),
    });
  }

  return { roles, staff };
}

/**
 * Builds the backward-compatible `{ roles, staff }` bundle for offline POS SQLite sync
 * using Drizzle ORM.
 */
export async function loadStaffSyncBundle(
  tx: DbOrTx,
  tenantId: string,
  outletId: string,
) {
  const [owner] = await tx
    .select({
      id: users.id,
      username: users.username,
      fullName: users.name,
      password: authAccounts.password,
      updatedAt: authAccounts.updatedAt,
    })
    .from(users)
    .innerJoin(
      authAccounts,
      and(
        eq(authAccounts.userId, users.id),
        eq(authAccounts.providerId, 'credential'),
        isNotNull(authAccounts.password),
      ),
    )
    .where(and(eq(users.tenantId, tenantId), eq(users.isOwner, true), eq(users.isActive, true)))
    .limit(1);

  const accessRows = await tx
    .select({
      accessId: userOutletAccess.id,
      userId: users.id,
      username: users.username,
      fullName: users.name,
      password: authAccounts.password,
      title: userOutletAccess.title,
      maxDiscountBps: userOutletAccess.maxDiscountBps,
      maxVoidMinor: userOutletAccess.maxVoidMinor,
      version: userOutletAccess.version,
    })
    .from(userOutletAccess)
    .innerJoin(users, and(eq(users.id, userOutletAccess.userId), eq(users.tenantId, userOutletAccess.tenantId)))
    .innerJoin(
      authAccounts,
      and(
        eq(authAccounts.userId, users.id),
        eq(authAccounts.providerId, 'credential'),
        isNotNull(authAccounts.password),
      ),
    )
    .where(
      and(
        eq(userOutletAccess.tenantId, tenantId),
        eq(userOutletAccess.outletId, outletId),
        eq(userOutletAccess.isActive, true),
        eq(users.isActive, true),
        eq(users.isOwner, false),
      ),
    )
    .orderBy(asc(users.name), asc(users.username));

  const permRows = await tx
    .select({
      userId: userOutletPermissions.userId,
      permissionCode: userOutletPermissions.permissionCode,
    })
    .from(userOutletPermissions)
    .where(and(eq(userOutletPermissions.tenantId, tenantId), eq(userOutletPermissions.outletId, outletId)));

  const permsByUser = new Map<string, string[]>();
  for (const p of permRows) {
    const list = permsByUser.get(p.userId) ?? [];
    list.push(p.permissionCode);
    permsByUser.set(p.userId, list);
  }

  return buildStaffSyncBundle(
    owner && owner.password ? { ...owner, password: owner.password } : null,
    accessRows
      .filter((r): r is typeof r & { password: string } => Boolean(r.password))
      .map((r) => ({
        accessId: r.accessId,
        userId: r.userId,
        username: r.username,
        fullName: r.fullName,
        password: r.password,
        title: r.title,
        maxDiscountBps: Number(r.maxDiscountBps),
        maxVoidMinor: Number(r.maxVoidMinor),
        version: Number(r.version),
        permissions: permsByUser.get(r.userId) ?? [],
      })),
  );
}
