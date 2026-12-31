import { PageHeader } from '@/components/shell/page-header';
import { StaffClient } from '../staff-client';
import { loadStaffData, requireStaffPageContext } from '../load-staff';

export const metadata = { title: 'Team Roster' };

export default async function StaffMembersPage() {
  const { ctx, outlet } = await requireStaffPageContext();
  const data = await loadStaffData(ctx);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Team & Outlet Access"
        description="Universal accounts with explicit multi-outlet visibility and per-outlet Web/POS permissions."
      />
      <StaffClient
        activeOutletId={outlet.outletId}
        actorUserId={ctx.userId}
        actorIsOwner={ctx.isOwner}
        actorCanMultiOutlet={ctx.canAccessMultipleOutlets}
        manageableOutlets={data.manageableOutlets}
        members={data.members}
        defaultTab="members"
      />
    </div>
  );
}
