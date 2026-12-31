/**
 * Clean idempotent development seed script for Rasava Meridian:
 *   • 1 Tenant (RASAVA)
 *   • 2 Outlets (IND1 Indiranagar, KOR1 Koramangala) with India-first defaults
 *   • Starter floor sections/tables + menu categories/dishes per outlet
 *   • 4 Universal accounts demonstrating the 2-scope access model + hash-sync minimization:
 *       - @owner       (Immutable Owner · All Outlets · Web + POS)
 *       - @manager1    (Multi-Outlet · IND1 Full Manager · KOR1 Reports Viewer)
 *       - @accountant1 (Multi-Outlet · Web Only · Never Synced to POS SQLite)
 *       - @biller1     (IND1 Only · POS Only · Synthetic Email)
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
       address_line1, city, state_name, pincode, phone, setup_completed_at
     )
     VALUES (
       $1, $2, $3, 'Rasava Demo Hospitality Pvt Ltd', 'DINE_IN',
       $4, 'Bengaluru', 'Karnataka', $5, '+919876543210', now()
     )
     ON CONFLICT (tenant_id, outlet_code) DO UPDATE SET trade_name = EXCLUDED.trade_name
     RETURNING id`,
    [tenantId, code, tradeName, address, pincode],
  );
  const outletId = outletRes.rows[0]!.id;

  await ensureOutletDefaults(client, tenantId, outletId);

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

async function seedStarterFloorAndMenu(
  client: PoolClient,
  tenantId: string,
  outletId: string,
) {
  // Starter Floor Sections & Tables (idempotent)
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
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [tenantId, outletId, secName, order],
        )
      ).rows[0]!.id;

    for (let i = 0; i < tables.length; i++) {
      await client.query(
        `INSERT INTO dining_tables (tenant_id, outlet_id, section_id, table_code, seat_capacity, display_order)
         VALUES ($1, $2, $3, $4, 4, $5)
         ON CONFLICT (outlet_id, table_code) DO NOTHING`,
        [tenantId, outletId, sectionId, tables[i], i + 1],
      );
    }
  }

  // Starter Menu Categories & Dishes (idempotent)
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
           VALUES ($1, $2, $3, $4, 500, $5)
           RETURNING id`,
          [tenantId, outletId, group.category, group.station, cIdx + 1],
        )
      ).rows[0]!.id;

    for (let i = 0; i < group.items.length; i++) {
      const [name, shortCode, priceMinor, dietary, desc] = group.items[i]!;
      const existsItem = await client.query(
        'SELECT 1 FROM menu_items WHERE tenant_id = $1 AND outlet_id = $2 AND lower(name) = lower($3) LIMIT 1',
        [tenantId, outletId, name],
      );
      if ((existsItem.rowCount ?? 0) === 0) {
        await client.query(
          `INSERT INTO menu_items (
             tenant_id, outlet_id, category_id, name, short_code, description,
             dietary_type, base_price_minor, gst_rate_bps, kitchen_station, display_order
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 500, $9, $10)`,
          [tenantId, outletId, catId, name, shortCode, desc, dietary, priceMinor, group.station, i + 1],
        );
      }
    }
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

    await seedStarterFloorAndMenu(client, tenantId, indId);
    await seedStarterFloorAndMenu(client, tenantId, korId);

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
    console.log('Seeded cleanly (2 outlets: IND1, KOR1 + floorplan + menu + defaults):');
    console.log('  Owner     : owner@rasava.in (@owner) / Rasava@1234    [Immutable Owner · All Outlets · Web + POS]');
    console.log('  Manager   : @manager1 / Manager@123                   [Multi-Outlet · IND1 Full · KOR1 Reports Only]');
    console.log('  Accountant: @accountant1 / Account@123                [Multi-Outlet · Web Only · Never Synced to POS]');
    console.log('  Biller    : @biller1 / Biller@123                     [IND1 Only · POS Only · Synthetic Email]');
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
