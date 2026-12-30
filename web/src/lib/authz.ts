import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { auth } from './auth';
import { pool } from '@/db';
import { withTenantTx } from '@/db/rls';
import { hasPermission, type PermissionCode } from './permissions';

export const ACTIVE_OUTLET_COOKIE = 'rasava_active_outlet';

export interface OutletAssignmentSummary {
  outletId: string;
  outletCode: string;
  tradeName: string;
  outletType: string;
  city: string;
  setupCompleted: boolean;
  roleId: string;
  roleName: string;
  isOwnerRole: boolean;
  permissions: string[];
  maxDiscountBps: number;
  maxVoidMinor: number;
  hasWebAccess: boolean;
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
  mustChangePassword: boolean;
  assignments: OutletAssignmentSummary[];
  activeOutlet: OutletAssignmentSummary;
}

export async function getRawSession() {
  const hdrs = await headers();
  return auth.api.getSession({ headers: hdrs });
}

export async function loadUserAssignments(
  tenantId: string,
  userId: string,
): Promise<OutletAssignmentSummary[]> {
  return withTenantTx(tenantId, async (client) => {
    const res = await client.query<{
      outlet_id: string;
      outlet_code: string;
      trade_name: string;
      outlet_type: string;
      city: string;
      setup_completed_at: Date | null;
      role_id: string;
      role_name: string;
      is_owner_role: boolean;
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
         r.id AS role_id,
         r.name AS role_name,
         r.is_owner_role,
         r.max_discount_bps,
         r.max_void_minor::text AS max_void_minor,
         COALESCE(
           ARRAY_AGG(p.permission_code) FILTER (WHERE p.permission_code IS NOT NULL),
           ARRAY[]::text[]
         ) AS permissions
       FROM user_outlet_assignments uoa
       JOIN outlets o ON o.id = uoa.outlet_id AND o.tenant_id = uoa.tenant_id
       JOIN staff_roles r ON r.id = uoa.role_id AND r.tenant_id = uoa.tenant_id
       LEFT JOIN staff_role_permissions p ON p.role_id = r.id AND p.tenant_id = r.tenant_id
       WHERE uoa.tenant_id = $1
         AND uoa.user_id = $2
         AND uoa.is_active = TRUE
         AND o.is_active = TRUE
       GROUP BY o.id, r.id
       ORDER BY o.trade_name ASC`,
      [tenantId, userId],
    );

    return res.rows.map((row) => ({
      outletId: row.outlet_id,
      outletCode: row.outlet_code,
      tradeName: row.trade_name,
      outletType: row.outlet_type,
      city: row.city,
      setupCompleted: row.setup_completed_at !== null,
      roleId: row.role_id,
      roleName: row.role_name,
      isOwnerRole: row.is_owner_role,
      permissions: row.permissions,
      maxDiscountBps: row.max_discount_bps,
      maxVoidMinor: Number(row.max_void_minor),
      hasWebAccess: row.is_owner_role || row.permissions.includes('web.access'),
    }));
  });
}

/**
 * Checks whether a user account is currently allowed to enter the web dashboard.
 * Used both right after sign-in and inside every Server Component / Server Action.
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
    must_change_password: boolean;
    is_active: boolean;
  }>(
    `SELECT
       u.id, u.tenant_id, t.display_name AS tenant_name, t.is_active AS tenant_active,
       u.email::text AS email, u.has_real_email, u.username, u.full_name, u.phone,
       u.platform_role, u.must_change_password, u.is_active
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

  const allAssignments = await loadUserAssignments(u.tenant_id, u.id);
  const webAssignments = allAssignments.filter((a) => a.hasWebAccess);
  if (webAssignments.length === 0) {
    redirect('/login?reason=no_web_access');
  }

  const jar = await cookies();
  const preferredId = jar.get(ACTIVE_OUTLET_COOKIE)?.value;
  const activeOutlet =
    webAssignments.find((a) => a.outletId === preferredId) ?? webAssignments[0]!;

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
    mustChangePassword: u.must_change_password,
    assignments: webAssignments,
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
  if (!hasPermission(outlet.isOwnerRole, outlet.permissions, perm)) {
    throw new AuthorizationError(
      'PERMISSION_DENIED',
      'Your role does not have permission to perform this action.',
    );
  }
  return { ctx, outlet };
}

export function canSee(outlet: OutletAssignmentSummary, perm: PermissionCode): boolean {
  return hasPermission(outlet.isOwnerRole, outlet.permissions, perm);
}
