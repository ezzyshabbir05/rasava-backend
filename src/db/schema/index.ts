import { customType, pgTable, bigint, text, timestamp, boolean, unique, check, uuid, uniqueIndex, index, foreignKey, jsonb, smallint, integer, pgPolicy, date, primaryKey, pgEnum } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
	dataType() {
		return "bytea";
	},
});

export const licenseStatus = pgEnum("license_status", ['PENDING_ACTIVATION', 'ACTIVE', 'GRACE_PERIOD', 'EXPIRED', 'SUSPENDED', 'CANCELLED'])
export const outletType = pgEnum("outlet_type", ['DINE_IN', 'FINE_DINING', 'DHABA_FAMILY', 'BUFFET', 'QSR', 'CAFE', 'CLOUD_KITCHEN', 'BAR', 'BAKERY', 'SWEET_SHOP_MITHAI', 'DESSERT_ICE_CREAM', 'FOOD_COURT', 'FOOD_TRUCK_KIOSK', 'CATERING_BANQUET'])
export const pairingRequestStatus = pgEnum("pairing_request_status", ['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CONSUMED'])
export const stationStatus = pgEnum("station_status", ['UNPAIRED', 'ACTIVE', 'REVOKED'])


export const sqlxMigrations = pgTable("_sqlx_migrations", {
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).primaryKey().notNull(),
	description: text().notNull(),
	installedOn: timestamp("installed_on", { withTimezone: true }).defaultNow().notNull(),
	success: boolean().notNull(),
	checksum: bytea("checksum").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	executionTime: bigint("execution_time", { mode: "number" }).notNull(),
});

export const tenants = pgTable("tenants", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	code: text().notNull(),
	legalName: text("legal_name").notNull(),
	displayName: text("display_name").notNull(),
	primaryEmail: text("primary_email").notNull(),
	primaryPhone: text("primary_phone").notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	unique("tenants_code_key").on(table.code),
	check("tenants_code_check", sql`char_length(btrim(code)) >= 2`),
	check("tenants_display_name_check", sql`char_length(btrim(display_name)) >= 1`),
	check("tenants_legal_name_check", sql`char_length(btrim(legal_name)) >= 1`),
]);

export const users = pgTable("users", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id"),
	email: text("email").notNull(),
	hasRealEmail: boolean("has_real_email").default(true).notNull(),
	emailVerified: boolean("email_verified").default(false).notNull(),
	username: text().notNull(),
	displayUsername: text("display_username"),
	phone: text(),
	name: text("full_name").notNull(),
	image: text(),
	platformRole: text("platform_role").default('USER').notNull(),
	isOwner: boolean("is_owner").default(false).notNull(),
	canAccessMultipleOutlets: boolean("can_access_multiple_outlets").default(false).notNull(),
	primaryOutletId: uuid("primary_outlet_id"),
	mustChangePassword: boolean("must_change_password").default(false).notNull(),
	setupCompletedAt: timestamp("setup_completed_at", { withTimezone: true }),
	posPinHash: text("pos_pin_hash"),
	posPinUpdatedAt: timestamp("pos_pin_updated_at", { withTimezone: true }),
	isActive: boolean("is_active").default(true).notNull(),
	lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("idx_users_one_owner_per_tenant").using("btree", table.tenantId.asc().nullsLast()).where(sql`((is_owner = true) AND (tenant_id IS NOT NULL))`),
	index("idx_users_primary_outlet_id").using("btree", table.primaryOutletId.asc().nullsLast()).where(sql`(primary_outlet_id IS NOT NULL)`),
	index("idx_users_tenant_id").using("btree", table.tenantId.asc().nullsLast()).where(sql`(tenant_id IS NOT NULL)`),
	foreignKey({
			columns: [table.primaryOutletId],
			foreignColumns: [outlets.id],
			name: "fk_users_primary_outlet"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "users_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("users_email_key").on(table.email),
	unique("users_username_key").on(table.username),
	check("users_check", sql`((platform_role = ANY (ARRAY['PLATFORM_ADMIN'::text, 'SUPPORT_ADMIN'::text])) AND (tenant_id IS NULL)) OR ((platform_role = 'USER'::text) AND (tenant_id IS NOT NULL))`),
	check("users_full_name_check", sql`char_length(btrim(full_name)) >= 1`),
	check("users_platform_role_check", sql`platform_role = ANY (ARRAY['PLATFORM_ADMIN'::text, 'SUPPORT_ADMIN'::text, 'USER'::text])`),
	check("users_username_check", sql`(username = lower(btrim(username))) AND (username ~ '^[a-z0-9][a-z0-9._-]{1,49}$'::text)`),
]);

export const authAccounts = pgTable("auth_accounts", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	userId: uuid("user_id").notNull(),
	accountId: text("account_id").notNull(),
	providerId: text("provider_id").notNull(),
	accessToken: text("access_token"),
	refreshToken: text("refresh_token"),
	idToken: text("id_token"),
	accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
	refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
	scope: text(),
	password: text(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_auth_accounts_user_id").using("btree", table.userId.asc().nullsLast()),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "auth_accounts_user_id_fkey"
		}).onDelete("cascade"),
	unique("auth_accounts_provider_id_account_id_key").on(table.accountId, table.providerId),
]);

export const authSessions = pgTable("auth_sessions", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	userId: uuid("user_id").notNull(),
	token: text().notNull(),
	expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
	ipAddress: text("ip_address"),
	userAgent: text("user_agent"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_auth_sessions_expires_at").using("btree", table.expiresAt.asc().nullsLast()),
	index("idx_auth_sessions_user_id").using("btree", table.userId.asc().nullsLast()),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "auth_sessions_user_id_fkey"
		}).onDelete("cascade"),
	unique("auth_sessions_token_key").on(table.token),
]);

export const authVerifications = pgTable("auth_verifications", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	identifier: text().notNull(),
	value: text().notNull(),
	expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_auth_verifications_identifier").using("btree", table.identifier.asc().nullsLast()),
]);

export const platformAuditLogs = pgTable("platform_audit_logs", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id"),
	outletId: uuid("outlet_id"),
	actorUserId: uuid("actor_user_id"),
	actorRole: text("actor_role"),
	action: text().notNull(),
	entityType: text("entity_type").notNull(),
	entityId: uuid("entity_id"),
	metadata: jsonb().default({}).notNull(),
	ipAddress: text("ip_address"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_platform_audit_logs_created").using("btree", table.createdAt.desc().nullsFirst()),
	index("idx_platform_audit_logs_outlet").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()).where(sql`(outlet_id IS NOT NULL)`),
	index("idx_platform_audit_logs_tenant").using("btree", table.tenantId.asc().nullsLast(), table.createdAt.desc().nullsFirst()).where(sql`(tenant_id IS NOT NULL)`),
]);

export const receiptSequences = pgTable("receipt_sequences", {
	fiscalYearCode: text("fiscal_year_code").primaryKey().notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	lastSequence: bigint("last_sequence", { mode: "number" }).default(0).notNull(),
}, (table) => [
	check("receipt_sequences_last_sequence_check", sql`last_sequence >= 0`),
]);

export const idempotencyKeys = pgTable("idempotency_keys", {
	idempotencyKey: text("idempotency_key").primaryKey().notNull(),
	actorUserId: uuid("actor_user_id"),
	endpoint: text().notNull(),
	requestHash: text("request_hash").notNull(),
	statusCode: smallint("status_code").notNull(),
	responseBody: jsonb("response_body").notNull(),
	expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_idempotency_keys_expires").using("btree", table.expiresAt.asc().nullsLast()),
	foreignKey({
			columns: [table.actorUserId],
			foreignColumns: [users.id],
			name: "idempotency_keys_actor_user_id_fkey"
		}).onDelete("set null"),
]);

export const licensePlans = pgTable("license_plans", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	code: text().notNull(),
	name: text().notNull(),
	description: text().default('').notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	priceMinor: bigint("price_minor", { mode: "number" }).notNull(),
	gstRateBps: integer("gst_rate_bps").default(0).notNull(),
	durationDays: integer("duration_days").notNull(),
	graceDays: smallint("grace_days").default(7).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	sortOrder: smallint("sort_order").default(0).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	unique("license_plans_code_key").on(table.code),
	check("license_plans_duration_days_check", sql`duration_days > 0`),
	check("license_plans_grace_days_check", sql`grace_days >= 0`),
	check("license_plans_gst_rate_bps_check", sql`(gst_rate_bps >= 0) AND (gst_rate_bps <= 10000)`),
	check("license_plans_price_minor_check", sql`price_minor >= 0`),
]);

export const masterStationTokens = pgTable("master_station_tokens", {
	stationId: uuid("station_id").primaryKey().notNull(),
	tokenHash: text("token_hash").notNull(),
	prevTokenHash: text("prev_token_hash"),
	prevTokenGraceUntil: timestamp("prev_token_grace_until", { withTimezone: true }),
	rotatedAt: timestamp("rotated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.stationId],
			foreignColumns: [outletMasterStations.id],
			name: "master_station_tokens_station_id_fkey"
		}).onDelete("cascade"),
	unique("master_station_tokens_token_hash_key").on(table.tokenHash),
	unique("master_station_tokens_prev_token_hash_key").on(table.prevTokenHash),
]);

export const pairingRequests = pgTable("pairing_requests", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	userCodeHash: text("user_code_hash").notNull(),
	userCodeMasked: text("user_code_masked").notNull(),
	pollSecretHash: text("poll_secret_hash").notNull(),
	devicePubkeyB64: text("device_pubkey_b64").notNull(),
	hardwareIdHash: text("hardware_id_hash"),
	hostname: text(),
	osInfo: text("os_info"),
	appVersion: text("app_version"),
	ipAddress: text("ip_address"),
	status: pairingRequestStatus().default('PENDING').notNull(),
	approvedTenantId: uuid("approved_tenant_id"),
	approvedOutletId: uuid("approved_outlet_id"),
	approvedByUserId: uuid("approved_by_user_id"),
	approvedAt: timestamp("approved_at", { withTimezone: true }),
	rejectedReason: text("rejected_reason"),
	expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
	consumedAt: timestamp("consumed_at", { withTimezone: true }),
	protocolVersion: integer("protocol_version"),
	capabilities: jsonb().default([]).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_pairing_requests_active").using("btree", table.status.asc().nullsLast(), table.expiresAt.asc().nullsLast()).where(sql`(status = ANY (ARRAY['PENDING'::pairing_request_status, 'APPROVED'::pairing_request_status]))`),
	foreignKey({
			columns: [table.approvedByUserId],
			foreignColumns: [users.id],
			name: "pairing_requests_approved_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.approvedOutletId, table.approvedTenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "pairing_requests_approved_outlet_id_approved_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.approvedTenantId],
			foreignColumns: [tenants.id],
			name: "pairing_requests_approved_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("pairing_requests_user_code_hash_key").on(table.userCodeHash),
	unique("pairing_requests_poll_secret_hash_key").on(table.pollSecretHash),
]);

