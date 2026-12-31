'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { diningTables, floorSections } from '@/db/schema';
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
    await withTenantTx(ctx.tenantId, async (tx) => {
      await tx.insert(floorSections).values({
        tenantId: ctx.tenantId,
        outletId: parsed.data.outletId,
        name: parsed.data.name,
        displayOrder: 1,
      });
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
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
    await withTenantTx(ctx.tenantId, async (tx) => {
      await tx.insert(diningTables).values({
        tenantId: ctx.tenantId,
        outletId: parsed.data.outletId,
        sectionId: parsed.data.sectionId ?? null,
        tableCode: code,
        seatCapacity: parsed.data.seatCapacity ?? 4,
        displayOrder: 1,
      });
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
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
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(diningTables)
      .set({ isActive, version: sql`${diningTables.version} + 1` })
      .where(and(eq(diningTables.id, tableId), eq(diningTables.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'tables_version', 'TABLES_UPDATED');
  });
  revalidatePath('/floorplan');
  return { ok: true };
}
