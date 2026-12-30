import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  bigint,
  integer,
  smallint,
  jsonb,
  date,
  primaryKey,
  unique,
} from 'drizzle-orm/pg-core';

// =====================================================================
// Unified Identity & Better Auth Tables (No strict tenant RLS)
// =====================================================================

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  legalName: text('legal_name').notNull(),
  displayName: text('display_name').notNull(),
  primaryEmail: text('primary_email').notNull(),
  primaryPhone: text('primary_phone').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
  email: text('email').notNull().unique(),
  hasRealEmail: boolean('has_real_email').notNull().default(true),
  emailVerified: boolean('email_verified').notNull().default(false),
  username: text('username').notNull().unique(),
  displayUsername: text('display_username'),
  phone: text('phone'),
  name: text('full_name').notNull(),
  image: text('image'),
  platformRole: text('platform_role').notNull().default('USER'),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  setupCompletedAt: timestamp('setup_completed_at', { withTimezone: true }),
  isActive: boolean('is_active').notNull().default(true),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authAccounts = pgTable(
  'auth_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique().on(t.providerId, t.accountId)],
);

export const authSessions = pgTable('auth_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authVerifications = pgTable('auth_verifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const platformAuditLogs = pgTable('platform_audit_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id'),
  outletId: uuid('outlet_id'),
  actorUserId: uuid('actor_user_id'),
  actorRole: text('actor_role'),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: uuid('entity_id'),
  metadata: jsonb('metadata').notNull().default({}),
  ipAddress: text('ip_address'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// =====================================================================
// Outlets, Roles & Universal Outlet Assignments (FORCE RLS)
// =====================================================================

export const outlets = pgTable('outlets', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  outletCode: text('outlet_code').notNull(),
  tradeName: text('trade_name').notNull(),
  legalName: text('legal_name').notNull(),
  outletType: text('outlet_type').notNull().default('DINE_IN'),
  setupCompletedAt: timestamp('setup_completed_at', { withTimezone: true }),
  gstin: text('gstin'),
  gstStateCode: text('gst_state_code'),
  panNumber: text('pan_number'),
  fssaiNumber: text('fssai_number'),
  addressLine1: text('address_line1').notNull(),
  addressLine2: text('address_line2'),
  city: text('city').notNull(),
  stateName: text('state_name').notNull(),
  pincode: text('pincode').notNull(),
  phone: text('phone').notNull(),
  email: text('email'),
  dayCutoffHour: smallint('day_cutoff_hour').notNull().default(4),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const staffRoles = pgTable('staff_roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  isOwnerRole: boolean('is_owner_role').notNull().default(false),
  maxDiscountBps: integer('max_discount_bps').notNull().default(0),
  maxVoidMinor: bigint('max_void_minor', { mode: 'number' }).notNull().default(0),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const staffRolePermissions = pgTable(
  'staff_role_permissions',
  {
    roleId: uuid('role_id').notNull(),
    permissionCode: text('permission_code').notNull(),
    tenantId: uuid('tenant_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionCode] })],
);

export const userOutletAssignments = pgTable('user_outlet_assignments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  outletId: uuid('outlet_id').notNull(),
  roleId: uuid('role_id').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const outletSyncCursors = pgTable('outlet_sync_cursors', {
  outletId: uuid('outlet_id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  settingsVersion: bigint('settings_version', { mode: 'number' }).notNull().default(1),
  staffVersion: bigint('staff_version', { mode: 'number' }).notNull().default(1),
  catalogVersion: bigint('catalog_version', { mode: 'number' }).notNull().default(1),
  tablesVersion: bigint('tables_version', { mode: 'number' }).notNull().default(1),
  inventoryVersion: bigint('inventory_version', { mode: 'number' }).notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const licensePlans = pgTable('license_plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  priceMinor: bigint('price_minor', { mode: 'number' }).notNull(),
  gstRateBps: integer('gst_rate_bps').notNull().default(0),
  durationDays: integer('duration_days').notNull(),
  graceDays: smallint('grace_days').notNull().default(7),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: smallint('sort_order').notNull().default(0),
});

export const outletLicenses = pgTable('outlet_licenses', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  outletId: uuid('outlet_id').notNull().unique(),
  planId: uuid('plan_id'),
  status: text('status').notNull().default('PENDING_ACTIVATION'),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  validUntil: timestamp('valid_until', { withTimezone: true }),
  graceUntil: timestamp('grace_until', { withTimezone: true }),
  licenseVersion: bigint('license_version', { mode: 'number' }).notNull().default(1),
  suspendedReason: text('suspended_reason'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const outletSettings = pgTable('outlet_settings', {
  outletId: uuid('outlet_id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  gstRegistrationType: text('gst_registration_type').notNull().default('UNREGISTERED'),
  taxPricingMode: text('tax_pricing_mode').notNull().default('EXCLUSIVE'),
  roundingMode: text('rounding_mode').notNull().default('NEAREST_WHOLE'),
  discountBase: text('discount_base').notNull().default('PRE_TAX'),
  invoiceNumberTemplate: text('invoice_number_template').notNull().default('INV/{FY}/{SEQ:5}'),
  kotPrefix: text('kot_prefix').notNull().default('K'),
  kotDailyReset: boolean('kot_daily_reset').notNull().default(true),
  sessionTtlHours: smallint('session_ttl_hours').notNull().default(12),
  kdsWarningMinutes: smallint('kds_warning_minutes').notNull().default(10),
  kdsOverdueMinutes: smallint('kds_overdue_minutes').notNull().default(20),
  defaultCreditTermDays: smallint('default_credit_term_days').notNull().default(7),
  blockOverdueCredit: boolean('block_overdue_credit').notNull().default(false),
  upiVpa: text('upi_vpa'),
  upiPayeeName: text('upi_payee_name'),
  receiptHeader: text('receipt_header').notNull().default(''),
  receiptFooter: text('receipt_footer').notNull().default('Thank you! Visit again.'),
  printUpiQr: boolean('print_upi_qr').notNull().default(true),
  autoPrintKot: boolean('auto_print_kot').notNull().default(true),
  autoPrintBill: boolean('auto_print_bill').notNull().default(false),
  receiptShowHsn: boolean('receipt_show_hsn').notNull().default(false),
  receiptShowBreakup: boolean('receipt_show_breakup').notNull().default(true),
  billCopies: smallint('bill_copies').notNull().default(1),
  kotShowGuestName: boolean('kot_show_guest_name').notNull().default(false),
  requireVoidReason: boolean('require_void_reason').notNull().default(true),
  customCharges: jsonb('custom_charges').notNull().default([]),
  inventoryMode: text('inventory_mode').notNull().default('DISABLED'),
  inventoryDeductionMode: text('inventory_deduction_mode').notNull().default('ON_SALE_ASYNC'),
  autoUnavailableOnZeroStock: boolean('auto_unavailable_on_zero_stock').notNull().default(false),
  inventoryBlindCount: boolean('inventory_blind_count').notNull().default(true),
  inventoryDefaultStorageAreas: jsonb('inventory_default_storage_areas').notNull().default([]),
  inventoryAllowNegativeStock: boolean('inventory_allow_negative_stock').notNull().default(true),
  inventoryEodLastRunDate: date('inventory_eod_last_run_date'),
  priceAlertThresholdBps: integer('price_alert_threshold_bps').notNull().default(1000),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const floorSections = pgTable('floor_sections', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  outletId: uuid('outlet_id').notNull(),
  name: text('name').notNull(),
  displayOrder: smallint('display_order').notNull().default(1),
  isActive: boolean('is_active').notNull().default(true),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const diningTables = pgTable('dining_tables', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  outletId: uuid('outlet_id').notNull(),
  sectionId: uuid('section_id'),
  tableCode: text('table_code').notNull(),
  seatCapacity: smallint('seat_capacity'),
  displayOrder: smallint('display_order').notNull().default(1),
  isActive: boolean('is_active').notNull().default(true),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const menuCategories = pgTable('menu_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  outletId: uuid('outlet_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  imageUrl: text('image_url'),
  defaultKitchenStation: text('default_kitchen_station'),
  defaultGstRateBps: integer('default_gst_rate_bps'),
  availabilitySchedule: jsonb('availability_schedule'),
  displayOrder: smallint('display_order').notNull().default(1),
  isActive: boolean('is_active').notNull().default(true),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const menuItems = pgTable('menu_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  outletId: uuid('outlet_id').notNull(),
  categoryId: uuid('category_id').notNull(),
  name: text('name').notNull(),
  shortCode: text('short_code'),
  kotPrintName: text('kot_print_name'),
  barcode: text('barcode'),
  mrpMinor: bigint('mrp_minor', { mode: 'number' }),
  description: text('description').notNull().default(''),
  imageUrl: text('image_url'),
  itemKind: text('item_kind').notNull().default('PREPARED'),
  dietaryType: text('dietary_type').notNull().default('VEG'),
  tags: text('tags').array().notNull().default([]),
  orderTypes: text('order_types').array().notNull().default(['DINE_IN', 'TAKEAWAY', 'DELIVERY']),
  prepTimeMinutes: smallint('prep_time_minutes'),
  allowDecimals: boolean('allow_decimals').notNull().default(false),
  unitLabel: text('unit_label').notNull().default('pcs'),
  basePriceMinor: bigint('base_price_minor', { mode: 'number' }).notNull().default(0),
  packingChargeMinor: bigint('packing_charge_minor', { mode: 'number' }).notNull().default(0),
  packingChargeMode: text('packing_charge_mode').notNull().default('PER_ITEM'),
  gstRateBps: integer('gst_rate_bps').notNull().default(500),
  isTaxInclusive: boolean('is_tax_inclusive'),
  hsnSacCode: text('hsn_sac_code'),
  kitchenStation: text('kitchen_station').notNull().default('KITCHEN'),
  availabilitySchedule: jsonb('availability_schedule'),
  hasVariations: boolean('has_variations').notNull().default(false),
  isFavorite: boolean('is_favorite').notNull().default(false),
  isDiscountable: boolean('is_discountable').notNull().default(true),
  isOpenPrice: boolean('is_open_price').notNull().default(false),
  isAvailable: boolean('is_available').notNull().default(true),
  autoTurnOnAt: timestamp('auto_turn_on_at', { withTimezone: true }),
  directInventoryItemId: uuid('direct_inventory_item_id'),
  displayOrder: smallint('display_order').notNull().default(1),
  isActive: boolean('is_active').notNull().default(true),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// Drizzle adapter schema export keyed by Better Auth modelName values
export const authSchema = {
  users,
  auth_accounts: authAccounts,
  auth_sessions: authSessions,
  auth_verifications: authVerifications,
};
