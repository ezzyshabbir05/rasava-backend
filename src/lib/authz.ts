import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { auth } from './auth';
import { db } from '@/db';
import {
  outlets,
  tenants,
  userOutletAccess,
  userOutletPermissions,
  users,
} from '@/db/schema';
import { withTenantTx } from '@/db/rls';
import { ALL_PERMISSION_CODES, hasPermission, type PermissionCode } from './permissions';

export const ACTIVE_OUTLET_COOKIE = 'rasava_active_outlet';

export interface OutletAssignmentSummary {
  outletId: string;
  outletCode: string;
  tradeName: string;
  outletType: string;
  city: string;
  setupCompleted: boolean;
  title: string;
  isOwner: boolean;
  permissions: string[];
  maxDiscountBps: number;
  maxVoidMinor: number;
  hasWebAccess: boolean;
  hasPosAccess: boolean;
  isPrimary: boolean;
}

export interface AuthContext {
  userId: string;
  sessionId: string;
  tenantId: string;
  tenantName: string;
  email: string;
  hasRealEmail: boolean;
  username: string;
  fullName: string;
  phone: string | null;
  platformRole: string;
  isOwner: boolean;
  canAccessMultipleOutlets: boolean;
  primaryOutletId: string | null;
  mustChangePassword: boolean;
  /** Strictly filtered to outlets this user is allowed to see on the web dashboard. */
  assignments: OutletAssignmentSummary[];
  activeOutlet: OutletAssignmentSummary;
}

export const getRawSession = cache(async () => {
  const hdrs = await headers();
  return auth.api.getSession({ headers: hdrs });
});

/**
 * Loads active outlet access & direct per-outlet permissions via Drizzle ORM.
 * - Immutable tenant Owner (`isOwner = true`) implicitly gets ALL active outlets & ALL permissions.
 * - Non-owners get strictly their rows from `user_outlet_access` + `user_outlet_permissions`.
 */
export async function loadUserAssignments(
  tenantId: string,
  userId: string,
  opts?: { isOwner?: boolean; primaryOutletId?: string | null },
): Promise<OutletAssignmentSummary[]> {
  return withTenantTx(tenantId, async (tx) => {
    if (opts?.isOwner) {
      const rows = await tx
        .select({
          outletId: outlets.id,
          outletCode: outlets.outletCode,
          tradeName: outlets.tradeName,
          outletType: outlets.outletType,
          city: outlets.city,
          setupCompletedAt: outlets.setupCompletedAt,
        })
        .from(outlets)
        .where(and(eq(outlets.tenantId, tenantId), eq(outlets.isActive, true)))
        .orderBy(asc(outlets.tradeName));

      return rows.map((row, idx) => ({
        outletId: row.outletId,
        outletCode: row.outletCode,
        tradeName: row.tradeName,
        outletType: row.outletType,
        city: row.city,
        setupCompleted: row.setupCompletedAt !== null,
        title: 'Owner',
        isOwner: true,
        permissions: [...ALL_PERMISSION_CODES],
        maxDiscountBps: 10_000,
        maxVoidMinor: 100_000_000,
        hasWebAccess: true,
        hasPosAccess: true,
        isPrimary: opts.primaryOutletId ? row.outletId === opts.primaryOutletId : idx === 0,
      }));
    }

    const accessRows = await tx
      .select({
        outletId: outlets.id,
        outletCode: outlets.outletCode,
        tradeName: outlets.tradeName,
        outletType: outlets.outletType,
        city: outlets.city,
        setupCompletedAt: outlets.setupCompletedAt,
        title: userOutletAccess.title,
        maxDiscountBps: userOutletAccess.maxDiscountBps,
        maxVoidMinor: userOutletAccess.maxVoidMinor,
      })
      .from(userOutletAccess)
      .innerJoin(
        outlets,
        and(eq(outlets.id, userOutletAccess.outletId), eq(outlets.tenantId, userOutletAccess.tenantId)),
      )
      .where(
        and(
          eq(userOutletAccess.tenantId, tenantId),
          eq(userOutletAccess.userId, userId),
          eq(userOutletAccess.isActive, true),
          eq(outlets.isActive, true),
        ),
      )
      .orderBy(asc(userOutletAccess.createdAt), asc(outlets.tradeName));

    if (accessRows.length === 0) return [];

    const outletIds = accessRows.map((r) => r.outletId);
    const permRows = await tx
      .select({
        outletId: userOutletPermissions.outletId,
        permissionCode: userOutletPermissions.permissionCode,
      })
      .from(userOutletPermissions)
      .where(
        and(
          eq(userOutletPermissions.tenantId, tenantId),
          eq(userOutletPermissions.userId, userId),
          inArray(userOutletPermissions.outletId, outletIds),
        ),
      );

    const permsByOutlet = new Map<string, string[]>();
    for (const p of permRows) {
      const list = permsByOutlet.get(p.outletId) ?? [];
      list.push(p.permissionCode);
      permsByOutlet.set(p.outletId, list);
    }

    return accessRows.map((row, idx) => {
      const permissions = permsByOutlet.get(row.outletId) ?? [];
      return {
        outletId: row.outletId,
        outletCode: row.outletCode,
        tradeName: row.tradeName,
        outletType: row.outletType,
        city: row.city,
        setupCompleted: row.setupCompletedAt !== null,
        title: row.title,
        isOwner: false,
        permissions,
        maxDiscountBps: row.maxDiscountBps,
        maxVoidMinor: Number(row.maxVoidMinor),
        hasWebAccess: permissions.includes('web.access'),
        hasPosAccess: permissions.includes('pos.access'),
        isPrimary: opts?.primaryOutletId ? row.outletId === opts.primaryOutletId : idx === 0,
      };
    });
  });
}

