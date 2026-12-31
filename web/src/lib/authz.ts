import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { auth } from './auth';
import { pool } from '@/db';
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

export async function getRawSession() {
  const hdrs = await headers();
  return auth.api.getSession({ headers: hdrs });
}

/**
 * Loads active outlet access & direct per-outlet permissions.
 * - Immutable tenant Owner (`isOwner = true`) implicitly gets ALL active outlets & ALL permissions.
 * - Non-owners get strictly their rows from `user_outlet_access` + `user_outlet_permissions`.
 */
export async function loadUserAssignments(
  tenantId: string,
  userId: string,
  opts?: { isOwner?: boolean; primaryOutletId?: string | null },
): Promise<OutletAssignmentSummary[]> {
  return withTenantTx(tenantId, async (client) => {
    if (opts?.isOwner) {
      const res = await client.query<{
        outlet_id: string;
        outlet_code: string;
        trade_name: string;
        outlet_type: string;
        city: string;
        setup_completed_at: Date | null;
      }>(
        `SELECT
           o.id AS outlet_id,
           o.outlet_code,
           o.trade_name,
           o.outlet_type::text AS outlet_type,
           o.city,
           o.setup_completed_at
         FROM outlets o
         WHERE o.tenant_id = $1 AND o.is_active = TRUE
         ORDER BY o.trade_name ASC`,
        [tenantId],
      );

      return res.rows.map((row, idx) => ({
        outletId: row.outlet_id,
        outletCode: row.outlet_code,
        tradeName: row.trade_name,
        outletType: row.outlet_type,
        city: row.city,
        setupCompleted: row.setup_completed_at !== null,
        title: 'Owner',
        isOwner: true,
        permissions: [...ALL_PERMISSION_CODES],
        maxDiscountBps: 10_000,
        maxVoidMinor: 100_000_000,
        hasWebAccess: true,
        hasPosAccess: true,
        isPrimary: opts.primaryOutletId ? row.outlet_id === opts.primaryOutletId : idx === 0,
      }));
    }

    const res = await client.query<{
      outlet_id: string;
      outlet_code: string;
      trade_name: string;
      outlet_type: string;
      city: string;
      setup_completed_at: Date | null;
      title: string;
      max_discount_bps: number;
      max_void_minor: string;
      permissions: string[];
    }>(
      `SELECT
         o.id AS outlet_id,
         o.outlet_code,
         o.trade_name,
         o.outlet_type::text AS outlet_type,
         o.city,
         o.setup_completed_at,
         uoa.title,
         uoa.max_discount_bps,
         uoa.max_void_minor::text AS max_void_minor,
         COALESCE(
           ARRAY_AGG(uop.permission_code) FILTER (WHERE uop.permission_code IS NOT NULL),
           ARRAY[]::text[]
         ) AS permissions
       FROM user_outlet_access uoa
       JOIN outlets o ON o.id = uoa.outlet_id AND o.tenant_id = uoa.tenant_id
       LEFT JOIN user_outlet_permissions uop
         ON uop.user_id = uoa.user_id
        AND uop.outlet_id = uoa.outlet_id
        AND uop.tenant_id = uoa.tenant_id
       WHERE uoa.tenant_id = $1
         AND uoa.user_id = $2
         AND uoa.is_active = TRUE
         AND o.is_active = TRUE
       GROUP BY o.id, uoa.title, uoa.max_discount_bps, uoa.max_void_minor, uoa.created_at
       ORDER BY uoa.created_at ASC, o.trade_name ASC`,
      [tenantId, userId],
    );

    return res.rows.map((row, idx) => ({
      outletId: row.outlet_id,
      outletCode: row.outlet_code,
      tradeName: row.trade_name,
      outletType: row.outlet_type,
      city: row.city,
      setupCompleted: row.setup_completed_at !== null,
      title: row.title,
      isOwner: false,
      permissions: row.permissions,
      maxDiscountBps: row.max_discount_bps,
      maxVoidMinor: Number(row.max_void_minor),
      hasWebAccess: row.permissions.includes('web.access'),
      hasPosAccess: row.permissions.includes('pos.access'),
      isPrimary: opts?.primaryOutletId ? row.outlet_id === opts.primaryOutletId : idx === 0,
    }));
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
export async function requireWebAccess(opts?: {
  allowPasswordChangePending?: boolean;
}): Promise<AuthContext> {
  const session = await getRawSession();
  if (!session?.user) {
    redirect('/login');
  }

  const userRes = await pool.query<{
    id: string;
    tenant_id: string | null;
    tenant_name: string | null;
    tenant_active: boolean | null;
    email: string;
    has_real_email: boolean;
    username: string;
    full_name: string;
    phone: string | null;
    platform_role: string;
    is_owner: boolean;
    can_access_multiple_outlets: boolean;
    primary_outlet_id: string | null;
    must_change_password: boolean;
    is_active: boolean;
  }>(
    `SELECT
       u.id, u.tenant_id, t.display_name AS tenant_name, t.is_active AS tenant_active,
       u.email::text AS email, u.has_real_email, u.username, u.full_name, u.phone,
       u.platform_role, u.is_owner, u.can_access_multiple_outlets, u.primary_outlet_id,
       u.must_change_password, u.is_active
     FROM users u
     LEFT JOIN tenants t ON t.id = u.tenant_id
     WHERE u.id = $1`,
    [session.user.id],
  );

  const u = userRes.rows[0];
  if (!u || !u.is_active || !u.tenant_id || u.tenant_active === false) {
    redirect('/login?reason=disabled');
  }

  if (u.must_change_password && !opts?.allowPasswordChangePending) {
    redirect('/setup-account');
  }

  const allAssignments = await loadUserAssignments(u.tenant_id, u.id, {
    isOwner: u.is_owner,
    primaryOutletId: u.primary_outlet_id,
  });
  const webAssignments = allAssignments.filter((a) => a.hasWebAccess);
  if (webAssignments.length === 0) {
    redirect('/login?reason=no_web_access');
  }

  const canAccessMultipleOutlets = u.is_owner || u.can_access_multiple_outlets;
  const primaryOutlet =
    webAssignments.find((a) => a.outletId === u.primary_outlet_id) ?? webAssignments[0]!;

  // First main gate: without `can_access_multiple_outlets`, lock user strictly to primary outlet.
  const visibleAssignments = canAccessMultipleOutlets ? webAssignments : [primaryOutlet];

  const jar = await cookies();
  const preferredId = jar.get(ACTIVE_OUTLET_COOKIE)?.value;
  const activeOutlet =
    visibleAssignments.find((a) => a.outletId === preferredId) ?? primaryOutlet;

  return {
    userId: u.id,
    sessionId: session.session.id,
    tenantId: u.tenant_id,
    tenantName: u.tenant_name ?? 'Restaurant',
    email: u.email,
    hasRealEmail: u.has_real_email,
    username: u.username,
    fullName: u.full_name,
    phone: u.phone,
    platformRole: u.platform_role,
    isOwner: u.is_owner,
    canAccessMultipleOutlets,
    primaryOutletId: primaryOutlet.outletId,
    mustChangePassword: u.must_change_password,
    assignments: visibleAssignments,
    activeOutlet,
  };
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
