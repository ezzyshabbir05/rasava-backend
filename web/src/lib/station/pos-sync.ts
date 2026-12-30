import type { PoolClient } from 'pg';
import type { StationAuth } from './auth.ts';
import { validateGstin } from './india.ts';
import {
  autoRestoreDishesForItemTx,
  consumeFefoBatchesTx,
  restoreBatchQtyTx,
} from './inventory-batches.ts';

export const MAX_SYNC_BATCH = 100;

export interface SyncOutboxEvent {
  event_id: string;
  event_type: string;
  event_version?: number;
  occurred_at?: number | null;
  payload: Record<string, unknown>;
}

export interface SyncEventResult {
  event_id: string;
  status: 'ACK' | 'DUPLICATE' | 'DEFERRED' | 'QUARANTINED';
  error?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseUuid(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return UUID_RE.test(trimmed) ? trimmed : null;
}

export function parseTs(val: unknown): Date {
  if (val === undefined || val === null) return new Date();
  if (typeof val === 'number' && Number.isFinite(val)) {
    const d = new Date(val * 1000);
    if (Number.isNaN(d.getTime())) throw new Error(`Invalid unix timestamp: ${val}`);
    return d;
  }
  if (typeof val === 'string') {
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) throw new Error(`Invalid RFC3339 timestamp: ${val}`);
    return d;
  }
  throw new Error('Invalid timestamp value');
}

export function ledgerBalanceDelta(entryType: string, amountMinor: number): number {
  switch (entryType) {
    case 'DEBIT_SALE':
      return amountMinor;
    case 'CREDIT_PAYMENT':
      return -amountMinor;
    case 'ADJUSTMENT':
      return amountMinor;
    default:
      return 0;
  }
}