/**
 * Checks whether a user account is currently allowed to enter the web dashboard.
 * Enforces:
 *   1. `users.is_owner` -> implicit ALL active outlets & permissions.
 *   2. `web.access`     -> per-outlet dashboard access gate.
 *   3. `users.can_access_multiple_outlets` -> main multi-outlet visibility gate.
 *      When false, non-owners are hard-locked to their single primary outlet.
 */
const loadWebAccess = cache(async (allowPasswordChangePending: boolean): Promise<AuthContext> => {
  const session = await getRawSession();
  if (!session?.user) {
    redirect('/login');
  }

  const [u] = await db
    .select({
      id: users.id,
      tenantId: users.tenantId,
      tenantName: tenants.displayName,
      tenantActive: tenants.isActive,
      email: users.email,
      hasRealEmail: users.hasRealEmail,
      username: users.username,
      fullName: users.name,
      phone: users.phone,
      platformRole: users.platformRole,
      isOwner: users.isOwner,
      canAccessMultipleOutlets: users.canAccessMultipleOutlets,
      primaryOutletId: users.primaryOutletId,
      mustChangePassword: users.mustChangePassword,
      isActive: users.isActive,
    })
    .from(users)
    .leftJoin(tenants, eq(tenants.id, users.tenantId))
    .where(eq(users.id, session.user.id))
    .limit(1);

  if (!u || !u.isActive || !u.tenantId || u.tenantActive === false) {
    redirect('/login?reason=disabled');
  }

  if (u.mustChangePassword && !allowPasswordChangePending) {
    redirect('/setup-account');
  }

  const allAssignments = await loadUserAssignments(u.tenantId, u.id, {
    isOwner: u.isOwner,
    primaryOutletId: u.primaryOutletId,
  });
  const webAssignments = allAssignments.filter((a) => a.hasWebAccess);
  if (webAssignments.length === 0) {
    redirect('/login?reason=no_web_access');
  }

  const canAccessMultipleOutlets = u.isOwner || u.canAccessMultipleOutlets;
  const primaryOutlet =
    webAssignments.find((a) => a.outletId === u.primaryOutletId) ?? webAssignments[0]!;

  // First main gate: without `can_access_multiple_outlets`, lock user strictly to primary outlet.
  const visibleAssignments = canAccessMultipleOutlets ? webAssignments : [primaryOutlet];

  const jar = await cookies();
  const preferredId = jar.get(ACTIVE_OUTLET_COOKIE)?.value;
  const activeOutlet =
    visibleAssignments.find((a) => a.outletId === preferredId) ?? primaryOutlet;

  return {
    userId: u.id,
    sessionId: session.session.id,
    tenantId: u.tenantId,
    tenantName: u.tenantName ?? 'Restaurant',
    email: u.email,
    hasRealEmail: u.hasRealEmail,
    username: u.username,
    fullName: u.fullName,
    phone: u.phone,
    platformRole: u.platformRole,
    isOwner: u.isOwner,
    canAccessMultipleOutlets,
    primaryOutletId: primaryOutlet.outletId,
    mustChangePassword: u.mustChangePassword,
    assignments: visibleAssignments,
    activeOutlet,
  };
});

export async function requireWebAccess(opts?: {
  allowPasswordChangePending?: boolean;
}): Promise<AuthContext> {
  return loadWebAccess(Boolean(opts?.allowPasswordChangePending));
}

export class AuthorizationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'AuthorizationError';
    this.code = code;
  }
}

/**
 * Hard server-side authorization guard for Server Actions & Route Handlers.
 * Re-checks DB permissions on every call — never relies on `proxy.ts` or client UI.
 */
export async function requireOutletPermission(
  outletId: string,
  perm: PermissionCode,
): Promise<{ ctx: AuthContext; outlet: OutletAssignmentSummary }> {
  const ctx = await requireWebAccess();
  const outlet = ctx.assignments.find((a) => a.outletId === outletId);
  if (!outlet) {
    throw new AuthorizationError('OUTLET_FORBIDDEN', 'You do not have access to this outlet.');
  }
  if (!hasPermission(outlet.isOwner, outlet.permissions, perm)) {
    throw new AuthorizationError(
      'PERMISSION_DENIED',
      'Your account does not have permission to perform this action on this outlet.',
    );
  }
  return { ctx, outlet };
}

/** Guard for Head Office / multi-outlet analytics pages. */
export async function requireHoAccess(): Promise<AuthContext> {
  const ctx = await requireWebAccess();
  if (!ctx.canAccessMultipleOutlets) {
    throw new AuthorizationError(
      'MULTI_OUTLET_FORBIDDEN',
      'Multi-outlet access is not enabled for your account.',
    );
  }
  if (!hasPermission(ctx.activeOutlet.isOwner, ctx.activeOutlet.permissions, 'web.ho.view')) {
    throw new AuthorizationError(
      'PERMISSION_DENIED',
      'You do not have Head Office view permission.',
    );
  }
  return ctx;
}

export function canSee(outlet: OutletAssignmentSummary, perm: PermissionCode): boolean {
  return hasPermission(outlet.isOwner, outlet.permissions, perm);
}
