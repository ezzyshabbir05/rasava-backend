import { PageHeader } from '@/components/shell/page-header';
import { StaffClient } from '../staff-client';
import { loadStaffData, requireStaffPageContext } from '../load-staff';

export const metadata = { title: 'Roles & Permissions' };

export default async function StaffRolesPage() {
  const { ctx, outlet } = await requireStaffPageContext();
  const data = await loadStaffData(ctx.tenantId, outlet.outletId);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Roles & Permissions"
        description="Toggle Web Dashboard Access, POS Terminal Access, modules, and financial caps."
      />
      <StaffClient
        outletId={outlet.outletId}
        actorIsOwner={outlet.isOwnerRole}
        members={data.members}
        roles={data.roles}
        defaultTab="roles"
      />
    </div>
  );
}
