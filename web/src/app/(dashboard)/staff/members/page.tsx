import { PageHeader } from '@/components/shell/page-header';
import { StaffClient } from '../staff-client';
import { loadStaffData, requireStaffPageContext } from '../load-staff';

export const metadata = { title: 'Team Roster' };

export default async function StaffMembersPage() {
  const { ctx, outlet } = await requireStaffPageContext();
  const data = await loadStaffData(ctx.tenantId, outlet.outletId);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Team Roster"
        description="Universal accounts that work across both the web dashboard and offline POS."
      />
      <StaffClient
        outletId={outlet.outletId}
        actorIsOwner={outlet.isOwnerRole}
        members={data.members}
        roles={data.roles}
        defaultTab="members"
      />
    </div>
  );
}
