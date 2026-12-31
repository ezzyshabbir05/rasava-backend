import { PageHeader } from '@/components/shell/page-header';
import { StaffClient } from '../staff-client';
import { loadStaffData, requireStaffPageContext } from '../load-staff';

export const metadata = { title: 'Presets & Permissions' };

export default async function StaffRolesPage() {
  const { ctx, outlet } = await requireStaffPageContext();
  const data = await loadStaffData(ctx);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Presets & Permissions"
        description="Starter permission templates and full permission registry across Web and POS."
      />
      <StaffClient
        activeOutletId={outlet.outletId}
        actorUserId={ctx.userId}
        actorIsOwner={ctx.isOwner}
        actorCanMultiOutlet={ctx.canAccessMultipleOutlets}
        manageableOutlets={data.manageableOutlets}
        members={data.members}
        defaultTab="roles"
      />
    </div>
  );
}
