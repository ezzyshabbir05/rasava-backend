'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { diningTables, floorSections } from '@/db/schema';
import { bumpCursorAndNotify, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import type { ActionResult } from './auth-actions';

function getPgCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
}

function revalidateFloorplan() {
  revalidatePath('/tables');
  revalidatePath('/sections');
}

const sectionSchema = z.object({
  outletId: z.string().uuid(),
  name: z.string().trim().min(1, 'Section name is required.').max(64),
});

export async function createSectionAction(
  input: z.infer<typeof sectionSchema>,
): Promise<ActionResult & { id?: string }> {
  const parsed = sectionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.floorplan.manage');
  try {
    const id = await withTenantTx(ctx.tenantId, async (tx) => {
      const [maxRow] = await tx
        .select({ m: sql<number>`COALESCE(MAX(${floorSections.displayOrder}), 0)::int` })
        .from(floorSections)
        .where(eq(floorSections.outletId, parsed.data.outletId));
      const [inserted] = await tx
        .insert(floorSections)
        .values({
          tenantId: ctx.tenantId,
          outletId: parsed.data.outletId,
          name: parsed.data.name,
          displayOrder: Number(maxRow?.m ?? 0) + 1,
        })
        .returning({ id: floorSections.id });
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
      return inserted.id;
    });
    revalidateFloorplan();
    return { ok: true, id, message: 'Section created.' };
  } catch (err) {
    if (getPgCode(err) === '23505') {
      return { ok: false, error: 'A section with that name already exists.' };
    }
    throw err;
  }
}

const updateSectionSchema = z.object({
  outletId: z.string().uuid(),
  sectionId: z.string().uuid(),
  name: z.string().trim().min(1, 'Section name is required.').max(64),
  isActive: z.boolean(),
});

export async function updateSectionAction(
  input: z.infer<typeof updateSectionSchema>,
): Promise<ActionResult> {
  const parsed = updateSectionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid section update.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.floorplan.manage');
  try {
    const res = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      const updated = await tx
        .update(floorSections)
        .set({
          name: parsed.data.name,
          isActive: parsed.data.isActive,
          version: sql`${floorSections.version} + 1`,
        })
        .where(
          and(
            eq(floorSections.id, parsed.data.sectionId),
            eq(floorSections.outletId, parsed.data.outletId),
          ),
        )
        .returning({ id: floorSections.id });
      if (updated.length === 0) return { ok: false, error: 'Section not found.' };
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
      return { ok: true, message: 'Section updated.' };
    });
    if (res.ok) revalidateFloorplan();
    return res;
  } catch (err) {
    if (getPgCode(err) === '23505') {
      return { ok: false, error: 'A section with that name already exists.' };
    }
    throw err;
  }
}

const deleteSectionSchema = z.object({
  outletId: z.string().uuid(),
  sectionId: z.string().uuid(),
});

export async function deleteSectionAction(
  outletId: string,
  sectionId: string,
): Promise<ActionResult> {
  const parsed = deleteSectionSchema.safeParse({ outletId, sectionId });
  if (!parsed.success) return { ok: false, error: 'Invalid section.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.floorplan.manage');
  try {
    const res = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      const [existing] = await tx
        .select({ id: floorSections.id, name: floorSections.name })
        .from(floorSections)
        .where(
          and(
            eq(floorSections.id, parsed.data.sectionId),
            eq(floorSections.outletId, parsed.data.outletId),
          ),
        )
        .limit(1);
      if (!existing) return { ok: false, error: 'Section not found.' };

      // dining_tables.section_id uses ON DELETE RESTRICT — move tables to Unassigned first
      await tx
        .update(diningTables)
        .set({ sectionId: null, version: sql`${diningTables.version} + 1` })
        .where(
          and(
            eq(diningTables.sectionId, parsed.data.sectionId),
            eq(diningTables.outletId, parsed.data.outletId),
          ),
        );

      await tx
        .delete(floorSections)
        .where(
          and(
            eq(floorSections.id, parsed.data.sectionId),
            eq(floorSections.outletId, parsed.data.outletId),
          ),
        );

      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
      return { ok: true, message: `Section "${existing.name}" deleted.` };
    });
    if (res.ok) {
      revalidateFloorplan();
      revalidatePath('/channels');
    }
    return res;
  } catch (err) {
    if (getPgCode(err) === '23503') {
      return { ok: false, error: 'This section is referenced by other records and cannot be deleted.' };
    }
    throw err;
  }
}

