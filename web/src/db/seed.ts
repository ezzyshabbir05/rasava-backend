/**
 * Clean development seed script for Rasava Meridian (universal accounts + Argon2id).
 * Run: DATABASE_URL=postgres://... node --experimental-strip-types src/db/seed.ts
 */
import { hash as argon2Hash } from '@node-rs/argon2';
import { Pool } from 'pg';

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

    const outletRes = await client.query<{ id: string }>(
      `INSERT INTO outlets (
         tenant_id, outlet_code, trade_name, legal_name, outlet_type,
         address_line1, city, state_name, pincode, phone, setup_completed_at
       )
       VALUES (
         $1, 'IND1', 'Rasava Indiranagar', 'Rasava Demo Hospitality Pvt Ltd', 'DINE_IN',
         '100 Feet Road, Indiranagar', 'Bengaluru', 'Karnataka', '560038', '+919876543210', now()
       )
       ON CONFLICT (tenant_id, outlet_code) DO UPDATE SET trade_name = EXCLUDED.trade_name
       RETURNING id`,
      [tenantId],
    );
    const outletId = outletRes.rows[0]!.id;

    await client.query(
      'INSERT INTO outlet_sync_cursors (outlet_id, tenant_id) VALUES ($1, $2) ON CONFLICT (outlet_id) DO NOTHING',
      [outletId, tenantId],
    );
    await client.query(
      'INSERT INTO outlet_settings (outlet_id, tenant_id) VALUES ($1, $2) ON CONFLICT (outlet_id) DO NOTHING',
      [outletId, tenantId],
    );
    await client.query(
      `INSERT INTO outlet_master_stations (tenant_id, outlet_id, station_code, status)
       VALUES ($1, $2, 'MS-IND1', 'UNPAIRED')
       ON CONFLICT (outlet_id) DO NOTHING`,
      [tenantId, outletId],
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

    // Seed starter roles
    const ownerRoleRes = await client.query<{ id: string }>(
      `INSERT INTO staff_roles (tenant_id, name, description, is_owner_role, max_discount_bps, max_void_minor)
       VALUES ($1, 'Owner', 'Full control across web and POS', TRUE, 10000, 100000000)
       ON CONFLICT (tenant_id, name) DO UPDATE SET is_owner_role = TRUE
       RETURNING id`,
      [tenantId],
    );
    const ownerRoleId = ownerRoleRes.rows[0]!.id;

    const mgrRoleRes = await client.query<{ id: string }>(
      `INSERT INTO staff_roles (tenant_id, name, description, is_owner_role, max_discount_bps, max_void_minor)
       VALUES ($1, 'Manager', 'Daily ops, web reports & POS overrides', FALSE, 5000, 500000)
       ON CONFLICT (tenant_id, name) DO UPDATE SET description = EXCLUDED.description
       RETURNING id`,
      [tenantId],
    );
    const mgrRoleId = mgrRoleRes.rows[0]!.id;
    for (const p of [...MANAGER_WEB_PERMS, 'pos.access', ...ALL_POS_PERMS]) {
      await client.query(
        'INSERT INTO staff_role_permissions (role_id, permission_code, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [mgrRoleId, p, tenantId],
      );
    }

    const billerRoleRes = await client.query<{ id: string }>(
      `INSERT INTO staff_roles (tenant_id, name, description, is_owner_role, max_discount_bps, max_void_minor)
       VALUES ($1, 'Biller', 'POS billing only (no web dashboard access by default)', FALSE, 1000, 0)
       ON CONFLICT (tenant_id, name) DO UPDATE SET description = EXCLUDED.description
       RETURNING id`,
      [tenantId],
    );
    const billerRoleId = billerRoleRes.rows[0]!.id;
    for (const p of ['pos.access', 'pos.order', 'pos.settle', 'pos.reprint', 'pos.discount']) {
      await client.query(
        'INSERT INTO staff_role_permissions (role_id, permission_code, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [billerRoleId, p, tenantId],
      );
    }

    // Seed owner universal account (owner@rasava.in / @owner / Rasava@1234)
    const ownerHash = await argon2Hash('Rasava@1234', ARGON2_OPTS);
    const ownerUserRes = await client.query<{ id: string }>(
      `INSERT INTO users (tenant_id, email, has_real_email, username, display_username, full_name, phone, platform_role, setup_completed_at)
       VALUES ($1, 'owner@rasava.in', TRUE, 'owner', 'owner', 'Rasava Owner', '+919876543210', 'USER', now())
       ON CONFLICT (username) DO UPDATE SET full_name = EXCLUDED.full_name
       RETURNING id`,
      [tenantId],
    );
    const ownerId = ownerUserRes.rows[0]!.id;
    await client.query(
      `INSERT INTO auth_accounts (user_id, account_id, provider_id, password)
       VALUES ($1, $2, 'credential', $3)
       ON CONFLICT (provider_id, account_id) DO UPDATE SET password = EXCLUDED.password`,
      [ownerId, ownerId, ownerHash],
    );
    await client.query(
      `INSERT INTO user_outlet_assignments (tenant_id, user_id, outlet_id, role_id, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       ON CONFLICT (user_id, outlet_id) DO UPDATE SET role_id = EXCLUDED.role_id`,
      [tenantId, ownerId, outletId, ownerRoleId],
    );

    // Seed POS-only biller with synthetic email (biller1 / Biller@123)
    const billerHash = await argon2Hash('Biller@123', ARGON2_OPTS);
    const billerRes = await client.query<{ id: string }>(
      `INSERT INTO users (tenant_id, email, has_real_email, username, display_username, full_name, platform_role, setup_completed_at)
       VALUES ($1, 'biller1@staff.internal.rasava', FALSE, 'biller1', 'biller1', 'Demo Biller', 'USER', now())
       ON CONFLICT (username) DO UPDATE SET full_name = EXCLUDED.full_name
       RETURNING id`,
      [tenantId],
    );
    const billerId = billerRes.rows[0]!.id;
    await client.query(
      `INSERT INTO auth_accounts (user_id, account_id, provider_id, password)
       VALUES ($1, $2, 'credential', $3)
       ON CONFLICT (provider_id, account_id) DO UPDATE SET password = EXCLUDED.password`,
      [billerId, billerId, billerHash],
    );
    await client.query(
      `INSERT INTO user_outlet_assignments (tenant_id, user_id, outlet_id, role_id, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       ON CONFLICT (user_id, outlet_id) DO UPDATE SET role_id = EXCLUDED.role_id`,
      [tenantId, billerId, outletId, billerRoleId],
    );

    await client.query('COMMIT');
    console.log('Seeded cleanly:');
    console.log('  Owner : owner@rasava.in (or @owner) / Rasava@1234  [Web + POS]');
    console.log('  Biller: @biller1 / Biller@123                      [POS only, synthetic email]');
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