function asStr(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asOptStr(val: unknown): string | null {
  return typeof val === 'string' ? val : null;
}

function asInt(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? Math.trunc(val) : fallback;
}

function asOptInt(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? Math.trunc(val) : null;
}

function asBool(val: unknown, fallback = false): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function asJson(val: unknown, fallback: unknown): string {
  return JSON.stringify(val !== undefined && val !== null ? val : fallback);
}

class SyncApplyError extends Error {
  kind: 'deferred' | 'quarantine';
  constructor(kind: 'deferred' | 'quarantine', message: string) {
    super(message);
    this.kind = kind;
  }
}

function mapPgSyncError(ctx: string, err: unknown): SyncApplyError {
  const pgErr = err as { code?: string; message?: string };
  const code = pgErr?.code;
  console.error(`[pos-sync] event failed (${ctx}):`, pgErr?.message ?? err);
  if (code === '23505') return new SyncApplyError('quarantine', `${ctx}: duplicate record`);
  if (code === '23503') return new SyncApplyError('quarantine', `${ctx}: referenced record missing`);
  if (code === '23514') return new SyncApplyError('quarantine', `${ctx}: invalid value`);
  if (code === '22001' || code === '22003' || code === '22P02') {
    return new SyncApplyError('quarantine', `${ctx}: malformed field value`);
  }
  return new SyncApplyError('deferred', `${ctx}: database error`);
}

async function applyEvent(
  client: PoolClient,
  device: StationAuth,
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    switch (eventType) {
      case 'CUSTOMER_UPSERT': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing customer id');
        const displayName = asStr(payload.display_name).trim();
        if (!displayName) throw new SyncApplyError('quarantine', 'Customer display_name is required');
        await client.query(
          `INSERT INTO customers
             (id, tenant_id, outlet_id, display_name, phone, email, gstin,
              credit_limit_minor, credit_balance_minor, is_credit_allowed, is_blocked, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (id) DO UPDATE SET
             display_name       = EXCLUDED.display_name,
             phone              = EXCLUDED.phone,
             email              = EXCLUDED.email,
             gstin              = EXCLUDED.gstin,
             credit_limit_minor = EXCLUDED.credit_limit_minor,
             is_credit_allowed  = EXCLUDED.is_credit_allowed,
             is_blocked         = EXCLUDED.is_blocked,
             notes              = EXCLUDED.notes
           WHERE customers.tenant_id = EXCLUDED.tenant_id
             AND customers.outlet_id = EXCLUDED.outlet_id`,
          [
            id, device.tenantId, device.outletId, displayName,
            asStr(payload.phone), asOptStr(payload.email), asOptStr(payload.gstin),
            Math.max(0, asInt(payload.credit_limit_minor, 0)),
            asInt(payload.credit_balance_minor, 0),
            asBool(payload.is_credit_allowed, false),
            asBool(payload.is_blocked, false),
            asStr(payload.notes),
          ],
        );
        return;
      }

      case 'CUSTOMER_LEDGER_ENTRY': {
        const id = parseUuid(payload.id);
        const customerId = parseUuid(payload.customer_id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing ledger entry id');
        if (!customerId) throw new SyncApplyError('quarantine', 'Missing customer_id');
        const entryType = asStr(payload.entry_type, 'ADJUSTMENT');
        if (!['DEBIT_SALE', 'CREDIT_PAYMENT', 'ADJUSTMENT'].includes(entryType)) {
          throw new SyncApplyError('quarantine', `Unknown ledger entry_type: ${entryType}`);
        }
        const amountMinor = asOptInt(payload.amount_minor);
        if (amountMinor === null) throw new SyncApplyError('quarantine', 'Missing amount_minor');
        if ((entryType === 'DEBIT_SALE' || entryType === 'CREDIT_PAYMENT') && amountMinor < 0) {
          throw new SyncApplyError('quarantine', `${entryType} amount_minor must be non-negative`);
        }
        const createdAt = parseTs(payload.created_at);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO customer_ledger_entries
             (id, tenant_id, outlet_id, customer_id, entry_type, amount_minor, reference_id, notes, created_by_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (id) DO NOTHING
           RETURNING id`,
          [
            id, device.tenantId, device.outletId, customerId, entryType, amountMinor,
            parseUuid(payload.reference_id), asStr(payload.notes),
            asStr(payload.created_by_name), createdAt,
          ],
        );
        const delta = ledgerBalanceDelta(entryType, amountMinor);
        if (ins.rows.length > 0 && delta !== 0) {
          const upd = await client.query(
            `UPDATE customers SET credit_balance_minor = credit_balance_minor + $2
             WHERE id = $1 AND tenant_id = $3 AND outlet_id = $4`,
            [customerId, delta, device.tenantId, device.outletId],
          );
          if ((upd.rowCount ?? 0) !== 1) {
            throw new SyncApplyError('quarantine', `Customer ${customerId} not found for ledger balance update`);
          }
        }
        return;
      }

      case 'RESERVATION_UPSERT': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing reservation id');
        const reservedFor = parseTs(payload.reserved_for);
        const partySize = Math.min(100, Math.max(1, asInt(payload.party_size, 2)));
        await client.query(
          `INSERT INTO reservations
             (id, tenant_id, outlet_id, guest_name, guest_phone, party_size, reserved_for, table_id, status, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (id) DO UPDATE SET
             guest_name = EXCLUDED.guest_name, guest_phone = EXCLUDED.guest_phone,
             party_size = EXCLUDED.party_size, reserved_for = EXCLUDED.reserved_for,
             table_id = EXCLUDED.table_id, status = EXCLUDED.status, notes = EXCLUDED.notes
           WHERE reservations.tenant_id = EXCLUDED.tenant_id AND reservations.outlet_id = EXCLUDED.outlet_id`,
          [
            id, device.tenantId, device.outletId,
            asStr(payload.guest_name, 'Guest'), asStr(payload.guest_phone),
            partySize, reservedFor, parseUuid(payload.table_id),
            asStr(payload.status, 'BOOKED'), asStr(payload.notes),
          ],
        );
        return;
      }

      case 'WAITLIST_UPSERT': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing waitlist id');
        const partySize = Math.min(100, Math.max(1, asInt(payload.party_size, 2)));
        const waitMins = Math.min(600, Math.max(0, asInt(payload.quoted_wait_minutes, 15)));
        await client.query(
          `INSERT INTO waitlist_entries
             (id, tenant_id, outlet_id, guest_name, guest_phone, party_size, quoted_wait_minutes, table_id, status, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (id) DO UPDATE SET
             guest_name = EXCLUDED.guest_name, guest_phone = EXCLUDED.guest_phone,
             party_size = EXCLUDED.party_size, quoted_wait_minutes = EXCLUDED.quoted_wait_minutes,
             table_id = EXCLUDED.table_id, status = EXCLUDED.status, notes = EXCLUDED.notes
           WHERE waitlist_entries.tenant_id = EXCLUDED.tenant_id AND waitlist_entries.outlet_id = EXCLUDED.outlet_id`,
          [
            id, device.tenantId, device.outletId,
            asStr(payload.guest_name, 'Guest'), asStr(payload.guest_phone),
            partySize, waitMins, parseUuid(payload.table_id),
            asStr(payload.status, 'WAITING'), asStr(payload.notes),
          ],
        );
        return;
      }

      case 'ORDER_SNAPSHOT': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing order id');
        const orderCreatedAt = parseTs(payload.created_at);
        await client.query(
          `INSERT INTO orders
             (id, tenant_id, outlet_id, station_id, order_number, order_channel_code, table_id, table_code,
              customer_id, guest_name, guest_phone, delivery_address, status, parent_order_id, merged_into_order_id,
              discount_minor, charges_minor, applied_charges, packing_waived, estimate_print_count, notes, created_by_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20,$21,$22,$23)
           ON CONFLICT (id) DO UPDATE SET
             table_id             = EXCLUDED.table_id,
             table_code           = EXCLUDED.table_code,
             customer_id          = EXCLUDED.customer_id,
             guest_name           = EXCLUDED.guest_name,
             guest_phone          = EXCLUDED.guest_phone,
             delivery_address     = EXCLUDED.delivery_address,
             status               = EXCLUDED.status,
             parent_order_id      = COALESCE(EXCLUDED.parent_order_id, orders.parent_order_id),
             merged_into_order_id = EXCLUDED.merged_into_order_id,
             discount_minor       = EXCLUDED.discount_minor,
             charges_minor        = EXCLUDED.charges_minor,
             applied_charges      = EXCLUDED.applied_charges,
             packing_waived       = EXCLUDED.packing_waived,
             estimate_print_count = GREATEST(orders.estimate_print_count, EXCLUDED.estimate_print_count),
             notes                = EXCLUDED.notes
           WHERE orders.tenant_id = EXCLUDED.tenant_id AND orders.outlet_id = EXCLUDED.outlet_id`,
          [
            id, device.tenantId, device.outletId, device.stationId,
            asStr(payload.order_number), asStr(payload.order_channel_code, 'DINE_IN'),
            parseUuid(payload.table_id), asOptStr(payload.table_code),
            parseUuid(payload.customer_id), asStr(payload.guest_name),
            asStr(payload.guest_phone), asStr(payload.delivery_address),
            asStr(payload.status, 'OPEN'),
            parseUuid(payload.parent_order_id), parseUuid(payload.merged_into_order_id),
            Math.max(0, asInt(payload.discount_minor, 0)),
            Math.max(0, asInt(payload.charges_minor, 0)),
            asJson(payload.applied_charges, []),
            asBool(payload.packing_waived, false),
            Math.max(0, asInt(payload.estimate_print_count, 0)),
            asStr(payload.notes), asStr(payload.created_by_name), orderCreatedAt,
          ],
        );

        if (Array.isArray(payload.items)) {
          for (const rawItem of payload.items) {
            if (!rawItem || typeof rawItem !== 'object') continue;
            const it = rawItem as Record<string, unknown>;
            const iid = parseUuid(it.id);
            if (!iid) continue;
            await client.query(
              `INSERT INTO order_items
                 (id, tenant_id, outlet_id, order_id, menu_item_id, menu_item_variation_id, variation_name,
                  item_name, category_name, dietary_type, kitchen_station, unit_price_minor,
                  packing_charge_minor, packing_charge_mode, quantity_thousandths,
                  tax_rate_bps, is_tax_inclusive, is_discountable, selected_modifiers, note,
                  is_complimentary, kitchen_status, void_reason, approved_by_name, kot_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20,$21,$22,$23,$24,$25)
               ON CONFLICT (id) DO UPDATE SET
                 order_id = EXCLUDED.order_id, variation_name = EXCLUDED.variation_name,
                 item_name = EXCLUDED.item_name, kitchen_station = EXCLUDED.kitchen_station,
                 unit_price_minor = EXCLUDED.unit_price_minor, packing_charge_minor = EXCLUDED.packing_charge_minor,
                 packing_charge_mode = EXCLUDED.packing_charge_mode, quantity_thousandths = EXCLUDED.quantity_thousandths,
                 tax_rate_bps = EXCLUDED.tax_rate_bps, is_tax_inclusive = EXCLUDED.is_tax_inclusive,
                 is_discountable = EXCLUDED.is_discountable, selected_modifiers = EXCLUDED.selected_modifiers,
                 note = EXCLUDED.note, is_complimentary = EXCLUDED.is_complimentary,
                 kitchen_status = EXCLUDED.kitchen_status, void_reason = EXCLUDED.void_reason,
                 approved_by_name = EXCLUDED.approved_by_name,
                 kot_id = COALESCE(EXCLUDED.kot_id, order_items.kot_id)
               WHERE order_items.tenant_id = EXCLUDED.tenant_id AND order_items.outlet_id = EXCLUDED.outlet_id`,
              [
                iid, device.tenantId, device.outletId, id,
                parseUuid(it.menu_item_id), parseUuid(it.menu_item_variation_id), asOptStr(it.variation_name),
                asStr(it.item_name), asStr(it.category_name), asStr(it.dietary_type, 'VEG'),
                asStr(it.kitchen_station, 'KITCHEN'), Math.max(0, asInt(it.unit_price_minor, 0)),
                Math.max(0, asInt(it.packing_charge_minor, 0)), asStr(it.packing_charge_mode, 'PER_ITEM'),
                Math.max(0, asInt(it.quantity_thousandths, 1000)), asInt(it.tax_rate_bps, 0),
                typeof it.is_tax_inclusive === 'boolean' ? it.is_tax_inclusive : null,
                asBool(it.is_discountable, true), asJson(it.selected_modifiers, []),
                asStr(it.note), asBool(it.is_complimentary, false),
                asStr(it.kitchen_status, 'PENDING'), asOptStr(it.void_reason),
                asOptStr(it.approved_by_name), parseUuid(it.kot_id),
              ],
            );
          }
        }
        return;
      }

      case 'KOT_RECORD': {
        const id = parseUuid(payload.id);
        const orderId = parseUuid(payload.order_id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing kot id');
        if (!orderId) throw new SyncApplyError('quarantine', 'Missing order_id');
        const kotNumber = asStr(payload.kot_number);
        if (!kotNumber.trim()) throw new SyncApplyError('quarantine', 'Missing kot_number');
        const stationCode = asStr(payload.station_code, 'KITCHEN').trim().toUpperCase() || 'KITCHEN';
        const itemsJson = Array.isArray(payload.items) ? JSON.stringify(payload.items) : null;
        const createdAt = parseTs(payload.created_at);
        await client.query(
          `INSERT INTO kitchen_order_tickets
             (id, tenant_id, outlet_id, order_id, kot_number, station_code, kot_type, kitchen_status, reprint_count, items, created_by_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10::jsonb, '[]'::jsonb),$11,$12)
           ON CONFLICT (id) DO UPDATE SET
             order_id = EXCLUDED.order_id,
             kitchen_status = EXCLUDED.kitchen_status,
             reprint_count = GREATEST(kitchen_order_tickets.reprint_count, EXCLUDED.reprint_count),
             items = CASE WHEN $10::jsonb IS NOT NULL AND jsonb_array_length($10::jsonb) > 0 THEN $10::jsonb ELSE kitchen_order_tickets.items END
           WHERE kitchen_order_tickets.tenant_id = EXCLUDED.tenant_id AND kitchen_order_tickets.outlet_id = EXCLUDED.outlet_id`,
          [
            id, device.tenantId, device.outletId, orderId, kotNumber, stationCode,
            asStr(payload.kot_type, 'NEW'), asStr(payload.kitchen_status, 'PENDING'),
            asInt(payload.reprint_count, 0), itemsJson, asStr(payload.created_by_name), createdAt,
          ],
        );
        return;
      }

      case 'INVOICE_RECORD': {
        const id = parseUuid(payload.id);
        const orderId = parseUuid(payload.order_id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing invoice id');
        if (!orderId) throw new SyncApplyError('quarantine', 'Missing order_id');
        const invoiceNumber = asStr(payload.invoice_number);
        if (!invoiceNumber.trim()) throw new SyncApplyError('quarantine', 'Missing invoice_number');
        const invoiceType = asStr(payload.invoice_type, 'BILL_OF_SUPPLY');
        const grandTotal = asOptInt(payload.grand_total_minor);
        if (grandTotal === null) {
          throw new SyncApplyError('quarantine', 'Partial INVOICE_RECORD missing grand_total_minor');
        }
        if (invoiceType !== 'CREDIT_NOTE' && grandTotal < 0) {
          throw new SyncApplyError('quarantine', 'Non-credit-note invoice grand_total_minor cannot be negative');
        }
        let buyerGstin: string | null = null;
        const rawGstin = asOptStr(payload.buyer_gstin)?.trim();
        if (rawGstin) {
          buyerGstin = validateGstin(rawGstin);
          if (!buyerGstin) {
            throw new SyncApplyError('quarantine', `Invalid buyer_gstin: ${rawGstin}`);
          }
        }
        const origPrintedAt =
          payload.original_printed_at !== undefined && payload.original_printed_at !== null
            ? parseTs(payload.original_printed_at)
            : null;
        const invCreatedAt = parseTs(payload.created_at);
        await client.query(
          `INSERT INTO invoices
             (id, tenant_id, outlet_id, order_id, invoice_number, invoice_type,
              subtotal_minor, discount_minor, charges_minor, charges_breakdown, tax_minor, round_off_minor, grand_total_minor,
              paid_minor, refunded_minor, tax_breakdown, line_items, status, tax_regime, seller_tax_snapshot,
              supply_type, buyer_gstin, customer_id, original_invoice_id, refund_reason, reprint_count, original_printed_at,
              created_by_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18,$19,$20::jsonb,$21,$22,$23,$24,$25,$26,$27,$28,$29)
           ON CONFLICT (id) DO UPDATE SET
             paid_minor          = GREATEST(invoices.paid_minor, EXCLUDED.paid_minor),
             refunded_minor      = GREATEST(invoices.refunded_minor, EXCLUDED.refunded_minor),
             status              = CASE
                                     WHEN invoices.status = 'CANCELLED' THEN 'CANCELLED'
                                     WHEN invoices.status = 'PAID' AND EXCLUDED.status IN ('UNPAID', 'OPEN') THEN 'PAID'
                                     ELSE EXCLUDED.status
                                   END,
             supply_type         = EXCLUDED.supply_type,
             buyer_gstin         = COALESCE(EXCLUDED.buyer_gstin, invoices.buyer_gstin),
             customer_id         = COALESCE(EXCLUDED.customer_id, invoices.customer_id),
             original_invoice_id = COALESCE(EXCLUDED.original_invoice_id, invoices.original_invoice_id),
             refund_reason       = COALESCE(EXCLUDED.refund_reason, invoices.refund_reason),
             reprint_count       = GREATEST(invoices.reprint_count, EXCLUDED.reprint_count),
             original_printed_at = COALESCE(invoices.original_printed_at, EXCLUDED.original_printed_at)
           WHERE invoices.tenant_id = EXCLUDED.tenant_id AND invoices.outlet_id = EXCLUDED.outlet_id`,
          [
            id, device.tenantId, device.outletId, orderId, invoiceNumber, invoiceType,
            asInt(payload.subtotal_minor, 0), asInt(payload.discount_minor, 0),
            asInt(payload.charges_minor, 0), asJson(payload.charges_breakdown, []),
            asInt(payload.tax_minor, 0), asInt(payload.round_off_minor, 0), grandTotal,
            asInt(payload.paid_minor, 0), asInt(payload.refunded_minor, 0),
            asJson(payload.tax_breakdown, []), asJson(payload.line_items, []),
            asStr(payload.status, 'UNPAID'), asStr(payload.tax_regime, 'GST'),
            asJson(payload.seller_tax_snapshot, {}), asStr(payload.supply_type, 'B2C'),
            buyerGstin, parseUuid(payload.customer_id), parseUuid(payload.original_invoice_id),
            asOptStr(payload.refund_reason), asInt(payload.reprint_count, 0),
            origPrintedAt, asStr(payload.created_by_name), invCreatedAt,
          ],
        );
        return;
      }

      case 'PAYMENT_RECORD': {
        const id = parseUuid(payload.id);
        const invoiceId = parseUuid(payload.invoice_id);
        const orderId = parseUuid(payload.order_id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing payment id');
        if (!invoiceId) throw new SyncApplyError('quarantine', 'Missing invoice_id');
        if (!orderId) throw new SyncApplyError('quarantine', 'Missing order_id');
        const createdAt = parseTs(payload.created_at);
        await client.query(
          `INSERT INTO payments
             (id, tenant_id, outlet_id, invoice_id, order_id, payment_type, tender_type, amount_minor,
              tendered_minor, tip_minor, psp_ref, customer_id, created_by_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
           ON CONFLICT (id) DO UPDATE SET
             tender_type = EXCLUDED.tender_type,
             psp_ref     = COALESCE(EXCLUDED.psp_ref, payments.psp_ref)
           WHERE payments.tenant_id = EXCLUDED.tenant_id AND payments.outlet_id = EXCLUDED.outlet_id`,
          [
            id, device.tenantId, device.outletId, invoiceId, orderId,
            asStr(payload.payment_type, 'PAYMENT'), asStr(payload.tender_type, 'CASH'),
            Math.max(0, asInt(payload.amount_minor, 0)),
            asOptInt(payload.tendered_minor), Math.max(0, asInt(payload.tip_minor, 0)),
            asOptStr(payload.psp_ref), parseUuid(payload.customer_id),
            asStr(payload.created_by_name), createdAt,
          ],
        );
        return;
      }

      case 'AUDIT_LOG': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing audit id');
        const createdAt = parseTs(payload.created_at);
        await client.query(
          `INSERT INTO pos_audit_logs
             (id, tenant_id, outlet_id, station_id, action, entity_type, entity_id,
              actor_name, approved_by_name, reason, metadata, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
           ON CONFLICT (id) DO NOTHING`,
          [
            id, device.tenantId, device.outletId, device.stationId,
            asStr(payload.action, 'EVENT'), asStr(payload.entity_type, 'order'),
            parseUuid(payload.entity_id), asStr(payload.actor_name),
            asOptStr(payload.approved_by_name), asStr(payload.reason),
            asJson(payload.metadata, {}), createdAt,
          ],
        );
        return;
      }

      case 'SHIFT_RECORD': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing shift id');
        const openedAt = parseTs(payload.opened_at);
        const closedAt =
          payload.closed_at !== undefined && payload.closed_at !== null
            ? parseTs(payload.closed_at)
            : null;
        await client.query(
          `INSERT INTO cash_shifts
             (id, tenant_id, outlet_id, station_id, opened_by_name, closed_by_name,
              opening_cash_minor, cash_events, expected_cash_minor, counted_cash_minor,
              variance_minor, status, opened_at, closed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14)
           ON CONFLICT (id) DO UPDATE SET
             closed_by_name = EXCLUDED.closed_by_name, cash_events = EXCLUDED.cash_events,
             expected_cash_minor = EXCLUDED.expected_cash_minor, counted_cash_minor = EXCLUDED.counted_cash_minor,
             variance_minor = EXCLUDED.variance_minor, status = EXCLUDED.status, closed_at = EXCLUDED.closed_at
           WHERE cash_shifts.tenant_id = EXCLUDED.tenant_id AND cash_shifts.outlet_id = EXCLUDED.outlet_id`,
          [
            id, device.tenantId, device.outletId, device.stationId,
            asStr(payload.opened_by_name), asOptStr(payload.closed_by_name),
            Math.max(0, asInt(payload.opening_cash_minor, 0)),
            asJson(payload.cash_events, []),
            asOptInt(payload.expected_cash_minor), asOptInt(payload.counted_cash_minor),
            asOptInt(payload.variance_minor), asStr(payload.status, 'OPEN'),
            openedAt, closedAt,
          ],
        );
        return;
      }

      case 'DAY_END_REPORT': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing day_end id');
        const bdate = asStr(payload.business_date).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(bdate)) {
          throw new SyncApplyError('quarantine', `Invalid business_date '${bdate}' (expected YYYY-MM-DD)`);
        }
        const createdAt = parseTs(payload.created_at);
        await client.query(
          `INSERT INTO day_end_reports
             (id, tenant_id, outlet_id, station_id, business_date, bill_count, bill_seq_min,
              bill_seq_max, grand_total_sum_minor, tax_total_minor, discount_total_minor,
              tender_breakdown, cash_denominations, expected_cash_minor, counted_cash_minor,
              variance_minor, closed_by_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16,$17,$18)
           ON CONFLICT (id) DO NOTHING`,
          [
            id, device.tenantId, device.outletId, device.stationId, bdate,
            asInt(payload.bill_count, 0), asOptStr(payload.bill_seq_min), asOptStr(payload.bill_seq_max),
            asInt(payload.grand_total_sum_minor, 0), asInt(payload.tax_total_minor, 0),
            asInt(payload.discount_total_minor, 0),
            asJson(payload.tender_breakdown, {}), asJson(payload.cash_denominations, {}),
            asInt(payload.expected_cash_minor, 0), asInt(payload.counted_cash_minor, 0),
            asInt(payload.variance_minor, 0), asStr(payload.closed_by_name), createdAt,
          ],
        );
        return;
      }

      case 'STOCK_LEDGER_ENTRY': {
        const id = parseUuid(payload.id);
        const itemId = parseUuid(payload.inventory_item_id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing stock ledger id');
        if (!itemId) throw new SyncApplyError('quarantine', 'Missing inventory_item_id');
        const baseDelta = asOptInt(payload.base_delta_th);
        if (baseDelta === null) throw new SyncApplyError('quarantine', 'Missing base_delta_th');
        const rawKey = asStr(payload.idempotency_key);
        const finalKey = rawKey || id;
        const mvType = asStr(payload.movement_type, 'SALE_DEPLETION');
        const createdAt = parseTs(payload.created_at);

        const ins = await client.query<{ id: string }>(
          `INSERT INTO stock_ledger
             (id, tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type,
              unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor,
              reference_type, reference_id, notes, actor_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
           ON CONFLICT (outlet_id, idempotency_key) DO NOTHING
           RETURNING id`,
          [
            id, device.tenantId, device.outletId, finalKey, itemId, mvType,
            asStr(payload.unit_code, 'g'), asInt(payload.input_qty_th, baseDelta), baseDelta,
            asInt(payload.unit_cost_mp, 0), asInt(payload.total_cost_minor, 0),
            asStr(payload.reference_type, 'INVOICE'), parseUuid(payload.reference_id),
            asStr(payload.notes), asStr(payload.actor_name), createdAt,
          ],
        );

        if (ins.rows.length > 0 && baseDelta !== 0) {
          const upd = await client.query<{ current_stock_th: string }>(
            `UPDATE inventory_items
             SET current_stock_th = current_stock_th + $2, version = version + 1
             WHERE id = $1 AND outlet_id = $3
             RETURNING current_stock_th::text AS current_stock_th`,
            [itemId, baseDelta, device.outletId],
          );
          if (baseDelta < 0 && (mvType === 'SALE_DEPLETION' || mvType === 'WASTAGE')) {
            await consumeFefoBatchesTx(client, device.outletId, itemId, Math.abs(baseDelta), null);
          } else if (baseDelta > 0 && mvType === 'REFUND_RESTOCK') {
            await restoreBatchQtyTx(client, device.outletId, itemId, null, baseDelta);
          }

          if (upd.rows[0]) {
            const ns = Number(upd.rows[0].current_stock_th);
            if (ns <= 0) {
              const sRes = await client.query<{ auto_unavailable_on_zero_stock: boolean }>(
                'SELECT auto_unavailable_on_zero_stock FROM outlet_settings WHERE outlet_id = $1',
                [device.outletId],
              );
              if (sRes.rows[0]?.auto_unavailable_on_zero_stock) {
                await client.query(
                  'UPDATE inventory_items SET auto_disabled_by_stock = TRUE WHERE id = $1 AND outlet_id = $2',
                  [itemId, device.outletId],
                );
                await client.query(
                  `UPDATE menu_items SET is_available = FALSE, version = version + 1
                   WHERE outlet_id = $1 AND direct_inventory_item_id = $2 AND is_available = TRUE`,
                  [device.outletId, itemId],
                );
              }
            } else if (baseDelta > 0) {
              await autoRestoreDishesForItemTx(client, device.outletId, itemId, ns);
            }
          }

          await client.query(
            'UPDATE outlet_sync_cursors SET inventory_version = inventory_version + 1 WHERE outlet_id = $1',
            [device.outletId],
          );
        }
        return;
      }

      case 'WASTAGE_LOG': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing wastage id');
        const inputQty = Math.max(1, asInt(payload.input_qty_th, 1000));
        const baseQty = Math.max(1, asInt(payload.base_qty_th, inputQty));
        const createdAt = parseTs(payload.created_at);
        await client.query(
          `INSERT INTO wastage_logs
             (id, tenant_id, outlet_id, inventory_item_id, menu_item_id, unit_code, input_qty_th, base_qty_th,
              reason, cost_minor, notes, actor_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON CONFLICT (id) DO NOTHING`,
          [
            id, device.tenantId, device.outletId,
            parseUuid(payload.inventory_item_id), parseUuid(payload.menu_item_id),
            asStr(payload.unit_code, 'g'), inputQty, baseQty,
            asStr(payload.reason, 'OTHER'), Math.max(0, asInt(payload.cost_minor, 0)),
            asStr(payload.notes), asStr(payload.actor_name), createdAt,
          ],
        );
        return;
      }

      default:
        throw new SyncApplyError('deferred', `Unsupported sync event_type: ${eventType}`);
    }
  } catch (err) {
    if (err instanceof SyncApplyError) throw err;
    if (err instanceof Error && !('code' in err)) {
      throw new SyncApplyError('quarantine', err.message);
    }
    throw mapPgSyncError(eventType, err);
  }
}

export async function processSyncPushBatch(
  client: PoolClient,
  device: StationAuth,
  events: SyncOutboxEvent[],
  clientApp: string | null,
  protocolVersion: number,
): Promise<{ results: SyncEventResult[]; inventoryTouched: boolean }> {
  const results: SyncEventResult[] = [];
  let inventoryTouched = false;

  for (const ev of events) {
    if (!ev || !parseUuid(ev.event_id) || typeof ev.event_type !== 'string' || !ev.event_type.trim()) {
      results.push({
        event_id: typeof ev?.event_id === 'string' ? ev.event_id : '',
        status: 'QUARANTINED',
        error: 'Malformed event envelope: valid UUID event_id and non-empty event_type are required.',
      });
      continue;
    }
    const eventVersion = typeof ev.event_version === 'number' ? ev.event_version : 1;

    const alreadyRes = await client.query<{
      status: string;
      error_message: string | null;
      tenant_id: string;
      outlet_id: string;
    }>(
      'SELECT status, error_message, tenant_id, outlet_id FROM sync_event_receipts WHERE client_event_id = $1',
      [ev.event_id],
    );
    const prev = alreadyRes.rows[0];
    if (prev) {
      if (prev.tenant_id !== device.tenantId || prev.outlet_id !== device.outletId) {
        results.push({
          event_id: ev.event_id,
          status: 'QUARANTINED',
          error: 'Event ID collides with an event from another outlet.',
        });
        continue;
      }
      if (prev.status === 'DEAD_LETTER') {
        results.push({
          event_id: ev.event_id,
          status: 'QUARANTINED',
          error: prev.error_message ?? undefined,
        });
      } else {
        results.push({ event_id: ev.event_id, status: 'DUPLICATE' });
      }
      continue;
    }

    if (eventVersion > 1) {
      results.push({
        event_id: ev.event_id,
        status: 'DEFERRED',
        error: `Event version ${eventVersion} for ${ev.event_type} requires a newer backend`,
      });
      continue;
    }

    await client.query('SAVEPOINT sp_sync_event');
    try {
      await applyEvent(client, device, ev.event_type, ev.payload ?? {});
      if (ev.event_type === 'STOCK_LEDGER_ENTRY') inventoryTouched = true;
      await client.query('RELEASE SAVEPOINT sp_sync_event');
      await client.query(
        `INSERT INTO sync_event_receipts
           (client_event_id, tenant_id, outlet_id, station_id, event_type, status,
            event_version, app_version, protocol_version, updated_at)
         VALUES ($1,$2,$3,$4,$5,'ACK',$6,$7,$8,now())`,
        [
          ev.event_id, device.tenantId, device.outletId, device.stationId,
          ev.event_type, eventVersion, clientApp, protocolVersion,
        ],
      );
      results.push({ event_id: ev.event_id, status: 'ACK' });
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT sp_sync_event');
      await client.query('RELEASE SAVEPOINT sp_sync_event');
      if (err instanceof SyncApplyError && err.kind === 'deferred') {
        results.push({ event_id: ev.event_id, status: 'DEFERRED', error: err.message });
      } else {
        const msg = err instanceof Error ? err.message : 'Unknown sync error';
        await client.query(
          `INSERT INTO sync_event_receipts
             (client_event_id, tenant_id, outlet_id, station_id, event_type, status,
              error_message, payload, event_version, app_version, protocol_version, updated_at)
           VALUES ($1,$2,$3,$4,$5,'DEAD_LETTER',$6,$7::jsonb,$8,$9,$10,now())`,
          [
            ev.event_id, device.tenantId, device.outletId, device.stationId,
            ev.event_type, msg, JSON.stringify(ev.payload ?? {}),
            eventVersion, clientApp, protocolVersion,
          ],
        );
        results.push({ event_id: ev.event_id, status: 'QUARANTINED', error: msg });
      }
    }
  }

  return { results, inventoryTouched };
}