export const pairingAttempts = pgTable("pairing_attempts", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	action: text().notNull(),
	ipAddress: text("ip_address").notNull(),
	codePrefix: text("code_prefix"),
	outcome: text().notNull(),
	outletId: uuid("outlet_id"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_pairing_attempts_created").using("btree", table.createdAt.desc().nullsFirst()),
	index("idx_pairing_attempts_ip_time").using("btree", table.action.asc().nullsLast(), table.ipAddress.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
]);

export const outlets = pgTable("outlets", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletCode: text("outlet_code").notNull(),
	tradeName: text("trade_name").notNull(),
	legalName: text("legal_name").notNull(),
	outletType: outletType("outlet_type").default('DINE_IN').notNull(),
	ownershipType: text("ownership_type").default('INDEPENDENT').notNull(),
	setupCompletedAt: timestamp("setup_completed_at", { withTimezone: true }),
	gstin: text(),
	gstStateCode: text("gst_state_code"),
	panNumber: text("pan_number"),
	fssaiNumber: text("fssai_number"),
	addressLine1: text("address_line1").notNull(),
	addressLine2: text("address_line2"),
	city: text().notNull(),
	stateName: text("state_name").notNull(),
	pincode: text().notNull(),
	phone: text().notNull(),
	email: text("email"),
	dayCutoffHour: smallint("day_cutoff_hour").default(4).notNull(),
	configSchemaVersion: smallint("config_schema_version").default(1).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_outlets_gstin").using("btree", table.gstin.asc().nullsLast()).where(sql`(gstin IS NOT NULL)`),
	index("idx_outlets_tenant_id").using("btree", table.tenantId.asc().nullsLast()),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "outlets_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("outlets_tenant_id_outlet_code_key").on(table.outletCode, table.tenantId),
	unique("outlets_id_tenant_id_key").on(table.id, table.tenantId),
	pgPolicy("outlets_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("outlets_day_cutoff_hour_check", sql`(day_cutoff_hour >= 0) AND (day_cutoff_hour <= 12)`),
	check("outlets_fssai_number_check", sql`(fssai_number IS NULL) OR (fssai_number ~ '^[0-9]{14}$'::text)`),
	check("outlets_gst_state_code_check", sql`(gst_state_code IS NULL) OR (gst_state_code ~ '^[0-9]{2}$'::text)`),
	check("outlets_gstin_check", sql`(gstin IS NULL) OR (gstin ~ '^[0-9A-Z]{15}$'::text)`),
	check("outlets_legal_name_check", sql`char_length(btrim(legal_name)) >= 1`),
	check("outlets_outlet_code_check", sql`char_length(btrim(outlet_code)) >= 1`),
	check("outlets_ownership_type_check", sql`ownership_type = ANY (ARRAY['INDEPENDENT'::text, 'COCO'::text, 'FOFO'::text, 'FICO'::text, 'COFO'::text, 'CENTRAL_KITCHEN'::text])`),
	check("outlets_pan_number_check", sql`(pan_number IS NULL) OR (pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'::text)`),
	check("outlets_pincode_check", sql`pincode ~ '^[0-9]{6}$'::text`),
	check("outlets_trade_name_check", sql`char_length(btrim(trade_name)) >= 1`),
]);

export const outletLicenses = pgTable("outlet_licenses", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	planId: uuid("plan_id"),
	status: licenseStatus().default('PENDING_ACTIVATION').notNull(),
	startsAt: timestamp("starts_at", { withTimezone: true }),
	validUntil: timestamp("valid_until", { withTimezone: true }),
	graceUntil: timestamp("grace_until", { withTimezone: true }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	licenseVersion: bigint("license_version", { mode: "number" }).default(1).notNull(),
	suspendedReason: text("suspended_reason"),
	updatedByUserId: uuid("updated_by_user_id"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_outlet_licenses_status").using("btree", table.status.asc().nullsLast()),
	index("idx_outlet_licenses_valid_until").using("btree", table.validUntil.asc().nullsLast()).where(sql`(valid_until IS NOT NULL)`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "outlet_licenses_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.planId],
			foreignColumns: [licensePlans.id],
			name: "outlet_licenses_plan_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "outlet_licenses_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.updatedByUserId],
			foreignColumns: [users.id],
			name: "outlet_licenses_updated_by_user_id_fkey"
		}).onDelete("set null"),
	unique("outlet_licenses_outlet_id_key").on(table.outletId),
	unique("outlet_licenses_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("outlet_licenses_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("outlet_licenses_check", sql`(valid_until IS NULL) OR (starts_at IS NULL) OR (valid_until >= starts_at)`),
	check("outlet_licenses_check1", sql`(grace_until IS NULL) OR (valid_until IS NULL) OR (grace_until >= valid_until)`),
	check("outlet_licenses_license_version_check", sql`license_version >= 1`),
]);

export const paymentBatches = pgTable("payment_batches", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id"),
	paymentMode: text("payment_mode"),
	paymentReference: text("payment_reference"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	totalAmountMinor: bigint("total_amount_minor", { mode: "number" }).default(0).notNull(),
	outletCount: integer("outlet_count").default(1).notNull(),
	notes: text(),
	performedByUserId: uuid("performed_by_user_id"),
	isVoided: boolean("is_voided").default(false).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("idx_payment_batches_unique_ref").using("btree", sql`upper(payment_reference)`).where(sql`((payment_reference IS NOT NULL) AND (payment_reference <> ''::text) AND (is_voided = false))`),
	foreignKey({
			columns: [table.performedByUserId],
			foreignColumns: [users.id],
			name: "payment_batches_performed_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "payment_batches_tenant_id_fkey"
		}).onDelete("set null"),
	pgPolicy("payment_batches_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("payment_batches_outlet_count_check", sql`outlet_count >= 1`),
	check("payment_batches_payment_mode_check", sql`(payment_mode IS NULL) OR (char_length(btrim(payment_mode)) >= 1)`),
	check("payment_batches_total_amount_minor_check", sql`total_amount_minor >= 0`),
]);

export const licenseTransactions = pgTable("license_transactions", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	outletLicenseId: uuid("outlet_license_id").notNull(),
	paymentBatchId: uuid("payment_batch_id"),
	planId: uuid("plan_id"),
	action: text().notNull(),
	durationDays: integer("duration_days").default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	baseAmountMinor: bigint("base_amount_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	discountMinor: bigint("discount_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	gstAmountMinor: bigint("gst_amount_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	totalAmountMinor: bigint("total_amount_minor", { mode: "number" }).default(0).notNull(),
	isComplimentary: boolean("is_complimentary").default(false).notNull(),
	paymentMode: text("payment_mode"),
	paymentReference: text("payment_reference"),
	receiptNumber: text("receipt_number"),
	prevValidUntil: timestamp("prev_valid_until", { withTimezone: true }),
	newValidUntil: timestamp("new_valid_until", { withTimezone: true }),
	notes: text(),
	performedByUserId: uuid("performed_by_user_id"),
	isVoided: boolean("is_voided").default(false).notNull(),
	voidedAt: timestamp("voided_at", { withTimezone: true }),
	voidedByUserId: uuid("voided_by_user_id"),
	voidReason: text("void_reason"),
	reversesTransactionId: uuid("reverses_transaction_id"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_license_transactions_batch").using("btree", table.paymentBatchId.asc().nullsLast()).where(sql`(payment_batch_id IS NOT NULL)`),
	index("idx_license_transactions_license").using("btree", table.outletLicenseId.asc().nullsLast()),
	index("idx_license_transactions_outlet").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "license_transactions_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.outletLicenseId, table.tenantId, table.outletId],
			foreignColumns: [outletLicenses.id, outletLicenses.tenantId, outletLicenses.outletId],
			name: "license_transactions_outlet_license_id_tenant_id_outlet_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.paymentBatchId],
			foreignColumns: [paymentBatches.id],
			name: "license_transactions_payment_batch_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.performedByUserId],
			foreignColumns: [users.id],
			name: "license_transactions_performed_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.planId],
			foreignColumns: [licensePlans.id],
			name: "license_transactions_plan_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.reversesTransactionId],
			foreignColumns: [table.id],
			name: "license_transactions_reverses_transaction_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "license_transactions_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.voidedByUserId],
			foreignColumns: [users.id],
			name: "license_transactions_voided_by_user_id_fkey"
		}).onDelete("set null"),
	unique("license_transactions_receipt_number_key").on(table.receiptNumber),
	pgPolicy("license_transactions_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("license_transactions_action_check", sql`action = ANY (ARRAY['ACTIVATE'::text, 'RENEW'::text, 'EXTEND_DAYS'::text, 'SUSPEND'::text, 'REACTIVATE'::text, 'VOID'::text])`),
	check("license_transactions_base_amount_minor_check", sql`base_amount_minor >= 0`),
	check("license_transactions_discount_minor_check", sql`discount_minor >= 0`),
	check("license_transactions_duration_days_check", sql`duration_days >= 0`),
	check("license_transactions_gst_amount_minor_check", sql`gst_amount_minor >= 0`),
	check("license_transactions_payment_mode_check", sql`(payment_mode IS NULL) OR (char_length(btrim(payment_mode)) >= 1)`),
	check("license_transactions_total_amount_minor_check", sql`total_amount_minor >= 0`),
]);

export const outletMasterStations = pgTable("outlet_master_stations", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	stationCode: text("station_code").notNull(),
	status: stationStatus().default('UNPAIRED').notNull(),
	devicePubkeyB64: text("device_pubkey_b64"),
	hardwareIdHash: text("hardware_id_hash"),
	hostname: text(),
	osInfo: text("os_info"),
	appVersion: text("app_version"),
	lastIp: text("last_ip"),
	lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
	pairedAt: timestamp("paired_at", { withTimezone: true }),
	protocolVersion: integer("protocol_version"),
	capabilities: jsonb().default([]).notNull(),
	lastCompatStatus: text("last_compat_status"),
	lanClientsSnapshot: jsonb("lan_clients_snapshot").default([]).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("idx_oms_active_pubkey").using("btree", table.devicePubkeyB64.asc().nullsLast()).where(sql`((status = 'ACTIVE'::station_status) AND (device_pubkey_b64 IS NOT NULL))`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "outlet_master_stations_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "outlet_master_stations_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("outlet_master_stations_outlet_id_key").on(table.outletId),
	unique("outlet_master_stations_tenant_id_station_code_key").on(table.stationCode, table.tenantId),
	unique("outlet_master_stations_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("outlet_master_stations_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
]);

export const masterStationEvents = pgTable("master_station_events", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	stationId: uuid("station_id").notNull(),
	eventType: text("event_type").notNull(),
	hostname: text(),
	hardwareIdHash: text("hardware_id_hash"),
	ipAddress: text("ip_address"),
	actorUserId: uuid("actor_user_id"),
	actorRole: text("actor_role"),
	reason: text(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_mse_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.actorUserId],
			foreignColumns: [users.id],
			name: "master_station_events_actor_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.stationId, table.tenantId, table.outletId],
			foreignColumns: [outletMasterStations.id, outletMasterStations.tenantId, outletMasterStations.outletId],
			name: "master_station_events_station_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "master_station_events_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("master_station_events_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("master_station_events_event_type_check", sql`event_type = ANY (ARRAY['LINKED'::text, 'REPLACED'::text, 'UNLINKED'::text, 'REVOKED'::text])`),
]);

export const outletSyncCursors = pgTable("outlet_sync_cursors", {
	outletId: uuid("outlet_id").primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	settingsVersion: bigint("settings_version", { mode: "number" }).default(1).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	staffVersion: bigint("staff_version", { mode: "number" }).default(1).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	catalogVersion: bigint("catalog_version", { mode: "number" }).default(1).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	tablesVersion: bigint("tables_version", { mode: "number" }).default(1).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	inventoryVersion: bigint("inventory_version", { mode: "number" }).default(1).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "outlet_sync_cursors_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "outlet_sync_cursors_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("outlet_sync_cursors_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("outlet_sync_cursors_catalog_version_check", sql`catalog_version >= 1`),
	check("outlet_sync_cursors_inventory_version_check", sql`inventory_version >= 1`),
	check("outlet_sync_cursors_settings_version_check", sql`settings_version >= 1`),
	check("outlet_sync_cursors_staff_version_check", sql`staff_version >= 1`),
	check("outlet_sync_cursors_tables_version_check", sql`tables_version >= 1`),
]);

export const outletSettings = pgTable("outlet_settings", {
	outletId: uuid("outlet_id").primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	gstRegistrationType: text("gst_registration_type").default('UNREGISTERED').notNull(),
	taxPricingMode: text("tax_pricing_mode").default('EXCLUSIVE').notNull(),
	roundingMode: text("rounding_mode").default('NEAREST_WHOLE').notNull(),
	discountBase: text("discount_base").default('PRE_TAX').notNull(),
	invoiceNumberTemplate: text("invoice_number_template").default('INV/{FY}/{SEQ:5}').notNull(),
	kotPrefix: text("kot_prefix").default('K').notNull(),
	kotDailyReset: boolean("kot_daily_reset").default(true).notNull(),
	kotCopies: smallint("kot_copies").default(1).notNull(),
	specifiedPremises18pct: boolean("specified_premises_18pct").default(false).notNull(),
	operationalConfig: jsonb("operational_config").default({}).notNull(),
	sessionTtlHours: smallint("session_ttl_hours").default(12).notNull(),
	kdsWarningMinutes: smallint("kds_warning_minutes").default(10).notNull(),
	kdsOverdueMinutes: smallint("kds_overdue_minutes").default(20).notNull(),
	defaultCreditTermDays: smallint("default_credit_term_days").default(7).notNull(),
	blockOverdueCredit: boolean("block_overdue_credit").default(false).notNull(),
	upiVpa: text("upi_vpa"),
	upiPayeeName: text("upi_payee_name"),
	receiptHeader: text("receipt_header").default('').notNull(),
	receiptFooter: text("receipt_footer").default('Thank you! Visit again.').notNull(),
	printUpiQr: boolean("print_upi_qr").default(true).notNull(),
	autoPrintKot: boolean("auto_print_kot").default(true).notNull(),
	autoPrintBill: boolean("auto_print_bill").default(false).notNull(),
	receiptShowHsn: boolean("receipt_show_hsn").default(false).notNull(),
	receiptShowBreakup: boolean("receipt_show_breakup").default(true).notNull(),
	billCopies: smallint("bill_copies").default(1).notNull(),
	kotShowGuestName: boolean("kot_show_guest_name").default(false).notNull(),
	requireVoidReason: boolean("require_void_reason").default(true).notNull(),
	customCharges: jsonb("custom_charges").default([]).notNull(),
	inventoryMode: text("inventory_mode").default('DISABLED').notNull(),
	inventoryDeductionMode: text("inventory_deduction_mode").default('ON_SALE_ASYNC').notNull(),
	autoUnavailableOnZeroStock: boolean("auto_unavailable_on_zero_stock").default(false).notNull(),
	inventoryBlindCount: boolean("inventory_blind_count").default(true).notNull(),
	inventoryDefaultStorageAreas: jsonb("inventory_default_storage_areas").default(["Dry Store","Walk-in Cooler","Freezer","Kitchen Line","Bar","Packaging"]).notNull(),
	inventoryAllowNegativeStock: boolean("inventory_allow_negative_stock").default(true).notNull(),
	inventoryConfig: jsonb("inventory_config").default({}).notNull(),
	inventoryEodLastRunDate: date("inventory_eod_last_run_date"),
	priceAlertThresholdBps: integer("price_alert_threshold_bps").default(1000).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "outlet_settings_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "outlet_settings_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("outlet_settings_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("outlet_settings_bill_copies_check", sql`(bill_copies >= 1) AND (bill_copies <= 3)`),
	check("outlet_settings_check", sql`kds_overdue_minutes >= kds_warning_minutes`),
	check("outlet_settings_default_credit_term_days_check", sql`(default_credit_term_days >= 0) AND (default_credit_term_days <= 365)`),
	check("outlet_settings_discount_base_check", sql`discount_base = ANY (ARRAY['PRE_TAX'::text, 'POST_TAX'::text])`),
	check("outlet_settings_gst_registration_type_check", sql`gst_registration_type = ANY (ARRAY['REGULAR'::text, 'COMPOSITION'::text, 'UNREGISTERED'::text])`),
	check("outlet_settings_inventory_deduction_mode_check", sql`inventory_deduction_mode = ANY (ARRAY['ON_SALE_ASYNC'::text, 'EOD_THEORETICAL'::text, 'MANUAL_AUDIT_ONLY'::text])`),
	check("outlet_settings_inventory_mode_check", sql`inventory_mode = ANY (ARRAY['DISABLED'::text, 'SIMPLE_STOCK'::text, 'TRACKED'::text])`),
	check("outlet_settings_kot_copies_check", sql`(kot_copies >= 1) AND (kot_copies <= 2)`),
	check("outlet_settings_invoice_number_template_check", sql`(char_length(invoice_number_template) >= 1) AND (char_length(invoice_number_template) <= 64)`),
	check("outlet_settings_kds_overdue_minutes_check", sql`(kds_overdue_minutes >= 1) AND (kds_overdue_minutes <= 1440)`),
	check("outlet_settings_kds_warning_minutes_check", sql`(kds_warning_minutes >= 1) AND (kds_warning_minutes <= 1440)`),
	check("outlet_settings_price_alert_threshold_bps_check", sql`(price_alert_threshold_bps >= 0) AND (price_alert_threshold_bps <= 10000)`),
	check("outlet_settings_rounding_mode_check", sql`char_length(btrim(rounding_mode)) >= 1`),
	check("outlet_settings_session_ttl_hours_check", sql`(session_ttl_hours >= 1) AND (session_ttl_hours <= 168)`),
	check("outlet_settings_tax_pricing_mode_check", sql`tax_pricing_mode = ANY (ARRAY['INCLUSIVE'::text, 'EXCLUSIVE'::text])`),
	check("outlet_settings_upi_vpa_check", sql`(upi_vpa IS NULL) OR (upi_vpa ~ '^[a-zA-Z0-9.\-_]{2,}@[a-zA-Z]{2,}$'::text)`),
	check("outlet_settings_version_check", sql`version >= 1`),
]);

export const orderChannels = pgTable("order_channels", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	code: text().notNull(),
	label: text().notNull(),
	requiresTable: boolean("requires_table").default(false).notNull(),
	requiresAddress: boolean("requires_address").default(false).notNull(),
	requiresPhone: boolean("requires_phone").default(false).notNull(),
	requiresRider: boolean("requires_rider").default(false).notNull(),
	paymentTimingOverride: text("payment_timing_override").default('INHERIT').notNull(),
	kitchenHandlingHint: text("kitchen_handling_hint").default('NONE').notNull(),
	taxSupplyType: text("tax_supply_type").default('RESTAURANT_SERVICE').notNull(),
	autoApplyPackingCharges: boolean("auto_apply_packing_charges").default(false).notNull(),
	channelShortPrefix: text("channel_short_prefix").default('').notNull(),
	allowDiscounts: boolean("allow_discounts").default(true).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	displayOrder: smallint("display_order").default(0).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "order_channels_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("order_channels_tenant_id_code_key").on(table.code, table.tenantId),
	pgPolicy("order_channels_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("order_channels_code_check", sql`code = upper(code)`),
]);

export const paymentMethods = pgTable("payment_methods", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	code: text().notNull(),
	name: text().notNull(),
	isCreditAccount: boolean("is_credit_account").default(false).notNull(),
	requiresReference: boolean("requires_reference").default(false).notNull(),
	requiresCustomer: boolean("requires_customer").default(false).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	displayOrder: smallint("display_order").default(0).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "payment_methods_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("payment_methods_tenant_id_code_key").on(table.code, table.tenantId),
	pgPolicy("payment_methods_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("payment_methods_code_check", sql`code = upper(code)`),
]);

export const kitchenStations = pgTable("kitchen_stations", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	code: text().notNull(),
	name: text().notNull(),
	displayOrder: smallint("display_order").default(0).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "kitchen_stations_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "kitchen_stations_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("kitchen_stations_outlet_id_code_key").on(table.code, table.outletId),
	pgPolicy("kitchen_stations_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("kitchen_stations_code_check", sql`code = upper(code)`),
	check("kitchen_stations_version_check", sql`version >= 1`),
]);

export const cancellationReasons = pgTable("cancellation_reasons", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	reason: text().notNull(),
	displayOrder: smallint("display_order").default(0).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "cancellation_reasons_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("cancellation_reasons_tenant_id_reason_key").on(table.reason, table.tenantId),
	pgPolicy("cancellation_reasons_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
]);

export const cookingInstructionPresets = pgTable("cooking_instruction_presets", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id"),
	label: text().notNull(),
	displayOrder: smallint("display_order").default(0).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_cooking_presets_tenant_outlet").using("btree", table.tenantId.asc().nullsLast(), table.outletId.asc().nullsLast()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "cooking_instruction_presets_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "cooking_instruction_presets_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("cooking_instruction_presets_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
]);

export const userOutletAccess = pgTable("user_outlet_access", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	userId: uuid("user_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	title: text().default('Staff').notNull(),
	maxDiscountBps: integer("max_discount_bps").default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	maxVoidMinor: bigint("max_void_minor", { mode: "number" }).default(0).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	updatedByUserId: uuid("updated_by_user_id"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_user_outlet_access_outlet").using("btree", table.outletId.asc().nullsLast()),
	index("idx_user_outlet_access_tenant").using("btree", table.tenantId.asc().nullsLast()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "user_outlet_access_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "user_outlet_access_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.updatedByUserId],
			foreignColumns: [users.id],
			name: "user_outlet_access_updated_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: "user_outlet_access_user_id_fkey"
		}).onDelete("cascade"),
	unique("user_outlet_access_user_id_outlet_id_key").on(table.outletId, table.userId),
	unique("user_outlet_access_user_id_outlet_id_tenant_id_key").on(table.outletId, table.tenantId, table.userId),
	unique("user_outlet_access_id_tenant_id_key").on(table.id, table.tenantId),
	pgPolicy("user_outlet_access_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("user_outlet_access_max_discount_bps_check", sql`(max_discount_bps >= 0) AND (max_discount_bps <= 10000)`),
	check("user_outlet_access_max_void_minor_check", sql`max_void_minor >= 0`),
	check("user_outlet_access_title_check", sql`(char_length(btrim(title)) >= 1) AND (char_length(btrim(title)) <= 64)`),
	check("user_outlet_access_version_check", sql`version >= 1`),
]);

export const floorSections = pgTable("floor_sections", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	name: text().notNull(),
	displayOrder: smallint("display_order").default(1).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_floor_sections_outlet").using("btree", table.outletId.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	index("idx_floor_sections_outlet_active_order").using("btree", table.outletId.asc().nullsLast(), table.isActive.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	uniqueIndex("idx_floor_sections_outlet_lower_name").using("btree", sql`outlet_id`, sql`lower(btrim(name))`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "floor_sections_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "floor_sections_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("floor_sections_outlet_id_name_key").on(table.name, table.outletId),
	unique("floor_sections_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("floor_sections_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("floor_sections_name_check", sql`char_length(btrim(name)) >= 1`),
	check("floor_sections_version_check", sql`version >= 1`),
]);

export const diningTables = pgTable("dining_tables", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	sectionId: uuid("section_id"),
	tableCode: text("table_code").notNull(),
	seatCapacity: smallint("seat_capacity"),
	displayOrder: smallint("display_order").default(1).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_dining_tables_outlet_active_order").using("btree", table.outletId.asc().nullsLast(), table.isActive.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	index("idx_dining_tables_outlet_section").using("btree", table.outletId.asc().nullsLast(), table.sectionId.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "dining_tables_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.sectionId, table.tenantId, table.outletId],
			foreignColumns: [floorSections.id, floorSections.tenantId, floorSections.outletId],
			name: "dining_tables_section_id_tenant_id_outlet_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "dining_tables_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("dining_tables_outlet_id_table_code_key").on(table.outletId, table.tableCode),
	pgPolicy("dining_tables_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("chk_dining_tables_code_normalized", sql`(table_code = upper(btrim(table_code))) AND ((char_length(table_code) >= 1) AND (char_length(table_code) <= 16))`),
	check("dining_tables_seat_capacity_check", sql`(seat_capacity IS NULL) OR ((seat_capacity >= 1) AND (seat_capacity <= 500))`),
	check("dining_tables_table_code_check", sql`char_length(btrim(table_code)) >= 1`),
	check("dining_tables_version_check", sql`version >= 1`),
]);

export const menuSchedules = pgTable("menu_schedules", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	name: text().notNull(),
	windows: jsonb().default([]).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_menu_schedules_outlet").using("btree", table.outletId.asc().nullsLast(), table.isActive.asc().nullsLast(), table.name.asc().nullsLast()),
	uniqueIndex("idx_menu_schedules_outlet_lower_name").using("btree", sql`outlet_id`, sql`lower(btrim(name))`).where(sql`(is_active = true)`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "menu_schedules_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "menu_schedules_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("menu_schedules_id_tenant_id_outlet_id_key").on(table.id, table.tenantId, table.outletId),
	pgPolicy("menu_schedules_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
	check("menu_schedules_name_check", sql`(char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 64)`),
	check("menu_schedules_version_check", sql`version >= 1`),
]);

export const variationTemplates = pgTable("variation_templates", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	department: text().default('Portion').notNull(),
	name: text().notNull(),
	displayOrder: smallint("display_order").default(1).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_variation_templates_outlet").using("btree", table.outletId.asc().nullsLast(), table.isActive.asc().nullsLast(), table.department.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	uniqueIndex("idx_variation_templates_outlet_dept_name").using("btree", sql`outlet_id`, sql`lower(btrim(department))`, sql`lower(btrim(name))`).where(sql`(is_active = true)`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "variation_templates_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "variation_templates_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("variation_templates_id_tenant_id_outlet_id_key").on(table.id, table.tenantId, table.outletId),
	pgPolicy("variation_templates_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
	check("variation_templates_department_check", sql`(char_length(btrim(department)) >= 1) AND (char_length(btrim(department)) <= 48)`),
	check("variation_templates_name_check", sql`(char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 64)`),
	check("variation_templates_version_check", sql`version >= 1`),
]);

export const menuCategories = pgTable("menu_categories", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	name: text().notNull(),
	description: text().default('').notNull(),
	imageUrl: text("image_url"),
	scheduleId: uuid("schedule_id"),
	defaultCourseCode: text("default_course_code"),
	displayOrder: smallint("display_order").default(1).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_menu_categories_outlet").using("btree", table.outletId.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	index("idx_menu_categories_schedule").using("btree", table.scheduleId.asc().nullsLast()).where(sql`(schedule_id IS NOT NULL)`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "menu_categories_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.scheduleId, table.tenantId, table.outletId],
			foreignColumns: [menuSchedules.id, menuSchedules.tenantId, menuSchedules.outletId],
			name: "menu_categories_schedule_id_fkey"
		}),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "menu_categories_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("menu_categories_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("menu_categories_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("menu_categories_name_check", sql`char_length(btrim(name)) >= 1`),
	check("menu_categories_version_check", sql`version >= 1`),
]);

export const menuItems = pgTable("menu_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	categoryId: uuid("category_id").notNull(),
	name: text().notNull(),
	shortCode: text("short_code"),
	kotPrintName: text("kot_print_name"),
	barcode: text(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	mrpMinor: bigint("mrp_minor", { mode: "number" }),
	description: text().default('').notNull(),
	imageUrl: text("image_url"),
	dietaryType: text("dietary_type").default('VEG').notNull(),
	tags: text().array().default([]).notNull(),
	prepTimeMinutes: smallint("prep_time_minutes"),
	allowDecimals: boolean("allow_decimals").default(false).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	basePriceMinor: bigint("base_price_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	packingChargeMinor: bigint("packing_charge_minor", { mode: "number" }).default(0).notNull(),
	packingChargeMode: text("packing_charge_mode").default('PER_ITEM').notNull(),
	gstRateBps: integer("gst_rate_bps").default(500).notNull(),
	taxRegime: text("tax_regime").default('GST').notNull(),
	vatRateBps: integer("vat_rate_bps").default(0).notNull(),
	liquorPegMl: smallint("liquor_peg_ml"),
	isTaxInclusive: boolean("is_tax_inclusive"),
	hsnSacCode: text("hsn_sac_code"),
	kitchenStation: text("kitchen_station").default('KITCHEN').notNull(),
	scheduleId: uuid("schedule_id"),
	hasVariations: boolean("has_variations").default(false).notNull(),
	isDiscountable: boolean("is_discountable").default(true).notNull(),
	isOpenPrice: boolean("is_open_price").default(false).notNull(),
	isAvailable: boolean("is_available").default(true).notNull(),
	autoTurnOnAt: timestamp("auto_turn_on_at", { withTimezone: true }),
	directInventoryItemId: uuid("direct_inventory_item_id"),
	displayOrder: smallint("display_order").default(1).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_menu_items_outlet_active_avail").using("btree", table.outletId.asc().nullsLast(), table.isActive.asc().nullsLast(), table.isAvailable.asc().nullsLast()),
	uniqueIndex("idx_menu_items_outlet_barcode").using("btree", sql`outlet_id`, sql`lower(barcode)`).where(sql`((barcode IS NOT NULL) AND (is_active = true))`),
	index("idx_menu_items_outlet_cat").using("btree", table.outletId.asc().nullsLast(), table.categoryId.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	uniqueIndex("idx_menu_items_outlet_short_code").using("btree", sql`outlet_id`, sql`lower(short_code)`).where(sql`((short_code IS NOT NULL) AND (is_active = true))`),
	index("idx_menu_items_schedule").using("btree", table.scheduleId.asc().nullsLast()).where(sql`(schedule_id IS NOT NULL)`),
	index("idx_menu_items_tags_gin").using("gin", table.tags.asc().nullsLast()),
	index("idx_menu_items_unavailable_expiry").using("btree", table.autoTurnOnAt.asc().nullsLast()).where(sql`((is_available = false) AND (auto_turn_on_at IS NOT NULL))`),
	foreignKey({
			columns: [table.categoryId, table.tenantId, table.outletId],
			foreignColumns: [menuCategories.id, menuCategories.tenantId, menuCategories.outletId],
			name: "menu_items_category_id_tenant_id_outlet_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "menu_items_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.scheduleId, table.tenantId, table.outletId],
			foreignColumns: [menuSchedules.id, menuSchedules.tenantId, menuSchedules.outletId],
			name: "menu_items_schedule_id_fkey"
		}),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "menu_items_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("menu_items_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("menu_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("menu_items_base_price_minor_check", sql`base_price_minor >= 0`),
	check("menu_items_dietary_type_check", sql`dietary_type = ANY (ARRAY['VEG'::text, 'NON_VEG'::text, 'EGG'::text])`),
	check("menu_items_gst_rate_bps_check", sql`(gst_rate_bps >= 0) AND (gst_rate_bps <= 10000)`),
	check("menu_items_mrp_minor_check", sql`(mrp_minor IS NULL) OR (mrp_minor >= 0)`),
	check("menu_items_name_check", sql`char_length(btrim(name)) >= 1`),
	check("menu_items_packing_charge_minor_check", sql`packing_charge_minor >= 0`),
	check("menu_items_packing_charge_mode_check", sql`packing_charge_mode = ANY (ARRAY['PER_ITEM'::text, 'FLAT'::text])`),
	check("menu_items_prep_time_minutes_check", sql`(prep_time_minutes IS NULL) OR ((prep_time_minutes >= 0) AND (prep_time_minutes <= 240))`),
	check("menu_items_version_check", sql`version >= 1`),
]);

export const menuItemVariations = pgTable("menu_item_variations", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	menuItemId: uuid("menu_item_id").notNull(),
	templateId: uuid("template_id"),
	department: text(),
	name: text().notNull(),
	shortCode: text("short_code"),
	barcode: text(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	mrpMinor: bigint("mrp_minor", { mode: "number" }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	priceMinor: bigint("price_minor", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	packingChargeMinor: bigint("packing_charge_minor", { mode: "number" }),
	gstRateBps: integer("gst_rate_bps"),
	kitchenStation: text("kitchen_station"),
	scheduleId: uuid("schedule_id"),
	isDefault: boolean("is_default").default(false).notNull(),
	isAvailable: boolean("is_available").default(true).notNull(),
	autoTurnOnAt: timestamp("auto_turn_on_at", { withTimezone: true }),
	isActive: boolean("is_active").default(true).notNull(),
	displayOrder: smallint("display_order").default(1).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_menu_item_variations_item").using("btree", table.menuItemId.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	uniqueIndex("idx_menu_item_variations_one_default").using("btree", table.menuItemId.asc().nullsLast()).where(sql`((is_default = true) AND (is_active = true))`),
	index("idx_menu_item_variations_outlet").using("btree", table.outletId.asc().nullsLast()),
	uniqueIndex("idx_menu_item_variations_outlet_barcode").using("btree", sql`outlet_id`, sql`lower(barcode)`).where(sql`((barcode IS NOT NULL) AND (is_active = true))`),
	uniqueIndex("idx_menu_item_variations_outlet_short_code").using("btree", sql`outlet_id`, sql`lower(short_code)`).where(sql`((short_code IS NOT NULL) AND (is_active = true))`),
	index("idx_menu_item_variations_schedule").using("btree", table.scheduleId.asc().nullsLast()).where(sql`(schedule_id IS NOT NULL)`),
	index("idx_menu_item_variations_unavailable_expiry").using("btree", table.autoTurnOnAt.asc().nullsLast()).where(sql`((is_available = false) AND (auto_turn_on_at IS NOT NULL))`),
	foreignKey({
			columns: [table.menuItemId, table.tenantId, table.outletId],
			foreignColumns: [menuItems.id, menuItems.tenantId, menuItems.outletId],
			name: "menu_item_variations_menu_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.scheduleId, table.tenantId, table.outletId],
			foreignColumns: [menuSchedules.id, menuSchedules.tenantId, menuSchedules.outletId],
			name: "menu_item_variations_schedule_id_fkey"
		}),
	foreignKey({
			columns: [table.templateId, table.tenantId, table.outletId],
			foreignColumns: [variationTemplates.id, variationTemplates.tenantId, variationTemplates.outletId],
			name: "menu_item_variations_template_id_fkey"
		}),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "menu_item_variations_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("menu_item_variations_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("menu_item_variations_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("menu_item_variations_gst_rate_bps_check", sql`(gst_rate_bps IS NULL) OR ((gst_rate_bps >= 0) AND (gst_rate_bps <= 10000))`),
	check("menu_item_variations_mrp_minor_check", sql`(mrp_minor IS NULL) OR (mrp_minor >= 0)`),
	check("menu_item_variations_name_check", sql`char_length(btrim(name)) >= 1`),
	check("menu_item_variations_packing_charge_minor_check", sql`(packing_charge_minor IS NULL) OR (packing_charge_minor >= 0)`),
	check("menu_item_variations_price_minor_check", sql`price_minor >= 0`),
	check("menu_item_variations_version_check", sql`version >= 1`),
]);

export const addonGroups = pgTable("addon_groups", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	name: text().notNull(),
	description: text().default('').notNull(),
	isRequired: boolean("is_required").default(false).notNull(),
	minChoices: smallint("min_choices").default(0).notNull(),
	maxChoices: smallint("max_choices"),
	allowRepeat: boolean("allow_repeat").default(false).notNull(),
	maxQtyPerOption: smallint("max_qty_per_option"),
	displayOrder: smallint("display_order").default(1).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_addon_groups_outlet").using("btree", table.outletId.asc().nullsLast(), table.name.asc().nullsLast()),
	uniqueIndex("idx_addon_groups_outlet_lower_name").using("btree", sql`outlet_id`, sql`lower(btrim(name))`).where(sql`(is_active = true)`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "addon_groups_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "addon_groups_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("addon_groups_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("addon_groups_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("addon_groups_max_choices_check", sql`(max_choices IS NULL) OR (max_choices >= 1)`),
	check("addon_groups_max_qty_per_option_check", sql`(max_qty_per_option IS NULL) OR ((max_qty_per_option >= 1) AND (max_qty_per_option <= 50))`),
	check("addon_groups_min_choices_check", sql`min_choices >= 0`),
	check("addon_groups_min_max_choices_check", sql`(max_choices IS NULL) OR (min_choices <= max_choices)`),
	check("addon_groups_name_check", sql`char_length(btrim(name)) >= 1`),
	check("addon_groups_version_check", sql`version >= 1`),
]);

export const addonOptions = pgTable("addon_options", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	addonGroupId: uuid("addon_group_id").notNull(),
	name: text().notNull(),
	shortCode: text("short_code"),
	dietaryType: text("dietary_type").default('VEG').notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	priceMinor: bigint("price_minor", { mode: "number" }).default(0).notNull(),
	isDefault: boolean("is_default").default(false).notNull(),
	isAvailable: boolean("is_available").default(true).notNull(),
	autoTurnOnAt: timestamp("auto_turn_on_at", { withTimezone: true }),
	isActive: boolean("is_active").default(true).notNull(),
	displayOrder: smallint("display_order").default(1).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_addon_options_group").using("btree", table.addonGroupId.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	uniqueIndex("idx_addon_options_group_lower_name").using("btree", sql`addon_group_id`, sql`lower(btrim(name))`).where(sql`(is_active = true)`),
	index("idx_addon_options_outlet").using("btree", table.outletId.asc().nullsLast()),
	index("idx_addon_options_unavailable_expiry").using("btree", table.autoTurnOnAt.asc().nullsLast()).where(sql`((is_available = false) AND (auto_turn_on_at IS NOT NULL))`),
	foreignKey({
			columns: [table.addonGroupId, table.tenantId, table.outletId],
			foreignColumns: [addonGroups.id, addonGroups.tenantId, addonGroups.outletId],
			name: "addon_options_addon_group_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "addon_options_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("addon_options_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("addon_options_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("addon_options_dietary_type_check", sql`dietary_type = ANY (ARRAY['VEG'::text, 'NON_VEG'::text, 'EGG'::text])`),
	check("addon_options_name_check", sql`char_length(btrim(name)) >= 1`),
	check("addon_options_price_minor_check", sql`price_minor >= 0`),
	check("addon_options_version_check", sql`version >= 1`),
]);

export const menuItemAddonGroups = pgTable("menu_item_addon_groups", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	menuItemId: uuid("menu_item_id").notNull(),
	menuItemVariationId: uuid("menu_item_variation_id"),
	addonGroupId: uuid("addon_group_id").notNull(),
	minChoicesOverride: smallint("min_choices_override"),
	maxChoicesOverride: smallint("max_choices_override"),
	allowRepeatOverride: boolean("allow_repeat_override"),
	displayOrder: smallint("display_order").default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_menu_item_addon_groups_group").using("btree", table.addonGroupId.asc().nullsLast()),
	index("idx_menu_item_addon_groups_item").using("btree", table.menuItemId.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	uniqueIndex("idx_menu_item_addon_groups_unique").using("btree", sql`menu_item_id`, sql`COALESCE(menu_item_variation_id, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`addon_group_id`),
	foreignKey({
			columns: [table.addonGroupId, table.tenantId, table.outletId],
			foreignColumns: [addonGroups.id, addonGroups.tenantId, addonGroups.outletId],
			name: "menu_item_addon_groups_addon_group_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.menuItemId, table.tenantId, table.outletId],
			foreignColumns: [menuItems.id, menuItems.tenantId, menuItems.outletId],
			name: "menu_item_addon_groups_menu_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.menuItemVariationId, table.tenantId, table.outletId],
			foreignColumns: [menuItemVariations.id, menuItemVariations.tenantId, menuItemVariations.outletId],
			name: "menu_item_addon_groups_menu_item_variation_id_tenant_id_ou_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "menu_item_addon_groups_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("menu_item_addon_groups_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("menu_item_addon_groups_max_override_check", sql`(max_choices_override IS NULL) OR (max_choices_override >= 1)`),
	check("menu_item_addon_groups_min_max_override_check", sql`(min_choices_override IS NULL) OR (max_choices_override IS NULL) OR (min_choices_override <= max_choices_override)`),
	check("menu_item_addon_groups_min_override_check", sql`(min_choices_override IS NULL) OR (min_choices_override >= 0)`),
]);

export const menuItemPriceOverrides = pgTable("menu_item_price_overrides", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	menuItemId: uuid("menu_item_id").notNull(),
	menuItemVariationId: uuid("menu_item_variation_id"),
	sectionId: uuid("section_id"),
	channelCode: text("channel_code"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	priceMinor: bigint("price_minor", { mode: "number" }),
	isVisible: boolean("is_visible").default(true).notNull(),
	version: bigint({ mode: "number" }).default(1).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_menu_item_price_overrides_outlet").using("btree", table.outletId.asc().nullsLast(), table.menuItemId.asc().nullsLast()),
	index("idx_menu_item_price_overrides_section").using("btree", table.sectionId.asc().nullsLast()).where(sql`(section_id IS NOT NULL)`),
	uniqueIndex("idx_menu_item_price_overrides_unique").using("btree", sql`outlet_id`, sql`menu_item_id`, sql`COALESCE(menu_item_variation_id, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`COALESCE(section_id, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`COALESCE(channel_code, ''::text)`),
	index("idx_menu_item_price_overrides_var").using("btree", table.menuItemVariationId.asc().nullsLast()).where(sql`(menu_item_variation_id IS NOT NULL)`),
	foreignKey({
			columns: [table.menuItemId, table.tenantId, table.outletId],
			foreignColumns: [menuItems.id, menuItems.tenantId, menuItems.outletId],
			name: "menu_item_price_overrides_menu_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.menuItemVariationId, table.tenantId, table.outletId],
			foreignColumns: [menuItemVariations.id, menuItemVariations.tenantId, menuItemVariations.outletId],
			name: "menu_item_price_overrides_menu_item_variation_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.sectionId, table.tenantId, table.outletId],
			foreignColumns: [floorSections.id, floorSections.tenantId, floorSections.outletId],
			name: "menu_item_price_overrides_section_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "menu_item_price_overrides_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("menu_item_price_overrides_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("menu_item_price_overrides_channel_code_check", sql`(channel_code IS NULL) OR (channel_code = upper(channel_code))`),
	check("menu_item_price_overrides_check", sql`(section_id IS NOT NULL) OR (channel_code IS NOT NULL)`),
	check("menu_item_price_overrides_price_minor_check", sql`(price_minor IS NULL) OR (price_minor >= 0)`),
	check("menu_item_price_overrides_non_noop_check", sql`(price_minor IS NOT NULL) OR (is_visible = false)`),
	check("menu_item_price_overrides_version_check", sql`version >= 1`),
]);

export const discounts = pgTable("discounts", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	name: text().notNull(),
	discountType: text("discount_type").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	value: bigint({ mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	maxDiscountMinor: bigint("max_discount_minor", { mode: "number" }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	minOrderMinor: bigint("min_order_minor", { mode: "number" }).default(0).notNull(),
	orderTypes: text("order_types").array().default(sql`ARRAY['DINE_IN'::text, 'TAKEAWAY'::text, 'DELIVERY'::text]`).notNull(),
	schedule: jsonb(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_discounts_outlet").using("btree", table.outletId.asc().nullsLast(), table.isActive.asc().nullsLast(), table.name.asc().nullsLast()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "discounts_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "discounts_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("discounts_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("discounts_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("discounts_discount_type_check", sql`discount_type = ANY (ARRAY['PERCENT_BPS'::text, 'FLAT_MINOR'::text])`),
	check("discounts_max_discount_minor_check", sql`(max_discount_minor IS NULL) OR (max_discount_minor >= 0)`),
	check("discounts_min_order_minor_check", sql`min_order_minor >= 0`),
	check("discounts_name_check", sql`char_length(btrim(name)) >= 1`),
	check("discounts_order_types_check", sql`cardinality(order_types) >= 1`),
	check("discounts_value_check", sql`value > 0`),
	check("discounts_version_check", sql`version >= 1`),
]);

export const customers = pgTable("customers", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	displayName: text("display_name").notNull(),
	phone: text().notNull(),
	email: text("email"),
	gstin: text(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	creditLimitMinor: bigint("credit_limit_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	creditBalanceMinor: bigint("credit_balance_minor", { mode: "number" }).default(0).notNull(),
	isCreditAllowed: boolean("is_credit_allowed").default(false).notNull(),
	isBlocked: boolean("is_blocked").default(false).notNull(),
	notes: text().default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_customers_outlet_phone").using("btree", table.outletId.asc().nullsLast(), table.phone.asc().nullsLast()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "customers_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "customers_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("customers_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("customers_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("customers_credit_limit_minor_check", sql`credit_limit_minor >= 0`),
	check("customers_display_name_check", sql`char_length(btrim(display_name)) >= 1`),
	check("customers_gstin_check", sql`(gstin IS NULL) OR (gstin ~ '^[0-9A-Z]{15}$'::text)`),
]);

export const customerLedgerEntries = pgTable("customer_ledger_entries", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	customerId: uuid("customer_id").notNull(),
	entryType: text("entry_type").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
	referenceId: uuid("reference_id"),
	notes: text().default('').notNull(),
	createdByName: text("created_by_name").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_customer_ledger_entries_customer").using("btree", table.customerId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.customerId, table.tenantId, table.outletId],
			foreignColumns: [customers.id, customers.tenantId, customers.outletId],
			name: "customer_ledger_entries_customer_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "customer_ledger_entries_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("customer_ledger_entries_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("customer_ledger_entries_check", sql`(entry_type = 'ADJUSTMENT'::text) OR (amount_minor > 0)`),
	check("customer_ledger_entries_entry_type_check", sql`entry_type = ANY (ARRAY['DEBIT_SALE'::text, 'CREDIT_PAYMENT'::text, 'ADJUSTMENT'::text])`),
]);

export const reservations = pgTable("reservations", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	guestName: text("guest_name").notNull(),
	guestPhone: text("guest_phone").default('').notNull(),
	partySize: smallint("party_size").default(2).notNull(),
	reservedFor: timestamp("reserved_for", { withTimezone: true }).notNull(),
	tableId: uuid("table_id"),
	status: text().default('BOOKED').notNull(),
	notes: text().default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_reservations_outlet_time").using("btree", table.outletId.asc().nullsLast(), table.reservedFor.desc().nullsFirst()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "reservations_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "reservations_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("reservations_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("reservations_party_size_check", sql`party_size > 0`),
	check("reservations_status_check", sql`status = ANY (ARRAY['BOOKED'::text, 'SEATED'::text, 'COMPLETED'::text, 'CANCELLED'::text, 'NO_SHOW'::text])`),
]);

export const waitlistEntries = pgTable("waitlist_entries", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	guestName: text("guest_name").notNull(),
	guestPhone: text("guest_phone").default('').notNull(),
	partySize: smallint("party_size").default(2).notNull(),
	quotedWaitMinutes: smallint("quoted_wait_minutes").default(15).notNull(),
	tableId: uuid("table_id"),
	status: text().default('WAITING').notNull(),
	notes: text().default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_waitlist_outlet_status").using("btree", table.outletId.asc().nullsLast(), table.status.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "waitlist_entries_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "waitlist_entries_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("waitlist_entries_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("waitlist_entries_party_size_check", sql`party_size > 0`),
	check("waitlist_entries_quoted_wait_minutes_check", sql`quoted_wait_minutes >= 0`),
	check("waitlist_entries_status_check", sql`status = ANY (ARRAY['WAITING'::text, 'SEATED'::text, 'LEFT'::text, 'CANCELLED'::text])`),
]);

export const orders = pgTable("orders", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	stationId: uuid("station_id"),
	orderNumber: text("order_number").notNull(),
	tokenNumber: text("token_number"),
	tokenDate: date("token_date"),
	tabLabel: text("tab_label"),
	guestCount: smallint("guest_count"),
	scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
	depositMinor: bigint("deposit_minor", { mode: "number" }).default(0).notNull(),
	virtualBrandId: uuid("virtual_brand_id"),
	advanceNotes: text("advance_notes").default('').notNull(),
	advanceStatus: text("advance_status").default('NONE').notNull(),
	orderChannelCode: text("order_channel_code").default('DINE_IN').notNull(),
	tableId: uuid("table_id"),
	tableCode: text("table_code"),
	customerId: uuid("customer_id"),
	guestName: text("guest_name").default('').notNull(),
	guestPhone: text("guest_phone").default('').notNull(),
	deliveryAddress: text("delivery_address").default('').notNull(),
	status: text().default('OPEN').notNull(),
	parentOrderId: uuid("parent_order_id"),
	mergedIntoOrderId: uuid("merged_into_order_id"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	discountMinor: bigint("discount_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	chargesMinor: bigint("charges_minor", { mode: "number" }).default(0).notNull(),
	appliedCharges: jsonb("applied_charges").default([]).notNull(),
	packingWaived: boolean("packing_waived").default(false).notNull(),
	estimatePrintCount: integer("estimate_print_count").default(0).notNull(),
	notes: text().default('').notNull(),
	createdByName: text("created_by_name").default('').notNull(),
	sourceAppVersion: text("source_app_version"),
	sourceProtocolVersion: integer("source_protocol_version"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_orders_customer").using("btree", table.customerId.asc().nullsLast()).where(sql`(customer_id IS NOT NULL)`),
	index("idx_orders_outlet_status").using("btree", table.outletId.asc().nullsLast(), table.status.asc().nullsLast(), table.updatedAt.desc().nullsFirst()),
	index("idx_orders_table_active").using("btree", table.tableId.asc().nullsLast()).where(sql`((table_id IS NOT NULL) AND (status = ANY (ARRAY['HOLD'::text, 'OPEN'::text, 'BILLED'::text])))`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "orders_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.stationId],
			foreignColumns: [outletMasterStations.id],
			name: "orders_station_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "orders_tenant_id_fkey"
		}).onDelete("cascade"),
	index("idx_orders_outlet_token_date").using("btree", table.outletId.asc().nullsLast().op("uuid_ops"), table.tokenDate.asc().nullsLast().op("date_ops"), table.tokenNumber.asc().nullsLast().op("text_ops")).where(sql`(token_number IS NOT NULL)`),
	unique("orders_outlet_id_order_number_key").on(table.orderNumber, table.outletId),
	unique("orders_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("orders_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("orders_charges_minor_check", sql`charges_minor >= 0`),
	check("orders_discount_minor_check", sql`discount_minor >= 0`),
	check("orders_estimate_print_count_check", sql`estimate_print_count >= 0`),
	check("orders_order_channel_code_check", sql`order_channel_code = upper(order_channel_code)`),
	check("orders_status_check", sql`status = ANY (ARRAY['HOLD'::text, 'OPEN'::text, 'BILLED'::text, 'CLOSED'::text, 'CANCELLED'::text])`),
]);

export const orderItems = pgTable("order_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	orderId: uuid("order_id").notNull(),
	menuItemId: uuid("menu_item_id"),
	menuItemVariationId: uuid("menu_item_variation_id"),
	variationName: text("variation_name"),
	itemName: text("item_name").notNull(),
	categoryName: text("category_name").default('').notNull(),
	dietaryType: text("dietary_type").default('VEG').notNull(),
	kitchenStation: text("kitchen_station").default('KITCHEN').notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unitPriceMinor: bigint("unit_price_minor", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	packingChargeMinor: bigint("packing_charge_minor", { mode: "number" }).default(0).notNull(),
	packingChargeMode: text("packing_charge_mode").default('PER_ITEM').notNull(),
	quantityThousandths: integer("quantity_thousandths").notNull(),
	taxRateBps: integer("tax_rate_bps").default(0).notNull(),
	isTaxInclusive: boolean("is_tax_inclusive"),
	isDiscountable: boolean("is_discountable").default(true).notNull(),
	selectedModifiers: jsonb("selected_modifiers").default([]).notNull(),
	note: text().default('').notNull(),
	isComplimentary: boolean("is_complimentary").default(false).notNull(),
	kitchenStatus: text("kitchen_status").default('STAGED').notNull(),
	courseCode: text("course_code"),
	fireStatus: text("fire_status").default('IMMEDIATE').notNull(),
	seatNumber: smallint("seat_number"),
	voidReason: text("void_reason"),
	approvedByName: text("approved_by_name"),
	kotId: uuid("kot_id"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_order_items_kot").using("btree", table.kotId.asc().nullsLast()).where(sql`(kot_id IS NOT NULL)`),
	index("idx_order_items_menu_item").using("btree", table.menuItemId.asc().nullsLast()).where(sql`(menu_item_id IS NOT NULL)`),
	index("idx_order_items_order").using("btree", table.orderId.asc().nullsLast()),
	index("idx_order_items_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	index("idx_order_items_outlet_leakage").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()).where(sql`((kitchen_status = 'VOID'::text) OR (is_complimentary = true))`),
	foreignKey({
			columns: [table.orderId, table.tenantId, table.outletId],
			foreignColumns: [orders.id, orders.tenantId, orders.outletId],
			name: "order_items_order_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "order_items_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("order_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("order_items_dietary_type_check", sql`dietary_type = ANY (ARRAY['VEG'::text, 'NON_VEG'::text, 'EGG'::text])`),
	check("order_items_kitchen_status_check", sql`kitchen_status = ANY (ARRAY['STAGED'::text, 'PENDING'::text, 'PREPARING'::text, 'READY'::text, 'SERVED'::text, 'VOID'::text])`),
	check("order_items_packing_charge_minor_check", sql`packing_charge_minor >= 0`),
	check("order_items_packing_charge_mode_check", sql`packing_charge_mode = ANY (ARRAY['PER_ITEM'::text, 'FLAT'::text])`),
	check("order_items_quantity_thousandths_check", sql`quantity_thousandths >= 0`),
	check("order_items_tax_rate_bps_check", sql`(tax_rate_bps >= 0) AND (tax_rate_bps <= 10000)`),
	check("order_items_unit_price_minor_check", sql`unit_price_minor >= 0`),
]);

export const kitchenOrderTickets = pgTable("kitchen_order_tickets", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	orderId: uuid("order_id").notNull(),
	kotNumber: text("kot_number").notNull(),
	stationCode: text("station_code").default('KITCHEN').notNull(),
	kotType: text("kot_type").notNull(),
	kitchenStatus: text("kitchen_status").default('PENDING').notNull(),
	reprintCount: integer("reprint_count").default(0).notNull(),
	items: jsonb().default([]).notNull(),
	createdByName: text("created_by_name").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_kot_active_status").using("btree", table.outletId.asc().nullsLast(), table.kitchenStatus.asc().nullsLast(), table.createdAt.desc().nullsFirst()).where(sql`(kitchen_status = ANY (ARRAY['PENDING'::text, 'PREPARING'::text, 'READY'::text]))`),
	index("idx_kot_order").using("btree", table.orderId.asc().nullsLast()),
	index("idx_kot_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	index("idx_kot_station_status").using("btree", table.outletId.asc().nullsLast(), table.stationCode.asc().nullsLast(), table.kitchenStatus.asc().nullsLast(), table.createdAt.desc().nullsFirst()).where(sql`(kitchen_status = ANY (ARRAY['PENDING'::text, 'PREPARING'::text, 'READY'::text]))`),
	foreignKey({
			columns: [table.orderId, table.tenantId, table.outletId],
			foreignColumns: [orders.id, orders.tenantId, orders.outletId],
			name: "kitchen_order_tickets_order_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "kitchen_order_tickets_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("kitchen_order_tickets_outlet_id_kot_number_key").on(table.kotNumber, table.outletId),
	pgPolicy("kitchen_order_tickets_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("kitchen_order_tickets_kitchen_status_check", sql`kitchen_status = ANY (ARRAY['PENDING'::text, 'PREPARING'::text, 'READY'::text, 'SERVED'::text, 'VOID'::text])`),
	check("kitchen_order_tickets_kot_type_check", sql`kot_type = ANY (ARRAY['NEW'::text, 'ADDON'::text, 'VOID'::text])`),
	check("kitchen_order_tickets_reprint_count_check", sql`reprint_count >= 0`),
	check("kitchen_order_tickets_station_code_check", sql`station_code = upper(station_code)`),
]);

export const invoices = pgTable("invoices", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	orderId: uuid("order_id").notNull(),
	invoiceNumber: text("invoice_number").notNull(),
	invoiceType: text("invoice_type").default('BILL_OF_SUPPLY').notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	subtotalMinor: bigint("subtotal_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	discountMinor: bigint("discount_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	chargesMinor: bigint("charges_minor", { mode: "number" }).default(0).notNull(),
	chargesBreakdown: jsonb("charges_breakdown").default([]).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	taxMinor: bigint("tax_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	roundOffMinor: bigint("round_off_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	grandTotalMinor: bigint("grand_total_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	paidMinor: bigint("paid_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	refundedMinor: bigint("refunded_minor", { mode: "number" }).default(0).notNull(),
	taxBreakdown: jsonb("tax_breakdown").default([]).notNull(),
	lineItems: jsonb("line_items").default([]).notNull(),
	status: text().default('UNPAID').notNull(),
	taxRegime: text("tax_regime").default('GST').notNull(),
	sellerTaxSnapshot: jsonb("seller_tax_snapshot").default({}).notNull(),
	supplyType: text("supply_type").default('B2C').notNull(),
	buyerGstin: text("buyer_gstin"),
	customerId: uuid("customer_id"),
	originalInvoiceId: uuid("original_invoice_id"),
	refundReason: text("refund_reason"),
	reprintCount: integer("reprint_count").default(0).notNull(),
	originalPrintedAt: timestamp("original_printed_at", { withTimezone: true }),
	zReportId: uuid("z_report_id"),
	createdByName: text("created_by_name").default('').notNull(),
	sourceAppVersion: text("source_app_version"),
	sourceProtocolVersion: integer("source_protocol_version"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_invoices_customer").using("btree", table.customerId.asc().nullsLast()).where(sql`(customer_id IS NOT NULL)`),
	uniqueIndex("idx_invoices_one_active_per_order").using("btree", table.orderId.asc().nullsLast()).where(sql`((status <> 'CANCELLED'::text) AND (invoice_type <> 'CREDIT_NOTE'::text))`),
	index("idx_invoices_order").using("btree", table.orderId.asc().nullsLast()),
	index("idx_invoices_original_invoice").using("btree", table.originalInvoiceId.asc().nullsLast()).where(sql`(original_invoice_id IS NOT NULL)`),
	index("idx_invoices_outlet_active_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst(), table.grandTotalMinor.asc().nullsLast(), table.taxMinor.asc().nullsLast(), table.discountMinor.asc().nullsLast(), table.chargesMinor.asc().nullsLast(), table.supplyType.asc().nullsLast()).where(sql`(status <> 'CANCELLED'::text)`),
	index("idx_invoices_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	index("idx_invoices_z_report").using("btree", table.zReportId.asc().nullsLast()).where(sql`(z_report_id IS NOT NULL)`),
	foreignKey({
			columns: [table.zReportId],
			foreignColumns: [dayEndReports.id],
			name: "invoices_z_report_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.orderId, table.tenantId, table.outletId],
			foreignColumns: [orders.id, orders.tenantId, orders.outletId],
			name: "invoices_order_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.originalInvoiceId, table.tenantId, table.outletId],
			foreignColumns: [table.id, table.tenantId, table.outletId],
			name: "invoices_original_invoice_id_tenant_id_outlet_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "invoices_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("invoices_outlet_id_invoice_number_key").on(table.invoiceNumber, table.outletId),
	unique("invoices_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("invoices_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("invoices_buyer_gstin_check", sql`(buyer_gstin IS NULL) OR ((char_length(btrim(buyer_gstin)) >= 1) AND (char_length(btrim(buyer_gstin)) <= 32))`),
	check("invoices_charges_minor_check", sql`charges_minor >= 0`),
	check("invoices_discount_minor_check", sql`discount_minor >= 0`),
	check("invoices_grand_total_minor_check", sql`grand_total_minor >= 0`),
	check("invoices_invoice_type_check", sql`invoice_type = ANY (ARRAY['TAX_INVOICE'::text, 'BILL_OF_SUPPLY'::text, 'CREDIT_NOTE'::text])`),
	check("invoices_paid_minor_check", sql`paid_minor >= 0`),
	check("invoices_refunded_minor_check", sql`refunded_minor >= 0`),
	check("invoices_reprint_count_check", sql`reprint_count >= 0`),
	check("invoices_status_check", sql`status = ANY (ARRAY['UNPAID'::text, 'PARTIAL'::text, 'PAID'::text, 'REFUNDED'::text, 'CANCELLED'::text])`),
	check("invoices_subtotal_minor_check", sql`subtotal_minor >= 0`),
	check("invoices_supply_type_check", sql`supply_type = ANY (ARRAY['B2C'::text, 'B2B'::text])`),
	check("invoices_tax_minor_check", sql`tax_minor >= 0`),
	check("invoices_tax_regime_check", sql`char_length(btrim(tax_regime)) >= 2`),
]);

export const payments = pgTable("payments", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	invoiceId: uuid("invoice_id").notNull(),
	orderId: uuid("order_id").notNull(),
	paymentType: text("payment_type").default('PAYMENT').notNull(),
	tenderType: text("tender_type").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	tenderedMinor: bigint("tendered_minor", { mode: "number" }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	tipMinor: bigint("tip_minor", { mode: "number" }).default(0).notNull(),
	pspRef: text("psp_ref"),
	customerId: uuid("customer_id"),
	createdByName: text("created_by_name").default('').notNull(),
	sourceAppVersion: text("source_app_version"),
	sourceProtocolVersion: integer("source_protocol_version"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_payments_invoice").using("btree", table.invoiceId.asc().nullsLast()),
	index("idx_payments_order").using("btree", table.orderId.asc().nullsLast()),
	index("idx_payments_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.invoiceId, table.tenantId, table.outletId],
			foreignColumns: [invoices.id, invoices.tenantId, invoices.outletId],
			name: "payments_invoice_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.orderId, table.tenantId, table.outletId],
			foreignColumns: [orders.id, orders.tenantId, orders.outletId],
			name: "payments_order_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "payments_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("payments_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("payments_amount_minor_check", sql`amount_minor >= 0`),
	check("payments_payment_type_check", sql`payment_type = ANY (ARRAY['PAYMENT'::text, 'REFUND'::text])`),
	check("payments_tender_type_check", sql`tender_type = upper(tender_type)`),
	check("payments_tendered_minor_check", sql`(tendered_minor IS NULL) OR (tendered_minor >= 0)`),
	check("payments_tip_minor_check", sql`tip_minor >= 0`),
]);

export const syncEventReceipts = pgTable("sync_event_receipts", {
	clientEventId: uuid("client_event_id").primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	stationId: uuid("station_id").notNull(),
	eventType: text("event_type").notNull(),
	eventVersion: smallint("event_version"),
	appVersion: text("app_version"),
	protocolVersion: integer("protocol_version"),
	attemptCount: integer("attempt_count").default(1).notNull(),
	status: text().notNull(),
	errorMessage: text("error_message"),
	payload: jsonb(),
	resolvedAt: timestamp("resolved_at", { withTimezone: true }),
	resolvedByUserId: uuid("resolved_by_user_id"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_sync_event_receipts_dead_letter").using("btree", table.tenantId.asc().nullsLast(), table.outletId.asc().nullsLast(), table.updatedAt.desc().nullsFirst()).where(sql`(status = 'DEAD_LETTER'::text)`),
	index("idx_sync_event_receipts_outlet").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "sync_event_receipts_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.resolvedByUserId],
			foreignColumns: [users.id],
			name: "sync_event_receipts_resolved_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "sync_event_receipts_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("sync_event_receipts_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("sync_event_receipts_status_check", sql`status = ANY (ARRAY['ACK'::text, 'DEAD_LETTER'::text])`),
]);

export const posAuditLogs = pgTable("pos_audit_logs", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	stationId: uuid("station_id"),
	action: text().notNull(),
	entityType: text("entity_type").notNull(),
	entityId: uuid("entity_id"),
	actorName: text("actor_name").default('').notNull(),
	approvedByName: text("approved_by_name"),
	reason: text().default('').notNull(),
	metadata: jsonb().default({}).notNull(),
	sourceAppVersion: text("source_app_version"),
	sourceProtocolVersion: integer("source_protocol_version"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_pos_audit_logs_outlet").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	index("idx_pos_audit_logs_tenant_action_time").using("btree", table.tenantId.asc().nullsLast(), table.action.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "pos_audit_logs_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "pos_audit_logs_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("pos_audit_logs_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
]);

export const cashShifts = pgTable("cash_shifts", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	stationId: uuid("station_id"),
	openedByName: text("opened_by_name").default('').notNull(),
	closedByName: text("closed_by_name"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	openingCashMinor: bigint("opening_cash_minor", { mode: "number" }).default(0).notNull(),
	cashEvents: jsonb("cash_events").default([]).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	expectedCashMinor: bigint("expected_cash_minor", { mode: "number" }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	countedCashMinor: bigint("counted_cash_minor", { mode: "number" }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	varianceMinor: bigint("variance_minor", { mode: "number" }),
	status: text().default('OPEN').notNull(),
	openedAt: timestamp("opened_at", { withTimezone: true }).defaultNow().notNull(),
	closedAt: timestamp("closed_at", { withTimezone: true }),
}, (table) => [
	uniqueIndex("idx_cash_shifts_one_open_per_outlet").using("btree", table.outletId.asc().nullsLast()).where(sql`(status = 'OPEN'::text)`),
	index("idx_cash_shifts_outlet").using("btree", table.outletId.asc().nullsLast(), table.openedAt.desc().nullsFirst()),
	index("idx_cash_shifts_outlet_closed").using("btree", table.outletId.asc().nullsLast(), table.closedAt.desc().nullsFirst()).where(sql`(status = 'CLOSED'::text)`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "cash_shifts_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "cash_shifts_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("cash_shifts_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("cash_shifts_counted_cash_minor_check", sql`(counted_cash_minor IS NULL) OR (counted_cash_minor >= 0)`),
	check("cash_shifts_opening_cash_minor_check", sql`opening_cash_minor >= 0`),
	check("cash_shifts_status_check", sql`status = ANY (ARRAY['OPEN'::text, 'CLOSED'::text])`),
]);

export const dayEndReports = pgTable("day_end_reports", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	stationId: uuid("station_id"),
	businessDate: date("business_date").notNull(),
	billCount: integer("bill_count").default(0).notNull(),
	billSeqMin: text("bill_seq_min"),
	billSeqMax: text("bill_seq_max"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	grandTotalSumMinor: bigint("grand_total_sum_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	taxTotalMinor: bigint("tax_total_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	discountTotalMinor: bigint("discount_total_minor", { mode: "number" }).default(0).notNull(),
	tenderBreakdown: jsonb("tender_breakdown").default({}).notNull(),
	cashDenominations: jsonb("cash_denominations").default({}).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	expectedCashMinor: bigint("expected_cash_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	countedCashMinor: bigint("counted_cash_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	varianceMinor: bigint("variance_minor", { mode: "number" }).default(0).notNull(),
	closedByName: text("closed_by_name").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_day_end_reports_outlet").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	index("idx_day_end_reports_outlet_bdate").using("btree", table.outletId.asc().nullsLast(), table.businessDate.desc().nullsFirst()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "day_end_reports_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "day_end_reports_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("day_end_reports_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("day_end_reports_bill_count_check", sql`bill_count >= 0`),
]);

export const suppliers = pgTable("suppliers", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	name: text().notNull(),
	thirdPartyType: text("third_party_type").default('SUPPLIER').notNull(),
	contactPerson: text("contact_person").default('').notNull(),
	phone: text().default('').notNull(),
	email: text("email"),
	gstin: text(),
	panNumber: text("pan_number"),
	bankDetails: jsonb("bank_details"),
	address: text().default('').notNull(),
	paymentTermsDays: integer("payment_terms_days").default(0).notNull(),
	leadTimeDays: smallint("lead_time_days").default(0).notNull(),
	creditLimitMinor: bigint("credit_limit_minor", { mode: "number" }).default(0).notNull(),
	linkedOutletId: uuid("linked_outlet_id"),
	notes: text().default('').notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_suppliers_tenant_active").using("btree", table.tenantId.asc().nullsLast(), table.isActive.asc().nullsLast(), table.name.asc().nullsLast()),
	uniqueIndex("idx_suppliers_tenant_name").using("btree", sql`tenant_id`, sql`lower(name)`).where(sql`(is_active = true)`),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "suppliers_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("suppliers_id_tenant_id_key").on(table.id, table.tenantId),
	pgPolicy("suppliers_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("suppliers_gstin_check", sql`(gstin IS NULL) OR (gstin ~ '^[0-9A-Z]{15}$'::text)`),
	check("suppliers_name_check", sql`char_length(btrim(name)) >= 1`),
	check("suppliers_payment_terms_days_check", sql`(payment_terms_days >= 0) AND (payment_terms_days <= 365)`),
	check("suppliers_third_party_type_check", sql`third_party_type = ANY (ARRAY['SUPPLIER'::text, 'BUYER'::text, 'CENTRAL_KITCHEN'::text, 'FRANCHISE'::text, 'OTHER'::text])`),
	check("suppliers_pan_number_check", sql`(pan_number IS NULL) OR (pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'::text)`),
	check("suppliers_lead_time_days_check", sql`(lead_time_days >= 0) AND (lead_time_days <= 365)`),
	check("suppliers_credit_limit_minor_check", sql`credit_limit_minor >= 0`),
]);

export const inventoryItems = pgTable("inventory_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	sku: text(),
	barcode: text(),
	name: text().notNull(),
	category: text().default('General').notNull(),
	department: text(),
	storageArea: text("storage_area").default('General').notNull(),
	sortOrder: integer("sort_order").default(0).notNull(),
	itemClass: text("item_class").default('RAW').notNull(),
	isSellableRaw: boolean("is_sellable_raw").default(false).notNull(),
	notes: text().default('').notNull(),
	baseUnitCode: text("base_unit_code").default('g').notNull(),
	hsnCode: text("hsn_code"),
	gstRateBps: integer("gst_rate_bps").default(0).notNull(),
	prepYieldBps: integer("prep_yield_bps").default(10000).notNull(),
	shelfLifeDays: integer("shelf_life_days"),
	trackExpiry: boolean("track_expiry").default(false).notNull(),
	minShelfLifeDays: integer("min_shelf_life_days").default(0).notNull(),
	preferredSupplierId: uuid("preferred_supplier_id"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	currentStockTh: bigint("current_stock_th", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	parLevelTh: bigint("par_level_th", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	reorderLevelTh: bigint("reorder_level_th", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	avgUnitCostMp: bigint("avg_unit_cost_mp", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	lastPurchaseCostMp: bigint("last_purchase_cost_mp", { mode: "number" }).default(0).notNull(),
	autoDisabledByStock: boolean("auto_disabled_by_stock").default(false).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_inventory_items_outlet_active").using("btree", table.outletId.asc().nullsLast(), table.isActive.asc().nullsLast(), table.itemClass.asc().nullsLast(), table.category.asc().nullsLast(), table.name.asc().nullsLast()),
	uniqueIndex("idx_inventory_items_outlet_name").using("btree", sql`outlet_id`, sql`lower(name)`).where(sql`(is_active = true)`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "inventory_items_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.preferredSupplierId, table.tenantId],
			foreignColumns: [suppliers.id, suppliers.tenantId],
			name: "inventory_items_preferred_supplier_id_tenant_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "inventory_items_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("inventory_items_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("inventory_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("inventory_items_avg_unit_cost_mp_check", sql`avg_unit_cost_mp >= 0`),
	check("inventory_items_gst_rate_bps_check", sql`(gst_rate_bps >= 0) AND (gst_rate_bps <= 5000)`),
	check("inventory_items_item_class_check", sql`item_class = ANY (ARRAY['RAW'::text, 'SEMI_FINISHED'::text, 'PACKAGED'::text, 'CONSUMABLE'::text])`),
	check("inventory_items_last_purchase_cost_mp_check", sql`last_purchase_cost_mp >= 0`),
	check("inventory_items_min_shelf_life_days_check", sql`min_shelf_life_days >= 0`),
	check("inventory_items_name_check", sql`char_length(btrim(name)) >= 1`),
	check("inventory_items_par_level_th_check", sql`par_level_th >= 0`),
	check("inventory_items_prep_yield_bps_check", sql`(prep_yield_bps >= 1000) AND (prep_yield_bps <= 10000)`),
	check("inventory_items_reorder_level_th_check", sql`reorder_level_th >= 0`),
	check("inventory_items_shelf_life_days_check", sql`(shelf_life_days IS NULL) OR (shelf_life_days >= 0)`),
	check("inventory_items_version_check", sql`version >= 1`),
]);

export const inventoryItemUnits = pgTable("inventory_item_units", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	unitCode: text("unit_code").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	factorToBaseTh: bigint("factor_to_base_th", { mode: "number" }).notNull(),
	isPurchaseDefault: boolean("is_purchase_default").default(false).notNull(),
	isRecipeDefault: boolean("is_recipe_default").default(false).notNull(),
	isCountDefault: boolean("is_count_default").default(false).notNull(),
}, (table) => [
	index("idx_inventory_item_units_outlet").using("btree", table.outletId.asc().nullsLast()),
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "inventory_item_units_inventory_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "inventory_item_units_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("inventory_item_units_inventory_item_id_unit_code_key").on(table.inventoryItemId, table.unitCode),
	pgPolicy("inventory_item_units_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("inventory_item_units_factor_to_base_th_check", sql`factor_to_base_th >= 1`),
	check("inventory_item_units_unit_code_check", sql`char_length(btrim(unit_code)) >= 1`),
]);

export const recipes = pgTable("recipes", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	targetType: text("target_type").notNull(),
	targetId: uuid("target_id").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	yieldQtyTh: bigint("yield_qty_th", { mode: "number" }).default(1000).notNull(),
	yieldUnitCode: text("yield_unit_code").default('pcs').notNull(),
	instructions: text().default('').notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("idx_recipes_outlet_target_active").using("btree", table.outletId.asc().nullsLast(), table.targetType.asc().nullsLast(), table.targetId.asc().nullsLast()).where(sql`(is_active = true)`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "recipes_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "recipes_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("recipes_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("recipes_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("recipes_target_type_check", sql`target_type = ANY (ARRAY['MENU_ITEM'::text, 'VARIATION'::text, 'ADDON_OPTION'::text, 'INVENTORY_ITEM'::text])`),
	check("recipes_version_check", sql`version >= 1`),
	check("recipes_yield_qty_th_check", sql`yield_qty_th >= 1`),
]);

export const stockBatches = pgTable("stock_batches", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	batchCode: text("batch_code").notNull(),
	mfgDate: date("mfg_date"),
	expiryDate: date("expiry_date"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	receivedQtyTh: bigint("received_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	remainingQtyTh: bigint("remaining_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unitCostMp: bigint("unit_cost_mp", { mode: "number" }).default(0).notNull(),
	sourceType: text("source_type").default('GRN').notNull(),
	sourceId: uuid("source_id"),
	grnId: uuid("grn_id"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_stock_batches_fefo").using("btree", table.outletId.asc().nullsLast(), table.inventoryItemId.asc().nullsLast(), table.expiryDate.asc().nullsLast()).where(sql`(remaining_qty_th > 0)`),
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "stock_batches_inventory_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "stock_batches_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("stock_batches_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("stock_batches_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("stock_batches_batch_code_check", sql`char_length(btrim(batch_code)) >= 1`),
	check("stock_batches_received_qty_th_check", sql`received_qty_th >= 0`),
	check("stock_batches_remaining_qty_th_check", sql`remaining_qty_th >= 0`),
	check("stock_batches_source_type_check", sql`source_type = ANY (ARRAY['GRN'::text, 'PRODUCTION'::text, 'OPENING'::text, 'TRANSFER'::text, 'CONVERSION'::text, 'RM_SALE_RETURN'::text])`),
	check("stock_batches_unit_cost_mp_check", sql`unit_cost_mp >= 0`),
]);

export const productionBatches = pgTable("production_batches", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	batchNumber: text("batch_number").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	outputQtyTh: bigint("output_qty_th", { mode: "number" }).notNull(),
	outputUnitCode: text("output_unit_code").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	outputBaseTh: bigint("output_base_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	expectedOutputBaseTh: bigint("expected_output_base_th", { mode: "number" }).default(0).notNull(),
	yieldVarianceBps: integer("yield_variance_bps").default(0).notNull(),
	expiryDate: date("expiry_date"),
	status: text().default('POSTED').notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	totalCostMinor: bigint("total_cost_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unitCostMp: bigint("unit_cost_mp", { mode: "number" }).default(0).notNull(),
	notes: text().default('').notNull(),
	producedBy: text("produced_by").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_prod_batches_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "production_batches_inventory_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "production_batches_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("production_batches_outlet_id_batch_number_key").on(table.batchNumber, table.outletId),
	unique("production_batches_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("production_batches_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("production_batches_output_base_th_check", sql`output_base_th > 0`),
	check("production_batches_output_qty_th_check", sql`output_qty_th > 0`),
	check("production_batches_status_check", sql`status = ANY (ARRAY['POSTED'::text, 'VOIDED'::text])`),
	check("production_batches_total_cost_minor_check", sql`total_cost_minor >= 0`),
	check("production_batches_unit_cost_mp_check", sql`unit_cost_mp >= 0`),
]);

export const productionBatchInputs = pgTable("production_batch_inputs", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	productionBatchId: uuid("production_batch_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	costMinor: bigint("cost_minor", { mode: "number" }).default(0).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "production_batch_inputs_inventory_item_id_tenant_id_outlet_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.productionBatchId, table.tenantId, table.outletId],
			foreignColumns: [productionBatches.id, productionBatches.tenantId, productionBatches.outletId],
			name: "production_batch_inputs_production_batch_id_tenant_id_outl_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "production_batch_inputs_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("production_batch_inputs_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("production_batch_inputs_base_qty_th_check", sql`base_qty_th > 0`),
	check("production_batch_inputs_cost_minor_check", sql`cost_minor >= 0`),
]);

export const stockLedger = pgTable("stock_ledger", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	idempotencyKey: text("idempotency_key").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	movementType: text("movement_type").notNull(),
	unitCode: text("unit_code").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	baseDeltaTh: bigint("base_delta_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unitCostMp: bigint("unit_cost_mp", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	totalCostMinor: bigint("total_cost_minor", { mode: "number" }).default(0).notNull(),
	batchId: uuid("batch_id"),
	referenceType: text("reference_type").default('MANUAL').notNull(),
	referenceId: uuid("reference_id"),
	notes: text().default('').notNull(),
	actorName: text("actor_name").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_stock_ledger_item_time").using("btree", table.inventoryItemId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	index("idx_stock_ledger_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	index("idx_stock_ledger_type_time").using("btree", table.outletId.asc().nullsLast(), table.movementType.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "stock_ledger_inventory_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "stock_ledger_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "stock_ledger_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("stock_ledger_outlet_id_idempotency_key_key").on(table.idempotencyKey, table.outletId),
	pgPolicy("stock_ledger_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("stock_ledger_movement_type_check", sql`movement_type = ANY (ARRAY['OPENING'::text, 'GRN'::text, 'DIRECT_PURCHASE'::text, 'PURCHASE_RETURN'::text, 'SALE_DEPLETION'::text, 'REFUND_RESTOCK'::text, 'PRODUCTION_CONSUME'::text, 'PRODUCTION_OUTPUT'::text, 'PRODUCTION_VOID'::text, 'TRANSFER_OUT'::text, 'TRANSFER_IN'::text, 'RM_SALE'::text, 'RM_SALE_RETURN'::text, 'CONVERSION_OUT'::text, 'CONVERSION_IN'::text, 'WASTAGE'::text, 'STAFF_MEAL'::text, 'COUNT_VARIANCE'::text, 'MANUAL_ADJ'::text])`),
]);

export const wastageLogs = pgTable("wastage_logs", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	inventoryItemId: uuid("inventory_item_id"),
	menuItemId: uuid("menu_item_id"),
	unitCode: text("unit_code").default('g').notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	reason: text().notNull(),
	wastageType: text("wastage_type").default('SPOILAGE').notNull(),
	batchId: uuid("batch_id"),
	approvalStatus: text("approval_status").default('POSTED').notNull(),
	approvedBy: text("approved_by"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	costMinor: bigint("cost_minor", { mode: "number" }).default(0).notNull(),
	notes: text().default('').notNull(),
	actorName: text("actor_name").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_wastage_logs_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "wastage_logs_inventory_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "wastage_logs_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "wastage_logs_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("wastage_logs_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("wastage_logs_base_qty_th_check", sql`base_qty_th > 0`),
	check("wastage_logs_check", sql`(inventory_item_id IS NOT NULL) OR (menu_item_id IS NOT NULL)`),
	check("wastage_logs_cost_minor_check", sql`cost_minor >= 0`),
	check("wastage_logs_input_qty_th_check", sql`input_qty_th > 0`),
	check("wastage_logs_reason_check", sql`char_length(btrim(reason)) >= 1`),
]);

export const stockCounts = pgTable("stock_counts", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	countNumber: text("count_number").notNull(),
	storageArea: text("storage_area"),
	isBlind: boolean("is_blind").default(true).notNull(),
	countScope: text("count_scope").default('FULL').notNull(),
	countType: text("count_type").default('PHYSICAL_AUDIT').notNull(),
	periodStart: timestamp("period_start", { withTimezone: true }),
	periodEnd: timestamp("period_end", { withTimezone: true }),
	status: text().default('DRAFT').notNull(),
	approvedBy: text("approved_by"),
	lockedAt: timestamp("locked_at", { withTimezone: true }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	varianceCostMinor: bigint("variance_cost_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unexplainedVarianceMinor: bigint("unexplained_variance_minor", { mode: "number" }).default(0).notNull(),
	notes: text().default('').notNull(),
	countedBy: text("counted_by").default('').notNull(),
	postedAt: timestamp("posted_at", { withTimezone: true }),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_stock_counts_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "stock_counts_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "stock_counts_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("stock_counts_outlet_id_count_number_key").on(table.countNumber, table.outletId),
	unique("stock_counts_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("stock_counts_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("stock_counts_count_scope_check", sql`count_scope = ANY (ARRAY['FULL'::text, 'AREA'::text, 'CYCLE'::text])`),
	check("stock_counts_status_check", sql`status = ANY (ARRAY['DRAFT'::text, 'PENDING_APPROVAL'::text, 'POSTED'::text, 'VOIDED'::text])`),
]);

export const stockCountItems = pgTable("stock_count_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	stockCountId: uuid("stock_count_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	unitCode: text("unit_code"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	inputCountedQtyTh: bigint("input_counted_qty_th", { mode: "number" }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	systemQtyTh: bigint("system_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	countedQtyTh: bigint("counted_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	varianceQtyTh: bigint("variance_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	varianceCostMinor: bigint("variance_cost_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	theoreticalUsageTh: bigint("theoretical_usage_th", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	loggedWastageTh: bigint("logged_wastage_th", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unexplainedVarianceTh: bigint("unexplained_variance_th", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unexplainedVarianceMinor: bigint("unexplained_variance_minor", { mode: "number" }).default(0).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "stock_count_items_inventory_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.stockCountId, table.tenantId, table.outletId],
			foreignColumns: [stockCounts.id, stockCounts.tenantId, stockCounts.outletId],
			name: "stock_count_items_stock_count_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "stock_count_items_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("stock_count_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("stock_count_items_counted_qty_th_check", sql`counted_qty_th >= 0`),
]);

export const supplierItemPrices = pgTable("supplier_item_prices", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	supplierId: uuid("supplier_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	unitCode: text("unit_code").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unitCostMinor: bigint("unit_cost_minor", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	baseUnitCostMp: bigint("base_unit_cost_mp", { mode: "number" }).default(0).notNull(),
	recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_supplier_item_prices_lookup").using("btree", table.outletId.asc().nullsLast(), table.supplierId.asc().nullsLast(), table.inventoryItemId.asc().nullsLast(), table.recordedAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "supplier_item_prices_inventory_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.supplierId, table.tenantId],
			foreignColumns: [suppliers.id, suppliers.tenantId],
			name: "supplier_item_prices_supplier_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "supplier_item_prices_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("supplier_item_prices_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("supplier_item_prices_base_unit_cost_mp_check", sql`base_unit_cost_mp >= 0`),
	check("supplier_item_prices_unit_cost_minor_check", sql`unit_cost_minor >= 0`),
]);

export const purchaseOrders = pgTable("purchase_orders", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	poNumber: text("po_number").notNull(),
	supplierId: uuid("supplier_id").notNull(),
	indentId: uuid("indent_id"),
	status: text().default('DRAFT').notNull(),
	approvedBy: text("approved_by"),
	approvedAt: timestamp("approved_at", { withTimezone: true }),
	expectedDate: date("expected_date"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	subtotalMinor: bigint("subtotal_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	taxMinor: bigint("tax_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	totalMinor: bigint("total_minor", { mode: "number" }).default(0).notNull(),
	notes: text().default('').notNull(),
	createdByName: text("created_by_name").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_purchase_orders_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "purchase_orders_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.supplierId, table.tenantId],
			foreignColumns: [suppliers.id, suppliers.tenantId],
			name: "purchase_orders_supplier_id_tenant_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "purchase_orders_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("purchase_orders_outlet_id_po_number_key").on(table.outletId, table.poNumber),
	unique("purchase_orders_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("purchase_orders_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("purchase_orders_status_check", sql`status = ANY (ARRAY['DRAFT'::text, 'APPROVED'::text, 'SENT'::text, 'PARTIAL'::text, 'RECEIVED'::text, 'CANCELLED'::text])`),
	check("purchase_orders_subtotal_minor_check", sql`subtotal_minor >= 0`),
	check("purchase_orders_tax_minor_check", sql`tax_minor >= 0`),
	check("purchase_orders_total_minor_check", sql`total_minor >= 0`),
]);

export const purchaseOrderItems = pgTable("purchase_order_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	poId: uuid("po_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	unitCode: text("unit_code").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	receivedBaseTh: bigint("received_base_th", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unitCostMinor: bigint("unit_cost_minor", { mode: "number" }).default(0).notNull(),
	taxRateBps: integer("tax_rate_bps").default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	lineTotalMinor: bigint("line_total_minor", { mode: "number" }).default(0).notNull(),
	notes: text().default('').notNull(),
}, (table) => [
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "purchase_order_items_inventory_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.poId, table.tenantId, table.outletId],
			foreignColumns: [purchaseOrders.id, purchaseOrders.tenantId, purchaseOrders.outletId],
			name: "purchase_order_items_po_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "purchase_order_items_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("purchase_order_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("purchase_order_items_base_qty_th_check", sql`base_qty_th > 0`),
	check("purchase_order_items_input_qty_th_check", sql`input_qty_th > 0`),
	check("purchase_order_items_line_total_minor_check", sql`line_total_minor >= 0`),
	check("purchase_order_items_received_base_th_check", sql`received_base_th >= 0`),
	check("purchase_order_items_tax_rate_bps_check", sql`(tax_rate_bps >= 0) AND (tax_rate_bps <= 5000)`),
	check("purchase_order_items_unit_cost_minor_check", sql`unit_cost_minor >= 0`),
]);

export const goodsReceiptNotes = pgTable("goods_receipt_notes", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	grnNumber: text("grn_number").notNull(),
	poId: uuid("po_id"),
	supplierId: uuid("supplier_id"),
	isDirectPurchase: boolean("is_direct_purchase").default(false).notNull(),
	paymentStatus: text("payment_status").default('UNPAID').notNull(),
	paymentMode: text("payment_mode"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	paidMinor: bigint("paid_minor", { mode: "number" }).default(0).notNull(),
	dueDate: date("due_date"),
	invoiceRef: text("invoice_ref").default('').notNull(),
	placeOfSupplyState: text("place_of_supply_state"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	subtotalMinor: bigint("subtotal_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	discountMinor: bigint("discount_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	freightMinor: bigint("freight_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	taxMinor: bigint("tax_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	cgstMinor: bigint("cgst_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	sgstMinor: bigint("sgst_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	igstMinor: bigint("igst_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	roundOffMinor: bigint("round_off_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	totalMinor: bigint("total_minor", { mode: "number" }).default(0).notNull(),
	notes: text().default('').notNull(),
	receivedBy: text("received_by").default('').notNull(),
	receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_grn_outlet_received").using("btree", table.outletId.asc().nullsLast(), table.receivedAt.desc().nullsFirst()),
	uniqueIndex("idx_grn_outlet_supplier_invoice").using("btree", sql`outlet_id`, sql`supplier_id`, sql`lower(btrim(invoice_ref))`).where(sql`((supplier_id IS NOT NULL) AND (char_length(btrim(invoice_ref)) > 0))`),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "goods_receipt_notes_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.poId, table.tenantId, table.outletId],
			foreignColumns: [purchaseOrders.id, purchaseOrders.tenantId, purchaseOrders.outletId],
			name: "goods_receipt_notes_po_id_tenant_id_outlet_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.supplierId, table.tenantId],
			foreignColumns: [suppliers.id, suppliers.tenantId],
			name: "goods_receipt_notes_supplier_id_tenant_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "goods_receipt_notes_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("goods_receipt_notes_outlet_id_grn_number_key").on(table.grnNumber, table.outletId),
	unique("goods_receipt_notes_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("goods_receipt_notes_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("goods_receipt_notes_cgst_minor_check", sql`cgst_minor >= 0`),
	check("goods_receipt_notes_discount_minor_check", sql`discount_minor >= 0`),
	check("goods_receipt_notes_freight_minor_check", sql`freight_minor >= 0`),
	check("goods_receipt_notes_igst_minor_check", sql`igst_minor >= 0`),
	check("goods_receipt_notes_paid_minor_check", sql`paid_minor >= 0`),
	check("goods_receipt_notes_payment_status_check", sql`payment_status = ANY (ARRAY['UNPAID'::text, 'PARTIAL'::text, 'PAID'::text])`),
	check("goods_receipt_notes_sgst_minor_check", sql`sgst_minor >= 0`),
	check("goods_receipt_notes_subtotal_minor_check", sql`subtotal_minor >= 0`),
	check("goods_receipt_notes_tax_minor_check", sql`tax_minor >= 0`),
	check("goods_receipt_notes_total_minor_check", sql`total_minor >= 0`),
]);

export const grnItems = pgTable("grn_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	grnId: uuid("grn_id").notNull(),
	poItemId: uuid("po_item_id"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	orderedBaseTh: bigint("ordered_base_th", { mode: "number" }),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	unitCode: text("unit_code").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unitCostMinor: bigint("unit_cost_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	discountMinor: bigint("discount_minor", { mode: "number" }).default(0).notNull(),
	taxRateBps: integer("tax_rate_bps").default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	cgstMinor: bigint("cgst_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	sgstMinor: bigint("sgst_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	igstMinor: bigint("igst_minor", { mode: "number" }).default(0).notNull(),
	priceVarianceBps: integer("price_variance_bps").default(0).notNull(),
	batchCode: text("batch_code"),
	expiryDate: date("expiry_date"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	lineTotalMinor: bigint("line_total_minor", { mode: "number" }).default(0).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.grnId, table.tenantId, table.outletId],
			foreignColumns: [goodsReceiptNotes.id, goodsReceiptNotes.tenantId, goodsReceiptNotes.outletId],
			name: "grn_items_grn_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "grn_items_inventory_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.poItemId],
			foreignColumns: [purchaseOrderItems.id],
			name: "grn_items_po_item_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "grn_items_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("grn_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("grn_items_base_qty_th_check", sql`base_qty_th > 0`),
	check("grn_items_cgst_minor_check", sql`cgst_minor >= 0`),
	check("grn_items_discount_minor_check", sql`discount_minor >= 0`),
	check("grn_items_igst_minor_check", sql`igst_minor >= 0`),
	check("grn_items_input_qty_th_check", sql`input_qty_th > 0`),
	check("grn_items_line_total_minor_check", sql`line_total_minor >= 0`),
	check("grn_items_sgst_minor_check", sql`sgst_minor >= 0`),
	check("grn_items_tax_rate_bps_check", sql`(tax_rate_bps >= 0) AND (tax_rate_bps <= 5000)`),
	check("grn_items_unit_cost_minor_check", sql`unit_cost_minor >= 0`),
]);

export const purchaseReturns = pgTable("purchase_returns", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	returnNumber: text("return_number").notNull(),
	grnId: uuid("grn_id"),
	supplierId: uuid("supplier_id").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	subtotalMinor: bigint("subtotal_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	taxMinor: bigint("tax_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	cgstMinor: bigint("cgst_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	sgstMinor: bigint("sgst_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	igstMinor: bigint("igst_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	totalMinor: bigint("total_minor", { mode: "number" }).default(0).notNull(),
	status: text().default('POSTED').notNull(),
	reason: text().default('').notNull(),
	createdBy: text("created_by").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_purchase_returns_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.grnId, table.tenantId, table.outletId],
			foreignColumns: [goodsReceiptNotes.id, goodsReceiptNotes.tenantId, goodsReceiptNotes.outletId],
			name: "purchase_returns_grn_id_tenant_id_outlet_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "purchase_returns_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.supplierId, table.tenantId],
			foreignColumns: [suppliers.id, suppliers.tenantId],
			name: "purchase_returns_supplier_id_tenant_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "purchase_returns_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("purchase_returns_outlet_id_return_number_key").on(table.outletId, table.returnNumber),
	unique("purchase_returns_id_tenant_id_outlet_id_key").on(table.id, table.outletId, table.tenantId),
	pgPolicy("purchase_returns_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("purchase_returns_cgst_minor_check", sql`cgst_minor >= 0`),
	check("purchase_returns_igst_minor_check", sql`igst_minor >= 0`),
	check("purchase_returns_sgst_minor_check", sql`sgst_minor >= 0`),
	check("purchase_returns_status_check", sql`status = ANY (ARRAY['POSTED'::text, 'VOIDED'::text])`),
	check("purchase_returns_subtotal_minor_check", sql`subtotal_minor >= 0`),
	check("purchase_returns_tax_minor_check", sql`tax_minor >= 0`),
	check("purchase_returns_total_minor_check", sql`total_minor >= 0`),
]);

export const purchaseReturnItems = pgTable("purchase_return_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	returnId: uuid("return_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	batchId: uuid("batch_id"),
	unitCode: text("unit_code").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	unitCostMinor: bigint("unit_cost_minor", { mode: "number" }).default(0).notNull(),
	taxRateBps: integer("tax_rate_bps").default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	taxMinor: bigint("tax_minor", { mode: "number" }).default(0).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	lineTotalMinor: bigint("line_total_minor", { mode: "number" }).default(0).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "purchase_return_items_inventory_item_id_tenant_id_outlet_i_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.returnId, table.tenantId, table.outletId],
			foreignColumns: [purchaseReturns.id, purchaseReturns.tenantId, purchaseReturns.outletId],
			name: "purchase_return_items_return_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "purchase_return_items_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("purchase_return_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("purchase_return_items_base_qty_th_check", sql`base_qty_th > 0`),
	check("purchase_return_items_input_qty_th_check", sql`input_qty_th > 0`),
	check("purchase_return_items_line_total_minor_check", sql`line_total_minor >= 0`),
	check("purchase_return_items_tax_minor_check", sql`tax_minor >= 0`),
	check("purchase_return_items_tax_rate_bps_check", sql`(tax_rate_bps >= 0) AND (tax_rate_bps <= 5000)`),
	check("purchase_return_items_unit_cost_minor_check", sql`unit_cost_minor >= 0`),
]);

export const supplierPayments = pgTable("supplier_payments", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	supplierId: uuid("supplier_id").notNull(),
	grnId: uuid("grn_id"),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
	paymentMode: text("payment_mode").default('BANK').notNull(),
	reference: text().default('').notNull(),
	notes: text().default('').notNull(),
	paidBy: text("paid_by").default('').notNull(),
	paidAt: timestamp("paid_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_supplier_payments_outlet_paid").using("btree", table.outletId.asc().nullsLast(), table.paidAt.desc().nullsFirst()),
	foreignKey({
			columns: [table.grnId, table.tenantId, table.outletId],
			foreignColumns: [goodsReceiptNotes.id, goodsReceiptNotes.tenantId, goodsReceiptNotes.outletId],
			name: "supplier_payments_grn_id_tenant_id_outlet_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "supplier_payments_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.supplierId, table.tenantId],
			foreignColumns: [suppliers.id, suppliers.tenantId],
			name: "supplier_payments_supplier_id_tenant_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "supplier_payments_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("supplier_payments_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("supplier_payments_amount_minor_check", sql`amount_minor > 0`),
]);

export const taxSlabs = pgTable("tax_slabs", {
	code: text().primaryKey().notNull(),
	taxRegime: text("tax_regime").default('GST').notNull(),
	label: text().notNull(),
	rateBps: integer("rate_bps").notNull(),
	cessBps: integer("cess_bps").default(0).notNull(),
	components: jsonb().default([{"code":"CGST","name":"CGST","share_bps":5000},{"code":"SGST","name":"SGST","share_bps":5000}]).notNull(),
	isDefault: boolean("is_default").default(false).notNull(),
	effectiveFrom: date("effective_from"),
	effectiveTo: date("effective_to"),
	sortOrder: smallint("sort_order").default(0).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("idx_tax_slabs_one_default").using("btree", table.isDefault.asc().nullsLast()).where(sql`((is_default = true) AND (is_active = true))`),
	check("tax_slabs_cess_bps_check", sql`(cess_bps >= 0) AND (cess_bps <= 10000)`),
	check("tax_slabs_check", sql`(effective_to IS NULL) OR (effective_from IS NULL) OR (effective_to >= effective_from)`),
	check("tax_slabs_code_check", sql`(code = upper(btrim(code))) AND ((char_length(code) >= 2) AND (char_length(code) <= 32))`),
	check("tax_slabs_label_check", sql`char_length(btrim(label)) >= 1`),
	check("tax_slabs_rate_bps_check", sql`(rate_bps >= 0) AND (rate_bps <= 10000)`),
	check("tax_slabs_tax_regime_check", sql`(tax_regime = upper(btrim(tax_regime))) AND (char_length(tax_regime) >= 2)`),
]);

export const platformRules = pgTable("platform_rules", {
	ruleKey: text("rule_key").primaryKey().notNull(),
	value: jsonb().notNull(),
	description: text().default('').notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	version: bigint({ mode: "number" }).default(1).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	check("platform_rules_rule_key_check", sql`char_length(btrim(rule_key)) >= 2`),
	check("platform_rules_version_check", sql`version >= 1`),
]);

export const userOutletPermissions = pgTable("user_outlet_permissions", {
	userId: uuid("user_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	permissionCode: text("permission_code").notNull(),
	tenantId: uuid("tenant_id").notNull(),
}, (table) => [
	index("idx_user_outlet_permissions_tenant").using("btree", table.tenantId.asc().nullsLast()),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "user_outlet_permissions_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.userId, table.outletId, table.tenantId],
			foreignColumns: [userOutletAccess.userId, userOutletAccess.outletId, userOutletAccess.tenantId],
			name: "user_outlet_permissions_user_id_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.outletId, table.permissionCode, table.userId], name: "user_outlet_permissions_pkey"}),
	pgPolicy("user_outlet_permissions_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("user_outlet_permissions_permission_code_check", sql`(char_length(btrim(permission_code)) >= 1) AND (char_length(btrim(permission_code)) <= 64)`),
]);

export const outletDocSequences = pgTable("outlet_doc_sequences", {
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	docType: text("doc_type").notNull(),
	fiscalYear: text("fiscal_year").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	lastSeq: bigint("last_seq", { mode: "number" }).default(0).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "outlet_doc_sequences_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "outlet_doc_sequences_tenant_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.docType, table.fiscalYear, table.outletId], name: "outlet_doc_sequences_pkey"}),
	pgPolicy("outlet_doc_sequences_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("outlet_doc_sequences_doc_type_check", sql`char_length(btrim(doc_type)) >= 2`),
	check("outlet_doc_sequences_fiscal_year_check", sql`char_length(btrim(fiscal_year)) >= 2`),
	check("outlet_doc_sequences_last_seq_check", sql`last_seq >= 0`),
]);

export const outletOrderChannels = pgTable("outlet_order_channels", {
	outletId: uuid("outlet_id").notNull(),
	orderChannelCode: text("order_channel_code").notNull(),
	tenantId: uuid("tenant_id").notNull(),
	isEnabled: boolean("is_enabled").default(true).notNull(),
	displayLabel: text("display_label"),
	paymentTimingOverride: text("payment_timing_override"),
	autoApplyPackingCharges: boolean("auto_apply_packing_charges"),
	allowDiscounts: boolean("allow_discounts"),
	displayOrder: smallint("display_order").default(1).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_outlet_order_channels_tenant").using("btree", table.tenantId.asc().nullsLast(), table.outletId.asc().nullsLast()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "outlet_order_channels_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "outlet_order_channels_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId, table.orderChannelCode],
			foreignColumns: [orderChannels.tenantId, orderChannels.code],
			name: "outlet_order_channels_tenant_id_order_channel_code_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.orderChannelCode, table.outletId], name: "outlet_order_channels_pkey"}),
	pgPolicy("outlet_order_channels_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("outlet_order_channels_order_channel_code_check", sql`order_channel_code = upper(order_channel_code)`),
]);

export const outletPaymentMethods = pgTable("outlet_payment_methods", {
	outletId: uuid("outlet_id").notNull(),
	paymentMethodCode: text("payment_method_code").notNull(),
	tenantId: uuid("tenant_id").notNull(),
	isEnabled: boolean("is_enabled").default(true).notNull(),
	displayOrder: smallint("display_order").default(1).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_outlet_payment_methods_tenant").using("btree", table.tenantId.asc().nullsLast(), table.outletId.asc().nullsLast()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "outlet_payment_methods_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "outlet_payment_methods_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId, table.paymentMethodCode],
			foreignColumns: [paymentMethods.tenantId, paymentMethods.code],
			name: "outlet_payment_methods_tenant_id_payment_method_code_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.outletId, table.paymentMethodCode], name: "outlet_payment_methods_pkey"}),
	pgPolicy("outlet_payment_methods_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("outlet_payment_methods_payment_method_code_check", sql`payment_method_code = upper(payment_method_code)`),
]);

export const recipeLines = pgTable("recipe_lines", {
	recipeId: uuid("recipe_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	unitCode: text("unit_code").notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	yieldLossBps: integer("yield_loss_bps").default(0).notNull(),
}, (table) => [
	index("idx_recipe_lines_outlet").using("btree", table.outletId.asc().nullsLast()),
	foreignKey({
			columns: [table.inventoryItemId, table.tenantId, table.outletId],
			foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId],
			name: "recipe_lines_inventory_item_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.recipeId, table.tenantId, table.outletId],
			foreignColumns: [recipes.id, recipes.tenantId, recipes.outletId],
			name: "recipe_lines_recipe_id_tenant_id_outlet_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "recipe_lines_tenant_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.inventoryItemId, table.recipeId], name: "recipe_lines_pkey"}),
	pgPolicy("recipe_lines_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`  }),
	check("recipe_lines_base_qty_th_check", sql`base_qty_th > 0`),
	check("recipe_lines_input_qty_th_check", sql`input_qty_th > 0`),
	check("recipe_lines_yield_loss_bps_check", sql`(yield_loss_bps >= 0) AND (yield_loss_bps <= 9000)`),
]);

export const terminalProfiles = pgTable("terminal_profiles", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	code: text().notNull(),
	name: text().notNull(),
	defaultPosMode: text("default_pos_mode"),
	defaultChannelCode: text("default_channel_code"),
	allowedRoutes: jsonb("allowed_routes").default([]).notNull(),
	allowedStationCodes: jsonb("allowed_station_codes").default([]).notNull(),
	posDensity: text("pos_density"),
	isDefault: boolean("is_default").default(false).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	version: bigint({ mode: "number" }).default(1).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_terminal_profiles_outlet").using("btree", table.outletId.asc().nullsLast(), table.isActive.asc().nullsLast()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "terminal_profiles_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "terminal_profiles_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("terminal_profiles_outlet_id_code_key").on(table.outletId, table.code),
	pgPolicy("terminal_profiles_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const virtualBrands = pgTable("virtual_brands", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	code: text().notNull(),
	name: text().notNull(),
	channelCodes: jsonb("channel_codes").default(["DELIVERY", "TAKEAWAY"]).notNull(),
	accentLabel: text("accent_label").default('').notNull(),
	displayOrder: smallint("display_order").default(1).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	version: bigint({ mode: "number" }).default(1).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_virtual_brands_outlet").using("btree", table.outletId.asc().nullsLast(), table.isActive.asc().nullsLast(), table.displayOrder.asc().nullsLast()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "virtual_brands_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "virtual_brands_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("virtual_brands_outlet_id_code_key").on(table.outletId, table.code),
	pgPolicy("virtual_brands_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const happyHourRules = pgTable("happy_hour_rules", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	name: text().notNull(),
	daysOfWeek: jsonb("days_of_week").default([1, 2, 3, 4, 5, 6, 7]).notNull(),
	startTime: text("start_time").notNull(),
	endTime: text("end_time").notNull(),
	discountBps: integer("discount_bps").notNull(),
	categoryIds: jsonb("category_ids").default([]).notNull(),
	channelCodes: jsonb("channel_codes").default([]).notNull(),
	isActive: boolean("is_active").default(true).notNull(),
	version: bigint({ mode: "number" }).default(1).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_happy_hour_rules_outlet").using("btree", table.outletId.asc().nullsLast(), table.isActive.asc().nullsLast()),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "happy_hour_rules_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "happy_hour_rules_tenant_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("happy_hour_rules_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const invoiceEinvoices = pgTable("invoice_einvoices", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	invoiceId: uuid("invoice_id").notNull(),
	irn: text(),
	ackNo: text("ack_no"),
	ackDate: timestamp("ack_date", { withTimezone: true }),
	signedInvoice: text("signed_invoice"),
	signedQrCode: text("signed_qr_code"),
	status: text().default('PENDING').notNull(),
	cancelReason: text("cancel_reason"),
	cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
	lastError: text("last_error"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_invoice_einvoices_outlet_status").using("btree", table.outletId.asc().nullsLast(), table.status.asc().nullsLast()),
	foreignKey({
			columns: [table.tenantId],
			foreignColumns: [tenants.id],
			name: "invoice_einvoices_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.outletId, table.tenantId],
			foreignColumns: [outlets.id, outlets.tenantId],
			name: "invoice_einvoices_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.invoiceId, table.outletId, table.tenantId],
			foreignColumns: [invoices.id, invoices.outletId, invoices.tenantId],
			name: "invoice_einvoices_invoice_id_outlet_id_tenant_id_fkey"
		}).onDelete("cascade"),
	unique("invoice_einvoices_invoice_id_key").on(table.invoiceId),
	unique("invoice_einvoices_irn_key").on(table.irn),
	pgPolicy("invoice_einvoices_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
	check("invoice_einvoices_status_check", sql`status = ANY (ARRAY['PENDING'::text, 'GENERATED'::text, 'CANCELLED'::text, 'FAILED'::text])`),
]);

export const inventoryIndents = pgTable("inventory_indents", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	indentNumber: text("indent_number").notNull(),
	requestType: text("request_type").default('PURCHASE').notNull(),
	targetOutletId: uuid("target_outlet_id"),
	status: text().default('DRAFT').notNull(),
	neededByDate: date("needed_by_date"),
	notes: text().default('').notNull(),
	requestedBy: text("requested_by").default('').notNull(),
	approvedBy: text("approved_by"),
	approvedAt: timestamp("approved_at", { withTimezone: true }),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_inventory_indents_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	unique("inventory_indents_outlet_id_indent_number_key").on(table.outletId, table.indentNumber),
	unique("inventory_indents_id_tenant_id_outlet_id_key").on(table.id, table.tenantId, table.outletId),
	foreignKey({ columns: [table.outletId, table.tenantId], foreignColumns: [outlets.id, outlets.tenantId], name: "inventory_indents_outlet_id_tenant_id_fkey" }).onDelete("cascade"),
	foreignKey({ columns: [table.tenantId], foreignColumns: [tenants.id], name: "inventory_indents_tenant_id_fkey" }).onDelete("cascade"),
	pgPolicy("inventory_indents_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
	check("inventory_indents_request_type_check", sql`request_type = ANY (ARRAY['PURCHASE'::text, 'INTERNAL_TRANSFER'::text])`),
	check("inventory_indents_status_check", sql`status = ANY (ARRAY['DRAFT'::text, 'SUBMITTED'::text, 'APPROVED'::text, 'REJECTED'::text, 'FULFILLED'::text, 'CANCELLED'::text])`),
]);

export const inventoryIndentItems = pgTable("inventory_indent_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	indentId: uuid("indent_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	unitCode: text("unit_code").notNull(),
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	fulfilledBaseTh: bigint("fulfilled_base_th", { mode: "number" }).default(0).notNull(),
	notes: text().default('').notNull(),
}, (table) => [
	foreignKey({ columns: [table.indentId, table.tenantId, table.outletId], foreignColumns: [inventoryIndents.id, inventoryIndents.tenantId, inventoryIndents.outletId], name: "inventory_indent_items_indent_id_fkey" }).onDelete("cascade"),
	foreignKey({ columns: [table.inventoryItemId, table.tenantId, table.outletId], foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId], name: "inventory_indent_items_inventory_item_id_fkey" }).onDelete("restrict"),
	pgPolicy("inventory_indent_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const stockAreaBalances = pgTable("stock_area_balances", {
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	storageArea: text("storage_area").notNull(),
	qtyTh: bigint("qty_th", { mode: "number" }).default(0).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	primaryKey({ columns: [table.outletId, table.inventoryItemId, table.storageArea], name: "stock_area_balances_pkey" }),
	foreignKey({ columns: [table.inventoryItemId, table.tenantId, table.outletId], foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId], name: "stock_area_balances_item_fkey" }).onDelete("cascade"),
	pgPolicy("stock_area_balances_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const stockTransfers = pgTable("stock_transfers", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	transferNumber: text("transfer_number").notNull(),
	transferScope: text("transfer_scope").default('INTRA_OUTLET').notNull(),
	fromStorageArea: text("from_storage_area"),
	toStorageArea: text("to_storage_area"),
	toOutletId: uuid("to_outlet_id"),
	indentId: uuid("indent_id"),
	status: text().default('DRAFT').notNull(),
	subtotalMinor: bigint("subtotal_minor", { mode: "number" }).default(0).notNull(),
	markupMinor: bigint("markup_minor", { mode: "number" }).default(0).notNull(),
	totalMinor: bigint("total_minor", { mode: "number" }).default(0).notNull(),
	notes: text().default('').notNull(),
	dispatchedBy: text("dispatched_by").default('').notNull(),
	dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
	receivedBy: text("received_by"),
	receivedAt: timestamp("received_at", { withTimezone: true }),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_stock_transfers_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	unique("stock_transfers_outlet_id_transfer_number_key").on(table.outletId, table.transferNumber),
	unique("stock_transfers_id_tenant_id_outlet_id_key").on(table.id, table.tenantId, table.outletId),
	foreignKey({ columns: [table.outletId, table.tenantId], foreignColumns: [outlets.id, outlets.tenantId], name: "stock_transfers_outlet_id_fkey" }).onDelete("cascade"),
	pgPolicy("stock_transfers_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const stockTransferItems = pgTable("stock_transfer_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	transferId: uuid("transfer_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	targetInventoryItemId: uuid("target_inventory_item_id"),
	unitCode: text("unit_code").notNull(),
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	receivedBaseTh: bigint("received_base_th", { mode: "number" }).default(0).notNull(),
	discrepancyBaseTh: bigint("discrepancy_base_th", { mode: "number" }).default(0).notNull(),
	unitCostMp: bigint("unit_cost_mp", { mode: "number" }).default(0).notNull(),
	transferPriceMinor: bigint("transfer_price_minor", { mode: "number" }).default(0).notNull(),
	batchId: uuid("batch_id"),
	notes: text().default('').notNull(),
}, (table) => [
	foreignKey({ columns: [table.transferId, table.tenantId, table.outletId], foreignColumns: [stockTransfers.id, stockTransfers.tenantId, stockTransfers.outletId], name: "stock_transfer_items_transfer_id_fkey" }).onDelete("cascade"),
	foreignKey({ columns: [table.inventoryItemId, table.tenantId, table.outletId], foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId], name: "stock_transfer_items_item_id_fkey" }).onDelete("restrict"),
	pgPolicy("stock_transfer_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const rawMaterialSales = pgTable("raw_material_sales", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	invoiceNumber: text("invoice_number").notNull(),
	buyerId: uuid("buyer_id"),
	buyerName: text("buyer_name").default('').notNull(),
	buyerGstin: text("buyer_gstin"),
	placeOfSupplyState: text("place_of_supply_state"),
	paymentStatus: text("payment_status").default('UNPAID').notNull(),
	paymentMode: text("payment_mode"),
	paidMinor: bigint("paid_minor", { mode: "number" }).default(0).notNull(),
	subtotalMinor: bigint("subtotal_minor", { mode: "number" }).default(0).notNull(),
	discountMinor: bigint("discount_minor", { mode: "number" }).default(0).notNull(),
	taxMinor: bigint("tax_minor", { mode: "number" }).default(0).notNull(),
	cgstMinor: bigint("cgst_minor", { mode: "number" }).default(0).notNull(),
	sgstMinor: bigint("sgst_minor", { mode: "number" }).default(0).notNull(),
	igstMinor: bigint("igst_minor", { mode: "number" }).default(0).notNull(),
	totalMinor: bigint("total_minor", { mode: "number" }).default(0).notNull(),
	status: text().default('POSTED').notNull(),
	notes: text().default('').notNull(),
	createdBy: text("created_by").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_rm_sales_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	unique("raw_material_sales_outlet_id_invoice_number_key").on(table.outletId, table.invoiceNumber),
	unique("raw_material_sales_id_tenant_id_outlet_id_key").on(table.id, table.tenantId, table.outletId),
	foreignKey({ columns: [table.outletId, table.tenantId], foreignColumns: [outlets.id, outlets.tenantId], name: "raw_material_sales_outlet_id_fkey" }).onDelete("cascade"),
	pgPolicy("raw_material_sales_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const rawMaterialSaleItems = pgTable("raw_material_sale_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	saleId: uuid("sale_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	batchId: uuid("batch_id"),
	unitCode: text("unit_code").notNull(),
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	unitPriceMinor: bigint("unit_price_minor", { mode: "number" }).default(0).notNull(),
	taxRateBps: integer("tax_rate_bps").default(0).notNull(),
	cgstMinor: bigint("cgst_minor", { mode: "number" }).default(0).notNull(),
	sgstMinor: bigint("sgst_minor", { mode: "number" }).default(0).notNull(),
	igstMinor: bigint("igst_minor", { mode: "number" }).default(0).notNull(),
	lineTotalMinor: bigint("line_total_minor", { mode: "number" }).default(0).notNull(),
}, (table) => [
	foreignKey({ columns: [table.saleId, table.tenantId, table.outletId], foreignColumns: [rawMaterialSales.id, rawMaterialSales.tenantId, rawMaterialSales.outletId], name: "raw_material_sale_items_sale_id_fkey" }).onDelete("cascade"),
	foreignKey({ columns: [table.inventoryItemId, table.tenantId, table.outletId], foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId], name: "raw_material_sale_items_item_id_fkey" }).onDelete("restrict"),
	pgPolicy("raw_material_sale_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const rawMaterialSaleReturns = pgTable("raw_material_sale_returns", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	returnNumber: text("return_number").notNull(),
	saleId: uuid("sale_id"),
	buyerId: uuid("buyer_id"),
	restockMode: text("restock_mode").default('RESTOCK').notNull(),
	subtotalMinor: bigint("subtotal_minor", { mode: "number" }).default(0).notNull(),
	taxMinor: bigint("tax_minor", { mode: "number" }).default(0).notNull(),
	cgstMinor: bigint("cgst_minor", { mode: "number" }).default(0).notNull(),
	sgstMinor: bigint("sgst_minor", { mode: "number" }).default(0).notNull(),
	igstMinor: bigint("igst_minor", { mode: "number" }).default(0).notNull(),
	totalMinor: bigint("total_minor", { mode: "number" }).default(0).notNull(),
	status: text().default('POSTED').notNull(),
	reason: text().default('').notNull(),
	createdBy: text("created_by").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_rm_sale_returns_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	unique("raw_material_sale_returns_outlet_id_return_number_key").on(table.outletId, table.returnNumber),
	unique("raw_material_sale_returns_id_tenant_id_outlet_id_key").on(table.id, table.tenantId, table.outletId),
	foreignKey({ columns: [table.outletId, table.tenantId], foreignColumns: [outlets.id, outlets.tenantId], name: "raw_material_sale_returns_outlet_id_fkey" }).onDelete("cascade"),
	pgPolicy("raw_material_sale_returns_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const rawMaterialSaleReturnItems = pgTable("raw_material_sale_return_items", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	returnId: uuid("return_id").notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	unitCode: text("unit_code").notNull(),
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	unitPriceMinor: bigint("unit_price_minor", { mode: "number" }).default(0).notNull(),
	taxRateBps: integer("tax_rate_bps").default(0).notNull(),
	taxMinor: bigint("tax_minor", { mode: "number" }).default(0).notNull(),
	lineTotalMinor: bigint("line_total_minor", { mode: "number" }).default(0).notNull(),
}, (table) => [
	foreignKey({ columns: [table.returnId, table.tenantId, table.outletId], foreignColumns: [rawMaterialSaleReturns.id, rawMaterialSaleReturns.tenantId, rawMaterialSaleReturns.outletId], name: "raw_material_sale_return_items_return_id_fkey" }).onDelete("cascade"),
	foreignKey({ columns: [table.inventoryItemId, table.tenantId, table.outletId], foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId], name: "raw_material_sale_return_items_item_id_fkey" }).onDelete("restrict"),
	pgPolicy("raw_material_sale_return_items_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const stockConversions = pgTable("stock_conversions", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	conversionNumber: text("conversion_number").notNull(),
	conversionType: text("conversion_type").default('UNIT_REPACK').notNull(),
	totalInputCostMinor: bigint("total_input_cost_minor", { mode: "number" }).default(0).notNull(),
	yieldLossBps: integer("yield_loss_bps").default(0).notNull(),
	status: text().default('POSTED').notNull(),
	notes: text().default('').notNull(),
	createdBy: text("created_by").default('').notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
	index("idx_stock_conversions_outlet_created").using("btree", table.outletId.asc().nullsLast(), table.createdAt.desc().nullsFirst()),
	unique("stock_conversions_outlet_id_conversion_number_key").on(table.outletId, table.conversionNumber),
	unique("stock_conversions_id_tenant_id_outlet_id_key").on(table.id, table.tenantId, table.outletId),
	foreignKey({ columns: [table.outletId, table.tenantId], foreignColumns: [outlets.id, outlets.tenantId], name: "stock_conversions_outlet_id_fkey" }).onDelete("cascade"),
	pgPolicy("stock_conversions_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

export const stockConversionLines = pgTable("stock_conversion_lines", {
	id: uuid().default(sql`uuidv7()`).primaryKey().notNull(),
	tenantId: uuid("tenant_id").notNull(),
	outletId: uuid("outlet_id").notNull(),
	conversionId: uuid("conversion_id").notNull(),
	direction: text().notNull(),
	inventoryItemId: uuid("inventory_item_id").notNull(),
	unitCode: text("unit_code").notNull(),
	inputQtyTh: bigint("input_qty_th", { mode: "number" }).notNull(),
	baseQtyTh: bigint("base_qty_th", { mode: "number" }).notNull(),
	costShareBps: integer("cost_share_bps").default(10000).notNull(),
	allocatedCostMinor: bigint("allocated_cost_minor", { mode: "number" }).default(0).notNull(),
	unitCostMp: bigint("unit_cost_mp", { mode: "number" }).default(0).notNull(),
	batchId: uuid("batch_id"),
	expiryDate: date("expiry_date"),
}, (table) => [
	foreignKey({ columns: [table.conversionId, table.tenantId, table.outletId], foreignColumns: [stockConversions.id, stockConversions.tenantId, stockConversions.outletId], name: "stock_conversion_lines_conversion_id_fkey" }).onDelete("cascade"),
	foreignKey({ columns: [table.inventoryItemId, table.tenantId, table.outletId], foreignColumns: [inventoryItems.id, inventoryItems.tenantId, inventoryItems.outletId], name: "stock_conversion_lines_item_id_fkey" }).onDelete("restrict"),
	pgPolicy("stock_conversion_lines_isolation", { as: "permissive", for: "all", to: ["public"], using: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))`, withCheck: sql`((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))` }),
]);

// Drizzle adapter schema export keyed by Better Auth modelName values
export const authSchema = {
	users,
	auth_accounts: authAccounts,
	auth_sessions: authSessions,
	auth_verifications: authVerifications,
};
