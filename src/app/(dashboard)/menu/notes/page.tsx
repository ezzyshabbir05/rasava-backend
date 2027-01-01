import { and, asc, eq } from 'drizzle-orm';
import { cookingInstructionPresets } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { NotesPresetsClient } from './notes-client';

export const metadata = { title: 'Special Notes Presets' };

export default async function MenuNotesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const presets = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: cookingInstructionPresets.id,
        label: cookingInstructionPresets.label,
      })
      .from(cookingInstructionPresets)
      .where(
        and(
          eq(cookingInstructionPresets.outletId, outlet.outletId),
          eq(cookingInstructionPresets.isActive, true),
        ),
      )
      .orderBy(asc(cookingInstructionPresets.displayOrder), asc(cookingInstructionPresets.label)),
  );

  return <NotesPresetsClient outletId={outlet.outletId} presets={presets} />;
}
