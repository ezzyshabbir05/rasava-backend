/**
 * Complete, idempotent development seed script for Rasava Meridian:
 *   • 1 Tenant (RASAVA)
 *   • 2 Outlets (IND1 Indiranagar, KOR1 Koramangala) with India-first defaults
 *   • 4 Universal accounts (2-scope RBAC + strict POS hash-sync minimization)
 *   • Floorplan (Main Dining T1–T6, Rooftop R1–R4) & Menu (4 categories, 10 dishes)
 *   • Suppliers (3), Inventory items (6 per outlet, incl. low-stock alerts), POs (2), GRN (1)
 *   • Customers (3 per outlet) & Khata ledger entries
 *   • Orders (6 per outlet: closed/open/billed), Order Items, KOTs, Invoices, Payments
 *   • Closed Cash Shift + Day-End (Z) Report per outlet
 *
 * Seeded Login Credentials:
 *   • @owner       (owner@rasava.in)     / Rasava@1234  — Immutable Owner · All Outlets · Web + POS
 *   • @manager1    (manager1@rasava.in)  / Manager@123  — Multi-Outlet · IND1 Full · KOR1 Reports Only
 *   • @accountant1 (accounts@rasava.in)  / Account@123  — Multi-Outlet · Web Only (never synced to POS)
 *   • @biller1     (synthetic email)     / Biller@123   — IND1 Only · POS Only
 *
 * Run: DATABASE_URL=postgres://... node --experimental-strip-types src/db/seed.ts
 */
import { hash as argon2Hash } from '@node-rs/argon2';
import { Pool, type PoolClient } from 'pg';
import { ensureOutletDefaults } from '../lib/station/outlet-defaults.ts';