const reorderSchema = z.object({
  outletId: z.string().uuid(),
  orderedIds: z.array(z.string().uuid()).min(1).max(200),
});

export async function reorderSectionsAction(
  outletId: string,
  orderedIds: string[],
): Promise<ActionResult> {
  const parsed = reorderSchema.safeParse({ outletId, orderedIds });
  if (!parsed.success) return { ok: false, error: 'Invalid section order.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.floorplan.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    for (let i = 0; i < parsed.data.orderedIds.length; i += 1) {
      await tx
        .update(floorSections)
        .set({ displayOrder: i + 1, version: sql`${floorSections.version} + 1` })
        .where(
          and(
            eq(floorSections.id, parsed.data.orderedIds[i]),
            eq(floorSections.outletId, parsed.data.outletId),
          ),
        );
    }
    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
  });
  revalidateFloorplan();
  return { ok: true, message: 'Section order saved.' };
}

const tableSchema = z.object({
  outletId: z.string().uuid(),
  sectionId: z.string().uuid().nullable().optional(),
  tableCode: z.string().trim().min(1, 'Table code is required.').max(16),
  seatCapacity: z.number().int().min(1).max(500).nullable().optional(),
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
            ),
          )
          .limit(1);
        if (!sec) {
          return { ok: false, error: 'Selected section does not exist.' };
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
    if (res.ok) revalidateFloorplan();
    return res;
  } catch (err) {
    if (getPgCode(err) === '23505') {
      return { ok: false, error: `Table "${code}" already exists.` };
    }
    throw err;
  }
}

const bulkTableSchema = z.object({
  outletId: z.string().uuid(),
  sectionId: z.string().uuid().nullable().optional(),
  prefix: z.string().trim().max(12),
  startNumber: z.number().int().min(1).max(999),
  count: z.number().int().min(1).max(50),
  seatCapacity: z.number().int().min(1).max(500),
  padZero: z.boolean().default(false),
});

export async function bulkCreateTablesAction(
  input: z.infer<typeof bulkTableSchema>,
): Promise<ActionResult> {
  const parsed = bulkTableSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid bulk table configuration.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.floorplan.manage');

  const prefix = parsed.data.prefix.trim().toUpperCase();
  const candidates: string[] = [];
  for (let i = 0; i < parsed.data.count; i += 1) {
    const num = parsed.data.startNumber + i;
    const suffix = parsed.data.padZero ? String(num).padStart(2, '0') : String(num);
    const code = `${prefix}${suffix}`.trim().toUpperCase();
    if (code.length < 1 || code.length > 16) {
      return { ok: false, error: `Generated code "${code}" exceeds 16 characters.` };
    }
    candidates.push(code);
  }

  const res = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
    if (parsed.data.sectionId) {
      const [sec] = await tx
        .select({ id: floorSections.id })
        .from(floorSections)
        .where(
          and(
            eq(floorSections.id, parsed.data.sectionId),
            eq(floorSections.outletId, parsed.data.outletId),
          ),
        )
        .limit(1);
      if (!sec) {
        return { ok: false, error: 'Selected section does not exist.' };
      }
    }

    const existingRows = await tx
      .select({ tableCode: diningTables.tableCode })
      .from(diningTables)
      .where(
        and(
          eq(diningTables.outletId, parsed.data.outletId),
          inArray(diningTables.tableCode, candidates),
        ),
      );
    const existingSet = new Set(existingRows.map((r) => r.tableCode.toUpperCase()));
    const toCreate = candidates.filter((c) => !existingSet.has(c));

    if (toCreate.length === 0) {
      return { ok: false, error: 'All generated table codes already exist.' };
    }

    const [maxRow] = await tx
      .select({ m: sql<number>`COALESCE(MAX(${diningTables.displayOrder}), 0)::int` })
      .from(diningTables)
      .where(eq(diningTables.outletId, parsed.data.outletId));
    let nextOrder = Number(maxRow?.m ?? 0) + 1;

    await tx.insert(diningTables).values(
      toCreate.map((tableCode) => ({
        tenantId: ctx.tenantId,
        outletId: parsed.data.outletId,
        sectionId: parsed.data.sectionId ?? null,
        tableCode,
        seatCapacity: parsed.data.seatCapacity,
        displayOrder: nextOrder++,
      })),
    );

    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');

    const skipped = candidates.length - toCreate.length;
    const msg =
      skipped > 0
        ? `Added ${toCreate.length} table(s). Skipped ${skipped} existing.`
        : `Added ${toCreate.length} table(s).`;
    return { ok: true, message: msg };
  });

  if (res.ok) revalidateFloorplan();
  return res;
}

