'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { bumpCursorAndNotify, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import type { ActionResult } from './auth-actions';

const sectionSchema = z.object({
  outletId: z.string().uuid(),
  name: z.string().trim().min(1, 'Section name is required.').max(64),
});

export async function createSectionAction(
  input: z.infer<typeof sectionSchema>,
): Promise<ActionResult> {
  const parsed = sectionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.floorplan.manage');
  try {
    await withTenantTx(ctx.tenantId, async (client) => {
      await client.query(
        'INSERT INTO floor_sections (tenant_id, outlet_id, name, display_order) VALUES ($1, $2, $3, 1)',
        [ctx.tenantId, parsed.data.outletId, parsed.data.name],
      );
      await bumpCursorAndNotify(client, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
    });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      return { ok: false, error: 'A section with that name already exists.' };
    }
    throw err;
  }
  revalidatePath('/floorplan');
  return { ok: true, message: 'Section created.' };
}

const tableSchema = z.object({
  outletId: z.string().uuid(),
  sectionId: z.string().uuid().nullable().optional(),
  tableCode: z.string().trim().min(1, 'Table code is required.').max(16),
  seatCapacity: z.number().int().min(1).max(50).nullable().optional(),
});

export async function createTableAction(
  input: z.infer<typeof tableSchema>,
): Promise<ActionResult> {
  const parsed = tableSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.floorplan.manage');
  const code = parsed.data.tableCode.toUpperCase();
  try {
    await withTenantTx(ctx.tenantId, async (client) => {
      await client.query(
        `INSERT INTO dining_tables (tenant_id, outlet_id, section_id, table_code, seat_capacity, display_order)
         VALUES ($1, $2, $3, $4, $5, 1)`,
        [
          ctx.tenantId,
          parsed.data.outletId,
          parsed.data.sectionId ?? null,
          code,
          parsed.data.seatCapacity ?? 4,
        ],
      );
      await bumpCursorAndNotify(client, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
    });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      return { ok: false, error: `Table "${code}" already exists.` };
    }
    throw err;
  }
  revalidatePath('/floorplan');
  return { ok: true, message: `Table ${code} added.` };
}

export async function toggleTableActiveAction(
  outletId: string,
  tableId: string,
  isActive: boolean,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.floorplan.manage');
  await withTenantTx(ctx.tenantId, async (client) => {
    await client.query(
      'UPDATE dining_tables SET is_active = $3, version = version + 1 WHERE id = $1 AND outlet_id = $2',
      [tableId, outletId, isActive],
    );
    await bumpCursorAndNotify(client, ctx.tenantId, outletId, 'tables_version', 'TABLES_UPDATED');
  });
  revalidatePath('/floorplan');
  return { ok: true };
}
