import { pool } from '@/db';
import { withTenantTx } from '@/db/rls';
import { canSee, requireOutletPermission, requireWebAccess, type AuthContext } from '@/lib/authz';
import type { ManageableOutlet, MemberView } from './staff-client';

export async function loadStaffData(ctx: AuthContext) {
  const manageableOutlets: ManageableOutlet[] = ctx.assignments
    .filter((a) => canSee(a, 'web.staff.manage'))
    .map((a) => ({
      outletId: a.outletId,
      outletCode: a.outletCode,
      tradeName: a.tradeName,
      city: a.city,
      isOwner: a.isOwner,
      permissions: a.permissions,
      maxDiscountBps: a.maxDiscountBps,
      maxVoidMinor: a.maxVoidMinor,
    }));

  const manageableIds = manageableOutlets.map((o) => o.outletId);

  const usersRes = await pool.query<{
    id: string;
    username: string;
    full_name: string;
    email: string;
    has_real_email: boolean;
    phone: string | null;
    is_owner: boolean;
    can_access_multiple_outlets: boolean;
    primary_outlet_id: string | null;
    is_active: boolean;
  }>(
    `SELECT
       id, username, full_name, email::text AS email, has_real_email, phone,
       is_owner, can_access_multiple_outlets, primary_outlet_id, is_active
     FROM users
     WHERE tenant_id = $1
     ORDER BY is_owner DESC, full_name ASC, username ASC`,
    [ctx.tenantId],
  );

  const accessRows = await withTenantTx(ctx.tenantId, async (client) => {
    if (manageableIds.length === 0) return [];
    const res = await client.query<{
      user_id: string;
      outlet_id: string;
      outlet_code: string;
      trade_name: string;
      title: string;
      max_discount_bps: number;
      max_void_minor: string;
      is_active: boolean;
      permissions: string[];
    }>(
      `SELECT
         uoa.user_id,
         uoa.outlet_id,
         o.outlet_code,
         o.trade_name,
         uoa.title,
         uoa.max_discount_bps,
         uoa.max_void_minor::text AS max_void_minor,
         uoa.is_active,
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
         AND uoa.outlet_id = ANY($2::uuid[])
       GROUP BY uoa.user_id, uoa.outlet_id, o.outlet_code, o.trade_name, uoa.title,
                uoa.max_discount_bps, uoa.max_void_minor, uoa.is_active
       ORDER BY o.trade_name ASC`,
      [ctx.tenantId, manageableIds],
    );
    return res.rows;
  });

  const accessByUser = new Map<string, MemberView['outletAccess']>();
  for (const r of accessRows) {
    const arr = accessByUser.get(r.user_id) ?? [];
    arr.push({
      outletId: r.outlet_id,
      outletCode: r.outlet_code,
      tradeName: r.trade_name,
      title: r.title,
      maxDiscountBps: r.max_discount_bps,
      maxVoidMinor: Number(r.max_void_minor),
      isActive: r.is_active,
      permissions: r.permissions,
      hasWebAccess: r.permissions.includes('web.access'),
      hasPosAccess: r.permissions.includes('pos.access'),
    });
    accessByUser.set(r.user_id, arr);
  }

  // Owners see every user in the tenant (including unassigned).
  // Non-owners only see the Owner (read-only) + users assigned to at least one manageable outlet.
  const members: MemberView[] = usersRes.rows
    .filter((u) => ctx.isOwner || u.is_owner || (accessByUser.get(u.id)?.length ?? 0) > 0)
    .map((u) => ({
      userId: u.id,
      username: u.username,
      fullName: u.full_name,
      email: u.email,
      hasRealEmail: u.has_real_email,
      phone: u.phone,
      isOwner: u.is_owner,
      canAccessMultipleOutlets: u.is_owner || u.can_access_multiple_outlets,
      primaryOutletId: u.primary_outlet_id,
      isActive: u.is_active,
      outletAccess: accessByUser.get(u.id) ?? [],
    }));

  return { manageableOutlets, members };
}

export async function requireStaffPageContext() {
  const base = await requireWebAccess();
  return requireOutletPermission(base.activeOutlet.outletId, 'web.staff.manage');
}