const ARGON2_OPTS = {
  algorithm: 2 as const,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

const ALL_POS_PERMS = [
  'pos.order', 'pos.settle', 'pos.reprint', 'pos.reopen',
  'pos.discount', 'pos.waive_charge', 'pos.comp', 'pos.void_item',
  'pos.cancel_bill', 'pos.refund', 'kds.manage', 'customers.manage',
  'reservations.manage', 'menu.manage', 'inventory.manage', 'reports.view', 'settings.manage',
];

const MANAGER_WEB_PERMS = [
  'web.access', 'web.overview.view', 'web.operations.view', 'web.menu.manage',
  'web.inventory.manage', 'web.procurement.manage', 'web.reports.view',
  'web.crm.manage', 'web.floorplan.manage', 'web.audit.view',
];

async function ensureOutlet(
  client: PoolClient,
  tenantId: string,
  code: string,
  tradeName: string,
  address: string,
  pincode: string,
  stationCode: string,
): Promise<string> {
  const outletRes = await client.query<{ id: string }>(
    `INSERT INTO outlets (
       tenant_id, outlet_code, trade_name, legal_name, outlet_type,
       gstin, gst_state_code, address_line1, city, state_name, pincode, phone, setup_completed_at
     )
     VALUES (
       $1, $2, $3, 'Rasava Demo Hospitality Pvt Ltd', 'DINE_IN',
       '29ABCDE1234F1Z5', '29', $4, 'Bengaluru', 'Karnataka', $5, '+919876543210', now()
     )
     ON CONFLICT (tenant_id, outlet_code) DO UPDATE SET trade_name = EXCLUDED.trade_name
     RETURNING id`,
    [tenantId, code, tradeName, address, pincode],
  );
  const outletId = outletRes.rows[0]!.id;

  await ensureOutletDefaults(client, tenantId, outletId);

  await client.query(
    `UPDATE outlet_settings SET gst_registration_type = 'REGULAR', upi_vpa = 'rasava@upi', upi_payee_name = $2
     WHERE outlet_id = $1 AND gst_registration_type = 'UNREGISTERED'`,
    [outletId, tradeName],
  );

  await client.query(
    `INSERT INTO outlet_master_stations (tenant_id, outlet_id, station_code, status)
     VALUES ($1, $2, $3, 'UNPAIRED')
     ON CONFLICT (outlet_id) DO NOTHING`,
    [tenantId, outletId, stationCode],
  );
  await client.query(
    `INSERT INTO outlet_licenses (tenant_id, outlet_id, plan_id, status, starts_at, valid_until, grace_until)
     VALUES (
       $1, $2, '01940000-0000-7000-8000-000000000003', 'ACTIVE',
       now(), now() + interval '365 days', now() + interval '372 days'
     )
     ON CONFLICT (outlet_id) DO NOTHING`,
    [tenantId, outletId],
  );
  return outletId;
}

interface SeededMenuItem {
  id: string;
  name: string;
  category: string;
  station: string;
  priceMinor: number;
  dietary: 'VEG' | 'NON_VEG';
}

async function seedStarterFloorAndMenu(
  client: PoolClient,
  tenantId: string,
  outletId: string,
): Promise<{
  tablesByCode: Map<string, string>;
  itemsByCode: Map<string, SeededMenuItem>;
}> {
  const tablesByCode = new Map<string, string>();
  const sections: Array<[string, number, string[]]> = [
    ['Main Dining', 1, ['T1', 'T2', 'T3', 'T4', 'T5', 'T6']],
    ['Rooftop', 2, ['R1', 'R2', 'R3', 'R4']],
  ];

  for (const [secName, order, tables] of sections) {
    const existing = await client.query<{ id: string }>(
      'SELECT id FROM floor_sections WHERE tenant_id = $1 AND outlet_id = $2 AND lower(name) = lower($3) LIMIT 1',
      [tenantId, outletId, secName],
    );
    const sectionId =
      existing.rows[0]?.id ??
      (
        await client.query<{ id: string }>(
          `INSERT INTO floor_sections (tenant_id, outlet_id, name, display_order)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [tenantId, outletId, secName, order],
        )
      ).rows[0]!.id;

    for (let i = 0; i < tables.length; i++) {
      const code = tables[i]!;
      const tRes = await client.query<{ id: string }>(
        `INSERT INTO dining_tables (tenant_id, outlet_id, section_id, table_code, seat_capacity, display_order)
         VALUES ($1, $2, $3, $4, 4, $5)
         ON CONFLICT (outlet_id, table_code) DO UPDATE SET section_id = EXCLUDED.section_id
         RETURNING id`,
        [tenantId, outletId, sectionId, code, i + 1],
      );
      tablesByCode.set(code, tRes.rows[0]!.id);
    }
  }

  const itemsByCode = new Map<string, SeededMenuItem>();
  const menu: Array<{
    category: string;
    station: string;
    items: Array<[string, string, number, 'VEG' | 'NON_VEG', string]>;
  }> = [
    {
      category: 'Starters',
      station: 'TANDOOR',
      items: [
        ['Paneer Tikka', 'PTK', 28_000, 'VEG', 'Char-grilled cottage cheese marinated in spiced hung curd.'],
        ['Hara Bhara Kebab', 'HBK', 24_000, 'VEG', 'Crispy spinach and green pea patties served with mint chutney.'],
        ['Chicken Malai Tikka', 'CMT', 34_000, 'NON_VEG', 'Creamy cardamom-infused grilled chicken morsels.'],
      ],
    },
    {
      category: 'Main Course',
      station: 'MAIN',
      items: [
        ['Dal Makhani', 'DMK', 29_000, 'VEG', 'Slow-simmered black lentils finished with butter and cream.'],
        ['Paneer Butter Masala', 'PBM', 32_000, 'VEG', 'Paneer cubes simmered in rich tomato cashew gravy.'],
        ['Butter Chicken', 'BCH', 39_000, 'NON_VEG', 'Tandoor-roasted chicken in velvety makhani sauce.'],
      ],
    },
    {
      category: 'Breads & Rice',
      station: 'TANDOOR',
      items: [
        ['Garlic Naan', 'GNN', 7_500, 'VEG', 'Clay-oven flatbread brushed with roasted garlic butter.'],
        ['Hyderabadi Veg Biryani', 'HVB', 31_000, 'VEG', 'Layered saffron basmati rice cooked dum style.'],
      ],
    },
    {
      category: 'Beverages',
      station: 'BAR',
      items: [
        ['Masala Chaas', 'MCH', 9_000, 'VEG', 'Spiced buttermilk with roasted cumin and mint.'],
        ['Fresh Lime Soda', 'FLS', 11_000, 'VEG', 'Sweet & salted sparkling lime cooler.'],
      ],
    },
  ];

  for (let cIdx = 0; cIdx < menu.length; cIdx++) {
    const group = menu[cIdx]!;
    const existingCat = await client.query<{ id: string }>(
      'SELECT id FROM menu_categories WHERE tenant_id = $1 AND outlet_id = $2 AND lower(name) = lower($3) LIMIT 1',
      [tenantId, outletId, group.category],
    );
    const catId =
      existingCat.rows[0]?.id ??
      (
        await client.query<{ id: string }>(
          `INSERT INTO menu_categories (tenant_id, outlet_id, name, default_kitchen_station, default_gst_rate_bps, display_order)
           VALUES ($1, $2, $3, $4, 500, $5) RETURNING id`,
          [tenantId, outletId, group.category, group.station, cIdx + 1],
        )
      ).rows[0]!.id;

    for (let i = 0; i < group.items.length; i++) {
      const [name, shortCode, priceMinor, dietary, desc] = group.items[i]!;
      const existingItem = await client.query<{ id: string }>(
        'SELECT id FROM menu_items WHERE tenant_id = $1 AND outlet_id = $2 AND lower(name) = lower($3) LIMIT 1',
        [tenantId, outletId, name],
      );
      const itemId =
        existingItem.rows[0]?.id ??
        (
          await client.query<{ id: string }>(
            `INSERT INTO menu_items (
               tenant_id, outlet_id, category_id, name, short_code, description,
               dietary_type, base_price_minor, gst_rate_bps, kitchen_station, display_order
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 500, $9, $10) RETURNING id`,
            [tenantId, outletId, catId, name, shortCode, desc, dietary, priceMinor, group.station, i + 1],
          )
        ).rows[0]!.id;

      itemsByCode.set(shortCode, {
        id: itemId,
        name,
        category: group.category,
        station: group.station,
        priceMinor,
        dietary,
      });
    }
  }

  return { tablesByCode, itemsByCode };
}

async function seedSuppliers(client: PoolClient, tenantId: string): Promise<Map<string, string>> {
  const byName = new Map<string, string>();
  const rows: Array<[string, string, string, string, string, number]> = [
    ['FreshFarm Produce', 'Ramesh Gowda', '+919845011122', 'orders@freshfarm.in', '29AABCF1234A1Z1', 15],
    ['Metro Dairy & Poultry', 'Kavitha Menon', '+919845033344', 'billing@metrodairy.in', '29AABCM5678B1Z2', 7],
    ['SpiceCraft Traders', 'Suresh Iyer', '+919845055566', 'sales@spicecraft.in', '29AABCS9012C1Z3', 30],
  ];
  for (const [name, contact, phone, email, gstin, terms] of rows) {
    const existing = await client.query<{ id: string }>(
      'SELECT id FROM suppliers WHERE tenant_id = $1 AND lower(name) = lower($2) AND is_active = TRUE LIMIT 1',
      [tenantId, name],
    );
    const id =
      existing.rows[0]?.id ??
      (
        await client.query<{ id: string }>(
          `INSERT INTO suppliers (tenant_id, name, contact_person, phone, email, gstin, address, payment_terms_days)
           VALUES ($1, $2, $3, $4, $5, $6, 'Yeshwanthpur Market, Bengaluru', $7)
           RETURNING id`,
          [tenantId, name, contact, phone, email, gstin, terms],
        )
      ).rows[0]!.id;
    byName.set(name, id);
  }
  return byName;
}

async function seedInventoryAndProcurement(
  client: PoolClient,
  tenantId: string,
  outletId: string,
  outletCode: string,
  suppliers: Map<string, string>,
) {
  const dairyId = suppliers.get('Metro Dairy & Poultry')!;
  const produceId = suppliers.get('FreshFarm Produce')!;
  const spiceId = suppliers.get('SpiceCraft Traders')!;

  const items: Array<[string, string, string, string, string, number, number, number, number, string]> = [
    // [sku, name, category, unit, class, stockTh, parTh, reorderTh, costMp, supplierId]
    ['RM-PAN', 'Fresh Paneer', 'Dairy', 'kg', 'RAW', 1_800, 10_000, 3_000, 38_000, dairyId],          // LOW STOCK
    ['RM-CHK', 'Chicken Breast', 'Meat', 'kg', 'RAW', 8_500, 15_000, 4_000, 29_000, dairyId],
    ['RM-RIC', 'Basmati Rice', 'Staples', 'kg', 'RAW', 4_000, 25_000, 8_000, 12_500, produceId],      // LOW STOCK
    ['RM-CRM', 'Cooking Cream', 'Dairy', 'l', 'RAW', 1_500, 8_000, 2_500, 24_000, dairyId],           // LOW STOCK
    ['RM-BTR', 'Salted Butter', 'Dairy', 'kg', 'RAW', 6_200, 10_000, 3_000, 52_000, dairyId],
    ['RM-GRM', 'Garam Masala', 'Spices', 'kg', 'RAW', 2_800, 5_000, 1_500, 84_000, spiceId],
  ];

  const invIds = new Map<string, string>();
  for (const [sku, name, cat, unit, cls, stockTh, parTh, reorderTh, costMp, supId] of items) {
    const existing = await client.query<{ id: string }>(
      'SELECT id FROM inventory_items WHERE tenant_id = $1 AND outlet_id = $2 AND lower(name) = lower($3) AND is_active = TRUE LIMIT 1',
      [tenantId, outletId, name],
    );
    const id =
      existing.rows[0]?.id ??
      (
        await client.query<{ id: string }>(
          `INSERT INTO inventory_items (
             tenant_id, outlet_id, sku, name, category, storage_area, item_class, base_unit_code,
             gst_rate_bps, preferred_supplier_id, current_stock_th, par_level_th, reorder_level_th,
             avg_unit_cost_mp, last_purchase_cost_mp
           )
           VALUES ($1, $2, $3, $4, $5, $5, $6, $7, 500, $8, $9, $10, $11, $12, $12)
           RETURNING id`,
          [tenantId, outletId, sku, name, cat, cls, unit, supId, stockTh, parTh, reorderTh, costMp],
        )
      ).rows[0]!.id;
    invIds.set(sku, id);
  }

  // PO #1: RECEIVED + GRN (PAID)
  const po1No = `PO-${outletCode}-0001`;
  const po1Exists = await client.query<{ id: string }>(
    'SELECT id FROM purchase_orders WHERE outlet_id = $1 AND po_number = $2',
    [outletId, po1No],
  );
  if ((po1Exists.rowCount ?? 0) === 0) {
    const poSub = 10 * 38_000 + 8 * 24_000; // ₹5,720
    const poTax = Math.round(poSub * 0.05);
    const poTot = poSub + poTax;

    const poRes = await client.query<{ id: string }>(
      `INSERT INTO purchase_orders (
         tenant_id, outlet_id, po_number, supplier_id, status, expected_date,
         subtotal_minor, tax_minor, total_minor, notes, created_by_name
       )
       VALUES ($1, $2, $3, $4, 'RECEIVED', current_date - 1, $5, $6, $7, 'Weekly dairy restock', 'Demo Manager')
       RETURNING id`,
      [tenantId, outletId, po1No, dairyId, poSub, poTax, poTot],
    );
    const poId = poRes.rows[0]!.id;

    const poItem1 = await client.query<{ id: string }>(
      `INSERT INTO purchase_order_items (
         tenant_id, outlet_id, po_id, inventory_item_id, unit_code, input_qty_th, base_qty_th,
         received_base_th, unit_cost_minor, tax_rate_bps, line_total_minor
       )
       VALUES ($1, $2, $3, $4, 'kg', 10000, 10000, 10000, 38000, 500, 399000) RETURNING id`,
      [tenantId, outletId, poId, invIds.get('RM-PAN')!],
    );
    const poItem2 = await client.query<{ id: string }>(
      `INSERT INTO purchase_order_items (
         tenant_id, outlet_id, po_id, inventory_item_id, unit_code, input_qty_th, base_qty_th,
         received_base_th, unit_cost_minor, tax_rate_bps, line_total_minor
       )
       VALUES ($1, $2, $3, $4, 'l', 8000, 8000, 8000, 24000, 500, 201600) RETURNING id`,
      [tenantId, outletId, poId, invIds.get('RM-CRM')!],
    );

    const grnNo = `GRN-${outletCode}-0001`;
    const halfTax = Math.floor(poTax / 2);
    const grnRes = await client.query<{ id: string }>(
      `INSERT INTO goods_receipt_notes (
         tenant_id, outlet_id, grn_number, po_id, supplier_id, payment_status, payment_mode,
         paid_minor, invoice_ref, subtotal_minor, tax_minor, cgst_minor, sgst_minor, total_minor,
         received_by, received_at
       )
       VALUES ($1, $2, $3, $4, $5, 'PAID', 'NEFT', $6, $7, $8, $9, $10, $11, $6, 'Demo Manager', now() - interval '1 day')
       RETURNING id`,
      [tenantId, outletId, grnNo, poId, dairyId, poTot, `MD-${outletCode}-104`, poSub, poTax, halfTax, poTax - halfTax],
    );
    const grnId = grnRes.rows[0]!.id;

    await client.query(
      `INSERT INTO grn_items (
         tenant_id, outlet_id, grn_id, po_item_id, ordered_base_th, inventory_item_id, unit_code,
         input_qty_th, base_qty_th, unit_cost_minor, tax_rate_bps, cgst_minor, sgst_minor, line_total_minor
       )
       VALUES
         ($1, $2, $3, $4, 10000, $6, 'kg', 10000, 10000, 38000, 500, 9500, 9500, 399000),
         ($1, $2, $3, $5, 8000,  $7, 'l',  8000,  8000,  24000, 500, 4800, 4800, 201600)`,
      [tenantId, outletId, grnId, poItem1.rows[0]!.id, poItem2.rows[0]!.id, invIds.get('RM-PAN')!, invIds.get('RM-CRM')!],
    );
  }

  // PO #2: SENT (open replenishment order)
  const po2No = `PO-${outletCode}-0002`;
  const po2Exists = await client.query('SELECT 1 FROM purchase_orders WHERE outlet_id = $1 AND po_number = $2', [outletId, po2No]);
  if ((po2Exists.rowCount ?? 0) === 0) {
    const sub = 25 * 12_500;
    const tax = Math.round(sub * 0.05);
    const poRes = await client.query<{ id: string }>(
      `INSERT INTO purchase_orders (
         tenant_id, outlet_id, po_number, supplier_id, status, expected_date,
         subtotal_minor, tax_minor, total_minor, notes, created_by_name
       )
       VALUES ($1, $2, $3, $4, 'SENT', current_date + 1, $5, $6, $7, 'Low-stock Basmati Rice replenishment', 'Demo Manager')
       RETURNING id`,
      [tenantId, outletId, po2No, produceId, sub, tax, sub + tax],
    );
    await client.query(
      `INSERT INTO purchase_order_items (
         tenant_id, outlet_id, po_id, inventory_item_id, unit_code, input_qty_th, base_qty_th,
         unit_cost_minor, tax_rate_bps, line_total_minor
       )
       VALUES ($1, $2, $3, $4, 'kg', 25000, 25000, 12500, 500, $5)`,
      [tenantId, outletId, poRes.rows[0]!.id, invIds.get('RM-RIC')!, sub + tax],
    );
  }
}

async function seedCustomers(
  client: PoolClient,
  tenantId: string,
  outletId: string,
): Promise<Map<string, string>> {
  const byPhone = new Map<string, string>();
  const guests: Array<[string, string, string | null, string | null, number, number, boolean, string]> = [
    ['Aarav Sharma', '+919845100001', 'aarav@example.com', null, 200_000, 65_000, true, 'Regular dinner guest; prefers less spicy'],
    ['Priya Nair', '+919845100002', 'priya@example.com', null, 0, 0, false, 'Birthday celebration booked last month'],
    ['Bistro Corp Pvt Ltd', '+919845100003', 'accounts@bistrocorp.in', '29AAACB1234D1Z9', 1_000_000, 185_000, true, 'Monthly corporate lunch account'],
  ];

  for (const [name, phone, email, gstin, limit, bal, creditAllowed, notes] of guests) {
    const existing = await client.query<{ id: string }>(
      'SELECT id FROM customers WHERE tenant_id = $1 AND outlet_id = $2 AND phone = $3 LIMIT 1',
      [tenantId, outletId, phone],
    );
    let custId = existing.rows[0]?.id;
    if (!custId) {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO customers (
           tenant_id, outlet_id, display_name, phone, email, gstin,
           credit_limit_minor, credit_balance_minor, is_credit_allowed, notes
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [tenantId, outletId, name, phone, email, gstin, limit, bal, creditAllowed, notes],
      );
      custId = ins.rows[0]!.id;

      if (bal > 0) {
        await client.query(
          `INSERT INTO customer_ledger_entries (tenant_id, outlet_id, customer_id, entry_type, amount_minor, notes, created_by_name)
           VALUES
             ($1, $2, $3, 'DEBIT_SALE', $4, 'Opening house credit invoice', 'Rasava Owner'),
             ($1, $2, $3, 'CREDIT_PAYMENT', 25000, 'Partial UPI settlement', 'Demo Manager')`,
          [tenantId, outletId, custId, bal + 25_000],
        );
      }
    }
    byPhone.set(phone, custId);
  }
  return byPhone;
}

async function seedOrdersInvoicesKots(
  client: PoolClient,
  tenantId: string,
  outletId: string,
  outletCode: string,
  tables: Map<string, string>,
  menu: Map<string, SeededMenuItem>,
  customers: Map<string, string>,
) {
  const specs: Array<{
    num: string;
    invNum?: string;
    kotNum: string;
    channel: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
    tableCode?: string;
    status: 'OPEN' | 'BILLED' | 'CLOSED';
    kotStatus: 'PREPARING' | 'READY' | 'SERVED';
    tender?: 'UPI' | 'CARD' | 'CASH' | 'CREDIT';
    invStatus?: 'PAID' | 'UNPAID';
    custPhone?: string;
    guestName: string;
    items: Array<[string, number]>;
    minutesAgo: number;
  }> = [
    {
      num: `ORD-${outletCode}-101`, invNum: `INV-${outletCode}-101`, kotNum: `K-${outletCode}-101`,
      channel: 'DINE_IN', tableCode: 'T1', status: 'CLOSED', kotStatus: 'SERVED',
      tender: 'UPI', invStatus: 'PAID', custPhone: '+919845100002', guestName: 'Priya Nair',
      items: [['PTK', 1], ['DMK', 1], ['GNN', 2], ['MCH', 2]], minutesAgo: 180,
    },
    {
      num: `ORD-${outletCode}-102`, invNum: `INV-${outletCode}-102`, kotNum: `K-${outletCode}-102`,
      channel: 'DELIVERY', status: 'CLOSED', kotStatus: 'SERVED',
      tender: 'CARD', invStatus: 'PAID', guestName: 'Zomato #9821',
      items: [['CMT', 1], ['BCH', 1], ['GNN', 3]], minutesAgo: 130,
    },
    {
      num: `ORD-${outletCode}-103`, invNum: `INV-${outletCode}-103`, kotNum: `K-${outletCode}-103`,
      channel: 'TAKEAWAY', status: 'CLOSED', kotStatus: 'SERVED',
      tender: 'CASH', invStatus: 'PAID', guestName: 'Counter Guest',
      items: [['HBK', 1], ['HVB', 1], ['FLS', 1]], minutesAgo: 95,
    },
    {
      num: `ORD-${outletCode}-104`, invNum: `INV-${outletCode}-104`, kotNum: `K-${outletCode}-104`,
      channel: 'DINE_IN', tableCode: 'T4', status: 'CLOSED', kotStatus: 'SERVED',
      tender: 'CREDIT', invStatus: 'PAID', custPhone: '+919845100001', guestName: 'Aarav Sharma',
      items: [['PBM', 1], ['GNN', 2], ['MCH', 1]], minutesAgo: 65,
    },
    {
      num: `ORD-${outletCode}-105`, kotNum: `K-${outletCode}-105`,
      channel: 'DINE_IN', tableCode: 'T2', status: 'OPEN', kotStatus: 'PREPARING',
      guestName: 'Walk-in Family',
      items: [['PTK', 2], ['PBM', 1], ['BCH', 1], ['GNN', 4]], minutesAgo: 14,
    },
    {
      num: `ORD-${outletCode}-106`, invNum: `INV-${outletCode}-106`, kotNum: `K-${outletCode}-106`,
      channel: 'DINE_IN', tableCode: 'R1', status: 'BILLED', kotStatus: 'READY',
      invStatus: 'UNPAID', guestName: 'Rooftop Table R1',
      items: [['CMT', 1], ['HVB', 2], ['FLS', 2]], minutesAgo: 28,
    },
  ];

  let totalSettledMinor = 0;
  let totalTaxMinor = 0;
  let settledBills = 0;
  const tenderTotals: Record<string, number> = { CASH: 0, UPI: 0, CARD: 0, CREDIT: 0 };

  for (const s of specs) {
    const existing = await client.query('SELECT 1 FROM orders WHERE outlet_id = $1 AND order_number = $2', [outletId, s.num]);
    if ((existing.rowCount ?? 0) > 0) continue;

    const custId = s.custPhone ? (customers.get(s.custPhone) ?? null) : null;
    const tableId = s.tableCode ? (tables.get(s.tableCode) ?? null) : null;

    const oRes = await client.query<{ id: string }>(
      `INSERT INTO orders (
         tenant_id, outlet_id, order_number, order_channel_code, table_id, table_code,
         customer_id, guest_name, status, created_by_name, created_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Demo Biller', now() - make_interval(mins => $10))
       RETURNING id`,
      [tenantId, outletId, s.num, s.channel, tableId, s.tableCode ?? null, custId, s.guestName, s.status, s.minutesAgo],
    );
    const orderId = oRes.rows[0]!.id;

    let subtotal = 0;
    const kotItems: Array<Record<string, unknown>> = [];
    const invoiceLines: Array<Record<string, unknown>> = [];

    for (const [code, qty] of s.items) {
      const m = menu.get(code)!;
      const lineSub = m.priceMinor * qty;
      subtotal += lineSub;
      kotItems.push({ name: m.name, qty, station: m.station });
      invoiceLines.push({ name: m.name, qty, unit_price_minor: m.priceMinor, line_total_minor: lineSub });
    }

    const kotRes = await client.query<{ id: string }>(
      `INSERT INTO kitchen_order_tickets (
         tenant_id, outlet_id, order_id, kot_number, station_code, kot_type,
         kitchen_status, items, created_by_name, created_at
       )
       VALUES ($1, $2, $3, $4, 'MAIN', 'NEW', $5, $6::jsonb, 'Demo Biller', now() - make_interval(mins => $7))
       RETURNING id`,
      [tenantId, outletId, orderId, s.kotNum, s.kotStatus, JSON.stringify(kotItems), s.minutesAgo],
    );
    const kotId = kotRes.rows[0]!.id;

    for (const [code, qty] of s.items) {
      const m = menu.get(code)!;
      await client.query(
        `INSERT INTO order_items (
           tenant_id, outlet_id, order_id, menu_item_id, item_name, category_name, dietary_type,
           kitchen_station, unit_price_minor, quantity_thousandths, tax_rate_bps, kitchen_status, kot_id, created_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 500, $11, $12, now() - make_interval(mins => $13))`,
        [
          tenantId, outletId, orderId, m.id, m.name, m.category, m.dietary,
          m.station, m.priceMinor, qty * 1000, s.kotStatus, kotId, s.minutesAgo,
        ],
      );
    }

    if (s.invNum && s.invStatus) {
      const taxMinor = Math.round(subtotal * 0.05);
      const halfTax = Math.floor(taxMinor / 2);
      const grandTotal = subtotal + taxMinor;
      const paidMinor = s.invStatus === 'PAID' ? grandTotal : 0;

      const invRes = await client.query<{ id: string }>(
        `INSERT INTO invoices (
           tenant_id, outlet_id, order_id, invoice_number, invoice_type,
           subtotal_minor, tax_minor, grand_total_minor, paid_minor,
           tax_breakdown, line_items, status, customer_id, created_by_name, created_at
         )
         VALUES (
           $1, $2, $3, $4, 'TAX_INVOICE',
           $5, $6, $7, $8,
           $9::jsonb, $10::jsonb, $11, $12, 'Demo Biller', now() - make_interval(mins => $13)
         )
         RETURNING id`,
        [
          tenantId, outletId, orderId, s.invNum,
          subtotal, taxMinor, grandTotal, paidMinor,
          JSON.stringify([
            { code: 'CGST', rate_bps: 250, amount_minor: halfTax },
            { code: 'SGST', rate_bps: 250, amount_minor: taxMinor - halfTax },
          ]),
          JSON.stringify(invoiceLines),
          s.invStatus, custId, s.minutesAgo,
        ],
      );

      if (s.invStatus === 'PAID' && s.tender) {
        await client.query(
          `INSERT INTO payments (
             tenant_id, outlet_id, invoice_id, order_id, payment_type, tender_type,
             amount_minor, tendered_minor, customer_id, created_by_name, created_at
           )
           VALUES ($1, $2, $3, $4, 'PAYMENT', $5, $6, $6, $7, 'Demo Biller', now() - make_interval(mins => $8))`,
          [tenantId, outletId, invRes.rows[0]!.id, orderId, s.tender, grandTotal, custId, s.minutesAgo],
        );
        totalSettledMinor += grandTotal;
        totalTaxMinor += taxMinor;
        settledBills++;
        tenderTotals[s.tender] = (tenderTotals[s.tender] ?? 0) + grandTotal;
      }
    }
  }

  // Yesterday's closed Cash Shift & Day-End (Z) Report (idempotent)
  const zExists = await client.query(
    'SELECT 1 FROM day_end_reports WHERE tenant_id = $1 AND outlet_id = $2 AND business_date = current_date - 1',
    [tenantId, outletId],
  );
  if ((zExists.rowCount ?? 0) === 0) {
    const opening = 500_000;
    const cashSales = tenderTotals.CASH || 48_000;
    const expected = opening + cashSales;

    await client.query(
      `INSERT INTO cash_shifts (
         tenant_id, outlet_id, opened_by_name, closed_by_name,
         opening_cash_minor, expected_cash_minor, counted_cash_minor, variance_minor,
         status, opened_at, closed_at
       )
       VALUES ($1, $2, 'Demo Manager', 'Demo Manager', $3, $4, $4, 0, 'CLOSED', now() - interval '1 day 12 hours', now() - interval '1 day')`,
      [tenantId, outletId, opening, expected],
    );

    await client.query(
      `INSERT INTO day_end_reports (
         tenant_id, outlet_id, business_date, bill_count, bill_seq_min, bill_seq_max,
         grand_total_sum_minor, tax_total_minor, discount_total_minor,
         tender_breakdown, expected_cash_minor, counted_cash_minor, variance_minor, closed_by_name
       )
       VALUES ($1, $2, current_date - 1, $3, $4, $5, $6, $7, 0, $8::jsonb, $9, $9, 0, 'Demo Manager')`,
      [
        tenantId, outletId, settledBills || 4,
        `INV-${outletCode}-101`, `INV-${outletCode}-104`,
        totalSettledMinor || 425_000, totalTaxMinor || 20_238,
        JSON.stringify(tenderTotals), expected,
      ],
    );
  }
}

async function grantOutletAccess(
  client: PoolClient,
  opts: {
    tenantId: string;
    userId: string;
    outletId: string;
    title: string;
    maxDiscountBps: number;
    maxVoidMinor: number;
    permissions: string[];
  },
) {
  await client.query(
    `INSERT INTO user_outlet_access
       (tenant_id, user_id, outlet_id, title, max_discount_bps, max_void_minor, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, TRUE)
     ON CONFLICT (user_id, outlet_id)
     DO UPDATE SET
       title = EXCLUDED.title,
       max_discount_bps = EXCLUDED.max_discount_bps,
       max_void_minor = EXCLUDED.max_void_minor,
       is_active = TRUE`,
    [opts.tenantId, opts.userId, opts.outletId, opts.title, opts.maxDiscountBps, opts.maxVoidMinor],
  );
  await client.query(
    'DELETE FROM user_outlet_permissions WHERE user_id = $1 AND outlet_id = $2',
    [opts.userId, opts.outletId],
  );
  for (const code of opts.permissions) {
    await client.query(
      `INSERT INTO user_outlet_permissions (user_id, outlet_id, permission_code, tenant_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING`,
      [opts.userId, opts.outletId, code, opts.tenantId],
    );
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required.');
  }
  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.is_super_admin', 'true', true)");

    const tenantRes = await client.query<{ id: string }>(
      `INSERT INTO tenants (code, legal_name, display_name, primary_email, primary_phone)
       VALUES ('RASAVA', 'Rasava Demo Hospitality Pvt Ltd', 'Rasava Demo Kitchen', 'owner@rasava.in', '+919876543210')
       ON CONFLICT (code) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
    );
    const tenantId = tenantRes.rows[0]!.id;

    const indId = await ensureOutlet(
      client, tenantId, 'IND1', 'Rasava Indiranagar', '100 Feet Road, Indiranagar', '560038', 'MS-IND1',
    );
    const korId = await ensureOutlet(
      client, tenantId, 'KOR1', 'Rasava Koramangala', '80 Feet Road, Koramangala', '560034', 'MS-KOR1',
    );

    const indFloorMenu = await seedStarterFloorAndMenu(client, tenantId, indId);
    const korFloorMenu = await seedStarterFloorAndMenu(client, tenantId, korId);

    const suppliers = await seedSuppliers(client, tenantId);
    await seedInventoryAndProcurement(client, tenantId, indId, 'IND1', suppliers);
    await seedInventoryAndProcurement(client, tenantId, korId, 'KOR1', suppliers);

    const indCustomers = await seedCustomers(client, tenantId, indId);
    const korCustomers = await seedCustomers(client, tenantId, korId);

    await seedOrdersInvoicesKots(client, tenantId, indId, 'IND1', indFloorMenu.tablesByCode, indFloorMenu.itemsByCode, indCustomers);
    await seedOrdersInvoicesKots(client, tenantId, korId, 'KOR1', korFloorMenu.tablesByCode, korFloorMenu.itemsByCode, korCustomers);

    // 1. Immutable Owner — implicit ALL permissions on ALL outlets (Web + POS)
    const ownerHash = await argon2Hash('Rasava@1234', ARGON2_OPTS);
    const ownerRes = await client.query<{ id: string }>(
      `INSERT INTO users (
         tenant_id, email, has_real_email, username, display_username, full_name,
         phone, platform_role, is_owner, can_access_multiple_outlets, setup_completed_at
       )
       VALUES (
         $1, 'owner@rasava.in', TRUE, 'owner', 'owner', 'Rasava Owner',
         '+919876543210', 'USER', TRUE, TRUE, now()
       )
       ON CONFLICT (username) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         is_owner = TRUE,
         can_access_multiple_outlets = TRUE
       RETURNING id`,
      [tenantId],
    );
    const ownerId = ownerRes.rows[0]!.id;
    await client.query(
      `INSERT INTO auth_accounts (user_id, account_id, provider_id, password)
       VALUES ($1, $2, 'credential', $3)
       ON CONFLICT (provider_id, account_id) DO UPDATE SET password = EXCLUDED.password`,
      [ownerId, ownerId, ownerHash],
    );

    // 2. Multi-outlet Manager (IND1 full ops, KOR1 read-only reports)
    const mgrHash = await argon2Hash('Manager@123', ARGON2_OPTS);
    const mgrRes = await client.query<{ id: string }>(
      `INSERT INTO users (
         tenant_id, email, has_real_email, username, display_username, full_name,
         platform_role, is_owner, can_access_multiple_outlets, primary_outlet_id, setup_completed_at
       )
       VALUES (
         $1, 'manager1@rasava.in', TRUE, 'manager1', 'manager1', 'Demo Manager',
         'USER', FALSE, TRUE, $2, now()
       )
       ON CONFLICT (username) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         can_access_multiple_outlets = TRUE,
         primary_outlet_id = EXCLUDED.primary_outlet_id
       RETURNING id`,
      [tenantId, indId],
    );
    const mgrId = mgrRes.rows[0]!.id;
    await client.query(
      `INSERT INTO auth_accounts (user_id, account_id, provider_id, password)
       VALUES ($1, $2, 'credential', $3)
       ON CONFLICT (provider_id, account_id) DO UPDATE SET password = EXCLUDED.password`,
      [mgrId, mgrId, mgrHash],
    );
    await grantOutletAccess(client, {
      tenantId,
      userId: mgrId,
      outletId: indId,
      title: 'Manager',
      maxDiscountBps: 5000,
      maxVoidMinor: 500_000,
      permissions: [...MANAGER_WEB_PERMS, 'pos.access', ...ALL_POS_PERMS],
    });
    await grantOutletAccess(client, {
      tenantId,
      userId: mgrId,
      outletId: korId,
      title: 'Reports Viewer',
      maxDiscountBps: 0,
      maxVoidMinor: 0,
      permissions: ['web.access', 'web.overview.view', 'web.reports.view'],
    });

    // 3. Web-only Accountant (NEVER synced to POS SQLite)
    const acctHash = await argon2Hash('Account@123', ARGON2_OPTS);
    const acctRes = await client.query<{ id: string }>(
      `INSERT INTO users (
         tenant_id, email, has_real_email, username, display_username, full_name,
         platform_role, is_owner, can_access_multiple_outlets, primary_outlet_id, setup_completed_at
       )
       VALUES (
         $1, 'accounts@rasava.in', TRUE, 'accountant1', 'accountant1', 'Demo Accountant',
         'USER', FALSE, TRUE, $2, now()
       )
       ON CONFLICT (username) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         can_access_multiple_outlets = TRUE,
         primary_outlet_id = EXCLUDED.primary_outlet_id
       RETURNING id`,
      [tenantId, indId],
    );
    const acctId = acctRes.rows[0]!.id;
    await client.query(
      `INSERT INTO auth_accounts (user_id, account_id, provider_id, password)
       VALUES ($1, $2, 'credential', $3)
       ON CONFLICT (provider_id, account_id) DO UPDATE SET password = EXCLUDED.password`,
      [acctId, acctId, acctHash],
    );
    for (const oId of [indId, korId]) {
      await grantOutletAccess(client, {
        tenantId,
        userId: acctId,
        outletId: oId,
        title: 'Accountant',
        maxDiscountBps: 0,
        maxVoidMinor: 0,
        permissions: ['web.access', 'web.overview.view', 'web.reports.view', 'web.audit.view'],
      });
    }

    // 4. POS-only Biller (NO web access, synthetic email, IND1 only)
    const billerHash = await argon2Hash('Biller@123', ARGON2_OPTS);
    const billerRes = await client.query<{ id: string }>(
      `INSERT INTO users (
         tenant_id, email, has_real_email, username, display_username, full_name,
         platform_role, is_owner, can_access_multiple_outlets, primary_outlet_id, setup_completed_at
       )
       VALUES (
         $1, 'biller1@staff.internal.rasava', FALSE, 'biller1', 'biller1', 'Demo Biller',
         'USER', FALSE, FALSE, $2, now()
       )
       ON CONFLICT (username) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         can_access_multiple_outlets = FALSE,
         primary_outlet_id = EXCLUDED.primary_outlet_id
       RETURNING id`,
      [tenantId, indId],
    );
    const billerId = billerRes.rows[0]!.id;
    await client.query(
      `INSERT INTO auth_accounts (user_id, account_id, provider_id, password)
       VALUES ($1, $2, 'credential', $3)
       ON CONFLICT (provider_id, account_id) DO UPDATE SET password = EXCLUDED.password`,
      [billerId, billerId, billerHash],
    );
    await grantOutletAccess(client, {
      tenantId,
      userId: billerId,
      outletId: indId,
      title: 'Biller',
      maxDiscountBps: 1000,
      maxVoidMinor: 0,
      permissions: ['pos.access', 'pos.order', 'pos.settle', 'pos.reprint', 'pos.discount'],
    });

    await client.query('COMMIT');
    console.log('Complete dev seed finished (IND1 + KOR1):');
    console.log('  Data    : 2 outlets, 20 tables, 20 dishes, 3 suppliers, 12 inventory items (6 low-stock), 4 POs, 2 GRNs, 6 guests + khata, 12 orders, 12 KOTs, 10 invoices, 8 payments, 2 Z-reports');
    console.log('  Owner   : owner@rasava.in (@owner)        / Rasava@1234  [Immutable Owner · All Outlets · Web + POS]');
    console.log('  Manager : manager1@rasava.in (@manager1)  / Manager@123  [Multi-Outlet · IND1 Full · KOR1 Reports]');
    console.log('  Account : accounts@rasava.in (@accountant1)/ Account@123 [Multi-Outlet · Web Only · No POS Sync]');
    console.log('  Biller  : @biller1 (synthetic email)      / Biller@123   [IND1 Only · POS Only]');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
