import type { PoolClient } from 'pg';
import { generateUuidV7 } from './crypto.ts';

/**
 * Idempotently seeds India-first defaults for a tenant & outlet.
 * Direct TS port of `vps/api/src/services/outlet_defaults.rs`.
 */
export async function ensureOutletDefaults(
  client: PoolClient,
  tenantId: string,
  outletId: string,
): Promise<void> {
  await client.query(
    'INSERT INTO outlet_sync_cursors (outlet_id, tenant_id) VALUES ($1, $2) ON CONFLICT (outlet_id) DO NOTHING',
    [outletId, tenantId],
  );
  await client.query(
    'INSERT INTO outlet_settings (outlet_id, tenant_id) VALUES ($1, $2) ON CONFLICT (outlet_id) DO NOTHING',
    [outletId, tenantId],
  );

  for (const [code, label, reqTbl, reqAddr, reqPh, order] of [
    ['DINE_IN', 'Dine-In', true, false, false, 1],
    ['TAKEAWAY', 'Takeaway', false, false, false, 2],
    ['DELIVERY', 'Delivery', false, true, true, 3],
  ] as const) {
    await client.query(
      `INSERT INTO order_channels (id, tenant_id, code, label, requires_table, requires_address, requires_phone, display_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id, code) DO NOTHING`,
      [generateUuidV7(), tenantId, code, label, reqTbl, reqAddr, reqPh, order],
    );
  }

  const otRes = await client.query<{ outlet_type: string }>(
    'SELECT outlet_type::text AS outlet_type FROM outlets WHERE id = $1',
    [outletId],
  );
  const outletType = otRes.rows[0]?.outlet_type ?? 'DINE_IN';
  const dineInDefault = !['CLOUD_KITCHEN', 'QSR', 'BAKERY'].includes(outletType);

  for (const [code, order, enabled] of [
    ['DINE_IN', 1, dineInDefault],
    ['TAKEAWAY', 2, true],
    ['DELIVERY', 3, true],
  ] as const) {
    await client.query(
      `INSERT INTO outlet_order_channels (outlet_id, order_channel_code, tenant_id, is_enabled, display_order)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (outlet_id, order_channel_code) DO NOTHING`,
      [outletId, code, tenantId, enabled, order],
    );
  }

  for (const [code, name, isCredit, reqRef, reqCust, order] of [
    ['CASH', 'Cash', false, false, false, 1],
    ['UPI', 'UPI', false, true, false, 2],
    ['CARD', 'Card', false, true, false, 3],
    ['CREDIT', 'Credit / Khata', true, false, true, 4],
    ['COMP', 'Complimentary', false, false, false, 5],
  ] as const) {
    await client.query(
      `INSERT INTO payment_methods (id, tenant_id, code, name, is_credit_account, requires_reference, requires_customer, display_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id, code) DO NOTHING`,
      [generateUuidV7(), tenantId, code, name, isCredit, reqRef, reqCust, order],
    );
    await client.query(
      `INSERT INTO outlet_payment_methods (outlet_id, payment_method_code, tenant_id, is_enabled, display_order)
       VALUES ($1, $2, $3, TRUE, $4)
       ON CONFLICT (outlet_id, payment_method_code) DO NOTHING`,
      [outletId, code, tenantId, order],
    );
  }

  for (const [code, name, order] of [
    ['MAIN', 'Main Kitchen', 1],
    ['TANDOOR', 'Tandoor', 2],
    ['BAR', 'Bar & Beverages', 3],
    ['DESSERT', 'Desserts', 4],
  ] as const) {
    await client.query(
      `INSERT INTO kitchen_stations (id, tenant_id, outlet_id, code, name, display_order)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (outlet_id, code) DO NOTHING`,
      [generateUuidV7(), tenantId, outletId, code, name, order],
    );
  }

  for (const [reason, order] of [
    ['Guest changed mind', 1],
    ['Wrong item punched', 2],
    ['Out of stock', 3],
    ['Duplicate order', 4],
    ['Delayed preparation', 5],
  ] as const) {
    await client.query(
      `INSERT INTO cancellation_reasons (id, tenant_id, reason, display_order)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, reason) DO NOTHING`,
      [generateUuidV7(), tenantId, reason, order],
    );
  }

  const presetRes = await client.query<{ cnt: string }>(
    'SELECT COUNT(*)::text AS cnt FROM cooking_instruction_presets WHERE tenant_id = $1 AND outlet_id IS NULL',
    [tenantId],
  );
  if (Number(presetRes.rows[0]?.cnt ?? 0) === 0) {
    const labels = ['Jain', 'No Onion / Garlic', 'Less Spicy', 'Extra Spicy', 'No Sugar', 'Kids Mild'];
    for (let i = 0; i < labels.length; i++) {
      await client.query(
        'INSERT INTO cooking_instruction_presets (id, tenant_id, outlet_id, label, display_order) VALUES ($1, $2, NULL, $3, $4)',
        [generateUuidV7(), tenantId, labels[i], i + 1],
      );
    }
  }

  const starterRoles: Array<[string, string, boolean, string[], number, number]> = [
    ['Owner', 'Full control across every outlet action', true, [], 10_000, 100_000_000],
    [
      'Manager',
      'Daily ops, discounts, voids, refunds & reports',
      false,
      [
        'web.access', 'web.overview.view', 'web.operations.view', 'web.menu.manage',
        'web.inventory.manage', 'web.procurement.manage', 'web.reports.view',
        'web.crm.manage', 'web.floorplan.manage', 'web.audit.view',
        'pos.access', 'pos.order', 'pos.settle', 'pos.reprint', 'pos.reopen',
        'pos.discount', 'pos.waive_charge', 'pos.comp', 'pos.void_item',
        'pos.cancel_bill', 'pos.refund', 'kds.manage', 'customers.manage',
        'reservations.manage', 'menu.manage', 'inventory.manage', 'reports.view', 'settings.manage',
      ],
      5_000,
      500_000,
    ],
    [
      'Biller',
      'Order punching, billing & payments',
      false,
      ['pos.access', 'pos.order', 'pos.settle', 'pos.reprint', 'pos.discount', 'customers.manage', 'reservations.manage'],
      1_000,
      0,
    ],
    ['Captain', 'Table orders & KOT punching', false, ['pos.access', 'pos.order', 'kds.manage', 'reservations.manage'], 0, 0],
    ['Chef', 'Kitchen Display (KDS) only', false, ['pos.access', 'kds.manage'], 0, 0],
  ];

  for (const [name, desc, isOwner, perms, maxDisc, maxVoid] of starterRoles) {
    const rRes = await client.query<{ id: string }>(
      `INSERT INTO staff_roles (id, tenant_id, name, description, is_owner_role, max_discount_bps, max_void_minor)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, name) DO NOTHING
       RETURNING id`,
      [generateUuidV7(), tenantId, name, desc, isOwner, maxDisc, maxVoid],
    );
    const roleId = rRes.rows[0]?.id;
    if (roleId && !isOwner) {
      for (const code of perms) {
        await client.query(
          'INSERT INTO staff_role_permissions (role_id, permission_code, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [roleId, code, tenantId],
        );
      }
    }
  }
}
