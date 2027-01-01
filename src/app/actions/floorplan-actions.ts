'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { diningTables, floorSections } from '@/db/schema';
import { bumpCursorAndNotify, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import type { ActionResult } from './auth-actions';

function getPgCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
}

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
      const [maxRow] = await tx
        .select({ m: sql<number>`COALESCE(MAX(${floorSections.displayOrder}), 0)::int` })
        .from(floorSections)
        .where(eq(floorSections.outletId, parsed.data.outletId));
      await tx.insert(floorSections).values({
        tenantId: ctx.tenantId,
        outletId: parsed.data.outletId,
        name: parsed.data.name,
        displayOrder: Number(maxRow?.m ?? 0) + 1,
      });
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
    });
  } catch (err) {
    if (getPgCode(err) === '23505') {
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
    const res = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      if (parsed.data.sectionId) {
        const [sec] = await tx
          .select({ id: floorSections.id })
          .from(floorSections)
          .where(
            and(
              eq(floorSections.id, parsed.data.sectionId),
              eq(floorSections.outletId, parsed.data.outletId),
              eq(floorSections.isActive, true),
            ),
          )
          .limit(1);
        if (!sec) {
          return { ok: false, error: 'Selected section does not exist or is inactive.' };
        }
      }
      const [maxRow] = await tx
        .select({ m: sql<number>`COALESCE(MAX(${diningTables.displayOrder}), 0)::int` })
        .from(diningTables)
        .where(eq(diningTables.outletId, parsed.data.outletId));
      await tx.insert(diningTables).values({
        tenantId: ctx.tenantId,
        outletId: parsed.data.outletId,
        sectionId: parsed.data.sectionId ?? null,
        tableCode: code,
        seatCapacity: parsed.data.seatCapacity ?? 4,
        displayOrder: Number(maxRow?.m ?? 0) + 1,
      });
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
      return { ok: true, message: `Table ${code} added.` };
    });
    if (res.ok) revalidatePath('/floorplan');
    return res;
  } catch (err) {
    if (getPgCode(err) === '23505') {
      return { ok: false, error: `Table "${code}" already exists.` };
    }
    throw err;
  }
}

const toggleTableSchema = z.object({
  outletId: z.string().uuid(),
  tableId: z.string().uuid(),
  isActive: z.boolean(),
});

export async function toggleTableActiveAction(
  outletId: string,
  tableId: string,
  isActive: boolean,
): Promise<ActionResult> {
  const parsed = toggleTableSchema.safeParse({ outletId, tableId, isActive });
  if (!parsed.success) return { ok: false, error: 'Invalid table update.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.floorplan.manage');
  const res = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
    const updated = await tx
      .update(diningTables)
      .set({ isActive: parsed.data.isActive, version: sql`${diningTables.version} + 1` })
      .where(and(eq(diningTables.id, parsed.data.tableId), eq(diningTables.outletId, parsed.data.outletId)))
      .returning({ id: diningTables.id });
    if (updated.length === 0) return { ok: false, error: 'Table not found.' };
    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
    return { ok: true };
  });
  if (res.ok) revalidatePath('/floorplan');
  return res;
}
