import { requireOutletPermission } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { StaffClient, type MemberView, type RoleView } from './staff-client';

export const metadata = { title: 'Team & Roles' };

export default async function StaffPage() {
  const { ctx, outlet } = await requireOutletPermission(
    (await import('@/lib/authz').then((m) => m.requireWebAccess())).activeOutlet.outletId,
    'web.staff.manage',
  );

  const data = await withTenantTx(ctx.tenantId, async (client) => {
    const rolesRes = await client.query<{
      id: string;
      name: string;
      description: string;
      is_owner_role: boolean;
      max_discount_bps: number;
      max_void_minor: string;
      member_count: string;
      permissions: string[];
    }>(
      `SELECT
         r.id, r.name, r.description, r.is_owner_role,
         r.max_discount_bps, r.max_void_minor::text AS max_void_minor,
         COUNT(DISTINCT uoa.id)::text AS member_count,
         COALESCE(
           ARRAY_AGG(DISTINCT p.permission_code) FILTER (WHERE p.permission_code IS NOT NULL),
           ARRAY[]::text[]
         ) AS permissions
       FROM staff_roles r
       LEFT JOIN user_outlet_assignments uoa
         ON uoa.role_id = r.id AND uoa.tenant_id = r.tenant_id AND uoa.outlet_id = $2
       LEFT JOIN staff_role_permissions p
         ON p.role_id = r.id AND p.tenant_id = r.tenant_id
       WHERE r.tenant_id = $1
       GROUP BY r.id
       ORDER BY r.is_owner_role DESC, r.name ASC`,
      [ctx.tenantId, outlet.outletId],
    );

    const membersRes = await client.query<{
      user_id: string;
      username: string;
      full_name: string;
      email: string;
      has_real_email: boolean;
      phone: string | null;
      role_id: string;
      role_name: string;
      is_owner_role: boolean;
      is_active: boolean;
      permissions: string[];
    }>(
      `SELECT
         u.id AS user_id,
         u.username,
         u.full_name,
         u.email::text AS email,
         u.has_real_email,
         u.phone,
         r.id AS role_id,
         r.name AS role_name,
         r.is_owner_role,
         (u.is_active AND uoa.is_active) AS is_active,
         COALESCE(
           ARRAY_AGG(p.permission_code) FILTER (WHERE p.permission_code IS NOT NULL),
           ARRAY[]::text[]
         ) AS permissions
       FROM user_outlet_assignments uoa
       JOIN users u ON u.id = uoa.user_id
       JOIN staff_roles r ON r.id = uoa.role_id AND r.tenant_id = uoa.tenant_id
       LEFT JOIN staff_role_permissions p ON p.role_id = r.id AND p.tenant_id = r.tenant_id
       WHERE uoa.tenant_id = $1 AND uoa.outlet_id = $2
       GROUP BY u.id, r.id, uoa.is_active
       ORDER BY u.full_name ASC, u.username ASC`,
      [ctx.tenantId, outlet.outletId],
    );

    const roles: RoleView[] = rolesRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      isOwnerRole: r.is_owner_role,
      permissions: r.permissions,
      maxDiscountBps: r.max_discount_bps,
      maxVoidMinor: Number(r.max_void_minor),
      memberCount: Number(r.member_count),
    }));

    const members: MemberView[] = membersRes.rows.map((m) => ({
      userId: m.user_id,
      username: m.username,
      fullName: m.full_name,
      email: m.email,
      hasRealEmail: m.has_real_email,
      phone: m.phone,
      roleId: m.role_id,
      roleName: m.role_name,
      isOwnerRole: m.is_owner_role,
      hasWebAccess: m.is_owner_role || m.permissions.includes('web.access'),
      hasPosAccess: m.is_owner_role || m.permissions.includes('pos.access'),
      isActive: m.is_active,
    }));

    return { roles, members };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Team & Roles"
        description="Unified universal user accounts. Toggle Web Dashboard Access and POS Terminal Access per role."
      />
      <StaffClient
        outletId={outlet.outletId}
        actorIsOwner={outlet.isOwnerRole}
        members={data.members}
        roles={data.roles}
      />
    </div>
  );
}