const updateTableSchema = z.object({
  outletId: z.string().uuid(),
  tableId: z.string().uuid(),
  sectionId: z.string().uuid().nullable(),
  tableCode: z.string().trim().min(1, 'Table code is required.').max(16),
  seatCapacity: z.number().int().min(1).max(500),
  isActive: z.boolean(),
});

export async function updateTableAction(
  input: z.infer<typeof updateTableSchema>,
): Promise<ActionResult> {
  const parsed = updateTableSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid table update.' };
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
            ),
          )
          .limit(1);
        if (!sec) {
          return { ok: false, error: 'Selected section does not exist.' };
        }
      }
      const updated = await tx
        .update(diningTables)
        .set({
          sectionId: parsed.data.sectionId,
          tableCode: code,
          seatCapacity: parsed.data.seatCapacity,
          isActive: parsed.data.isActive,
          version: sql`${diningTables.version} + 1`,
        })
        .where(
          and(
            eq(diningTables.id, parsed.data.tableId),
            eq(diningTables.outletId, parsed.data.outletId),
          ),
        )
        .returning({ id: diningTables.id });
      if (updated.length === 0) return { ok: false, error: 'Table not found.' };
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
      return { ok: true, message: `Table ${code} updated.` };
    });
    if (res.ok) revalidateFloorplan();
    return res;
  } catch (err) {
    if (getPgCode(err) === '23505') {
      return { ok: false, error: `Table "${code}" already exists.` };
    }
    throw err;
  }
}

export async function reorderTablesAction(
  outletId: string,
  orderedIds: string[],
): Promise<ActionResult> {
  const parsed = reorderSchema.safeParse({ outletId, orderedIds });
  if (!parsed.success) return { ok: false, error: 'Invalid table order.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.floorplan.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    for (let i = 0; i < parsed.data.orderedIds.length; i += 1) {
      await tx
        .update(diningTables)
        .set({ displayOrder: i + 1, version: sql`${diningTables.version} + 1` })
        .where(
          and(
            eq(diningTables.id, parsed.data.orderedIds[i]),
            eq(diningTables.outletId, parsed.data.outletId),
          ),
        );
    }
    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
  });
  revalidateFloorplan();
  return { ok: true, message: 'Table order saved.' };
}

const deleteTableSchema = z.object({
  outletId: z.string().uuid(),
  tableId: z.string().uuid(),
});

export async function deleteTableAction(
  outletId: string,
  tableId: string,
): Promise<ActionResult> {
  const parsed = deleteTableSchema.safeParse({ outletId, tableId });
  if (!parsed.success) return { ok: false, error: 'Invalid table.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.floorplan.manage');
  try {
    const res = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      const deleted = await tx
        .delete(diningTables)
        .where(
          and(
            eq(diningTables.id, parsed.data.tableId),
            eq(diningTables.outletId, parsed.data.outletId),
          ),
        )
        .returning({ tableCode: diningTables.tableCode });
      if (deleted.length === 0) return { ok: false, error: 'Table not found.' };
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
      return { ok: true, message: `Table ${deleted[0].tableCode} deleted.` };
    });
    if (res.ok) revalidateFloorplan();
    return res;
  } catch (err) {
    if (getPgCode(err) === '23503') {
      return {
        ok: false,
        error: 'This table has linked order history. Hide it instead of deleting.',
      };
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
      .returning({ id: diningTables.id, tableCode: diningTables.tableCode });
    if (updated.length === 0) return { ok: false, error: 'Table not found.' };
    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'tables_version', 'TABLES_UPDATED');
    return {
      ok: true,
      message: parsed.data.isActive
        ? `Table ${updated[0].tableCode} is now visible on POS.`
        : `Table ${updated[0].tableCode} hidden from POS.`,
    };
  });
  if (res.ok) revalidateFloorplan();
  return res;
}
