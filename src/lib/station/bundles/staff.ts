import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../../db/index.ts';
import {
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
  posPinHash: string;
  updatedAt: Date | string;
}

export interface StaffAccessInput {
  accessId: string;
  userId: string;
  username: string;
  fullName: string;
  posPinHash: string;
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

/**
 * Pure builder for offline POS SQLite sync.
 * Strict credential separation: ONLY independent 6-digit POS PIN Argon2id hashes are synced.
 * Web dashboard password hashes (`auth_accounts.password`) NEVER enter this bundle.
 */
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
    pos_pin_hash: string;
    is_active: boolean;
    version: number;
  }> = [];

  if (owner && owner.posPinHash) {
    const ownerUpdatedMs =
      owner.updatedAt instanceof Date
        ? owner.updatedAt.getTime()
        : new Date(owner.updatedAt).getTime();
    const ownerVersion = Math.max(
      1,
      Number.isFinite(ownerUpdatedMs) ? Math.floor(ownerUpdatedMs / 1000) : 1,
    );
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
      pos_pin_hash: owner.posPinHash,
      is_active: true,
      version: ownerVersion,
    });
  }

  for (const row of accessRows) {
    if (!row.posPinHash) continue;
    const { hasPosAccess, posPermissions } = filterPosPermissions(false, row.permissions);
    if (!hasPosAccess) continue; // Web-only user: NEVER sync to POS SQLite.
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
      pos_pin_hash: row.posPinHash,
      is_active: true,
      version: Number(row.version),
    });
  }

  return { roles, staff };
}

/**
 * Builds the `{ roles, staff }` bundle for offline POS SQLite sync using Drizzle ORM.
 * Reads ONLY `users.posPinHash` — never touches `auth_accounts.password`.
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
      posPinHash: users.posPinHash,
      updatedAt: sql<Date | string>`GREATEST(${users.updatedAt}, COALESCE(${users.posPinUpdatedAt}, ${users.updatedAt}))`,
    })
    .from(users)
    .where(
      and(
        eq(users.tenantId, tenantId),
        eq(users.isOwner, true),
        eq(users.isActive, true),
        isNotNull(users.posPinHash),
      ),
    )
    .limit(1);

  const accessRows = await tx
    .select({
      accessId: userOutletAccess.id,
      userId: users.id,
      username: users.username,
      fullName: users.name,
      posPinHash: users.posPinHash,
      title: userOutletAccess.title,
      maxDiscountBps: userOutletAccess.maxDiscountBps,
      maxVoidMinor: userOutletAccess.maxVoidMinor,
      version: userOutletAccess.version,
    })
    .from(userOutletAccess)
    .innerJoin(users, and(eq(users.id, userOutletAccess.userId), eq(users.tenantId, userOutletAccess.tenantId)))
    .where(
      and(
        eq(userOutletAccess.tenantId, tenantId),
        eq(userOutletAccess.outletId, outletId),
        eq(userOutletAccess.isActive, true),
        eq(users.isActive, true),
        eq(users.isOwner, false),
        isNotNull(users.posPinHash),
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
    owner && owner.posPinHash ? { ...owner, posPinHash: owner.posPinHash } : null,
    accessRows
      .filter((r): r is typeof r & { posPinHash: string } => Boolean(r.posPinHash))
      .map((r) => ({
        accessId: r.accessId,
        userId: r.userId,
        username: r.username,
        fullName: r.fullName,
        posPinHash: r.posPinHash,
        title: r.title,
        maxDiscountBps: Number(r.maxDiscountBps),
        maxVoidMinor: Number(r.maxVoidMinor),
        version: Number(r.version),
        permissions: permsByUser.get(r.userId) ?? [],
      })),
  );
}
