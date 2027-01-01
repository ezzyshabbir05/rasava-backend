import { and, eq, sql } from 'drizzle-orm';
import type { DbTx } from '../../db/index.ts';
import {
  cashShifts,
  customerLedgerEntries,
  customers,
  dayEndReports,
  inventoryItems,
  invoices,
  kitchenOrderTickets,
  menuItems,
  orderItems,
  orders,
  outletSettings,
  outletSyncCursors,
  payments,
  posAuditLogs,
  reservations,
  stockAreaBalances,
  stockLedger,
  syncEventReceipts,
  waitlistEntries,
  wastageLogs,
} from '../../db/schema/index.ts';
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

function asObj(val: unknown, fallback: unknown): unknown {
  return val !== undefined && val !== null ? val : fallback;
}

class SyncApplyError extends Error {
  kind: 'deferred' | 'quarantine';
  constructor(kind: 'deferred' | 'quarantine', message: string) {
    super(message);
    this.kind = kind;
  }
}

function getPgErrorCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  if (typeof e?.code === 'string' && e.code) return e.code;
  if (typeof e?.cause?.code === 'string' && e.cause.code) return e.cause.code;
  return undefined;
}

function mapPgSyncError(ctx: string, err: unknown): SyncApplyError {
  const pgErr = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = getPgErrorCode(err);
  console.error(`[pos-sync] event failed (${ctx}, code=${code ?? 'none'}):`, pgErr?.cause?.message ?? pgErr?.message ?? err);
  if (code === '23505') return new SyncApplyError('quarantine', `${ctx}: duplicate record`);
  if (code === '23503') return new SyncApplyError('deferred', `${ctx}: referenced record missing`);
  if (code === '23514') return new SyncApplyError('quarantine', `${ctx}: invalid value`);
  if (code === '22001' || code === '22003' || code === '22P02') {
    return new SyncApplyError('quarantine', `${ctx}: malformed field value`);
  }
  return new SyncApplyError('deferred', `${ctx}: database error`);
}

async function applyEvent(
  tx: DbTx,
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
        await tx
          .insert(customers)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            displayName,
            phone: asStr(payload.phone),
            email: asOptStr(payload.email),
            gstin: asOptStr(payload.gstin),
            creditLimitMinor: Math.max(0, asInt(payload.credit_limit_minor, 0)),
            creditBalanceMinor: asInt(payload.credit_balance_minor, 0),
            isCreditAllowed: asBool(payload.is_credit_allowed, false),
            isBlocked: asBool(payload.is_blocked, false),
            notes: asStr(payload.notes),
          })
          .onConflictDoUpdate({
            target: customers.id,
            set: {
              displayName: sql`EXCLUDED.display_name`,
              phone: sql`EXCLUDED.phone`,
              email: sql`EXCLUDED.email`,
              gstin: sql`EXCLUDED.gstin`,
              creditLimitMinor: sql`EXCLUDED.credit_limit_minor`,
              isCreditAllowed: sql`EXCLUDED.is_credit_allowed`,
              isBlocked: sql`EXCLUDED.is_blocked`,
              notes: sql`EXCLUDED.notes`,
            },
            setWhere: and(
              eq(customers.tenantId, device.tenantId),
              eq(customers.outletId, device.outletId),
            ),
          });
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
        if ((entryType === 'DEBIT_SALE' || entryType === 'CREDIT_PAYMENT') && amountMinor <= 0) {
          throw new SyncApplyError('quarantine', `${entryType} amount_minor must be positive`);
        }
        const createdAt = parseTs(payload.created_at);
        const inserted = await tx
          .insert(customerLedgerEntries)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            customerId,
            entryType,
            amountMinor,
            referenceId: parseUuid(payload.reference_id),
            notes: asStr(payload.notes),
            createdByName: asStr(payload.created_by_name),
            createdAt,
          })
          .onConflictDoNothing({ target: customerLedgerEntries.id })
          .returning({ id: customerLedgerEntries.id });

        const delta = ledgerBalanceDelta(entryType, amountMinor);
        if (inserted.length > 0 && delta !== 0) {
          const updated = await tx
            .update(customers)
            .set({ creditBalanceMinor: sql`${customers.creditBalanceMinor} + ${delta}` })
            .where(
              and(
                eq(customers.id, customerId),
                eq(customers.tenantId, device.tenantId),
                eq(customers.outletId, device.outletId),
              ),
            )
            .returning({ id: customers.id });
          if (updated.length !== 1) {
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
        await tx
          .insert(reservations)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            guestName: asStr(payload.guest_name, 'Guest'),
            guestPhone: asStr(payload.guest_phone),
            partySize,
            reservedFor,
            tableId: parseUuid(payload.table_id),
            status: asStr(payload.status, 'BOOKED'),
            notes: asStr(payload.notes),
          })
          .onConflictDoUpdate({
            target: reservations.id,
            set: {
              guestName: sql`EXCLUDED.guest_name`,
              guestPhone: sql`EXCLUDED.guest_phone`,
              partySize: sql`EXCLUDED.party_size`,
              reservedFor: sql`EXCLUDED.reserved_for`,
              tableId: sql`EXCLUDED.table_id`,
              status: sql`EXCLUDED.status`,
              notes: sql`EXCLUDED.notes`,
            },
            setWhere: and(
              eq(reservations.tenantId, device.tenantId),
              eq(reservations.outletId, device.outletId),
            ),
          });
        return;
      }

      case 'WAITLIST_UPSERT': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing waitlist id');
        const partySize = Math.min(100, Math.max(1, asInt(payload.party_size, 2)));
        const waitMins = Math.min(600, Math.max(0, asInt(payload.quoted_wait_minutes, 15)));
        await tx
          .insert(waitlistEntries)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            guestName: asStr(payload.guest_name, 'Guest'),
            guestPhone: asStr(payload.guest_phone),
            partySize,
            quotedWaitMinutes: waitMins,
            tableId: parseUuid(payload.table_id),
            status: asStr(payload.status, 'WAITING'),
            notes: asStr(payload.notes),
          })
          .onConflictDoUpdate({
            target: waitlistEntries.id,
            set: {
              guestName: sql`EXCLUDED.guest_name`,
              guestPhone: sql`EXCLUDED.guest_phone`,
              partySize: sql`EXCLUDED.party_size`,
              quotedWaitMinutes: sql`EXCLUDED.quoted_wait_minutes`,
              tableId: sql`EXCLUDED.table_id`,
              status: sql`EXCLUDED.status`,
              notes: sql`EXCLUDED.notes`,
            },
            setWhere: and(
              eq(waitlistEntries.tenantId, device.tenantId),
              eq(waitlistEntries.outletId, device.outletId),
            ),
          });
        return;
      }

      case 'ORDER_SNAPSHOT': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing order id');
        const orderCreatedAt = parseTs(payload.created_at);
        await tx
          .insert(orders)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            stationId: device.stationId,
            orderNumber: asStr(payload.order_number),
            tokenNumber: asOptStr(payload.token_number),
            tokenDate: asOptStr(payload.token_date),
            tabLabel: asOptStr(payload.tab_label),
            guestCount: asOptInt(payload.guest_count),
            scheduledFor:
              payload.scheduled_for !== undefined && payload.scheduled_for !== null
                ? parseTs(payload.scheduled_for)
                : null,
            depositMinor: Math.max(0, asInt(payload.deposit_minor, 0)),
            virtualBrandId: parseUuid(payload.virtual_brand_id),
            advanceNotes: asStr(payload.advance_notes),
            advanceStatus: ['NONE', 'BOOKED', 'READY_FOR_PICKUP', 'FULFILLED', 'CANCELLED'].includes(
              asStr(payload.advance_status, 'NONE'),
            )
              ? asStr(payload.advance_status, 'NONE')
              : 'NONE',
            orderChannelCode: asStr(payload.order_channel_code, 'DINE_IN').trim().toUpperCase() || 'DINE_IN',
            tableId: parseUuid(payload.table_id),
            tableCode: asOptStr(payload.table_code),
            customerId: parseUuid(payload.customer_id),
            guestName: asStr(payload.guest_name),
            guestPhone: asStr(payload.guest_phone),
            deliveryAddress: asStr(payload.delivery_address),
            status: asStr(payload.status, 'OPEN'),
            parentOrderId: parseUuid(payload.parent_order_id),
            mergedIntoOrderId: parseUuid(payload.merged_into_order_id),
            discountMinor: Math.max(0, asInt(payload.discount_minor, 0)),
            chargesMinor: Math.max(0, asInt(payload.charges_minor, 0)),
            appliedCharges: asObj(payload.applied_charges, []),
            packingWaived: asBool(payload.packing_waived, false),
            estimatePrintCount: Math.max(0, asInt(payload.estimate_print_count, 0)),
            notes: asStr(payload.notes),
            createdByName: asStr(payload.created_by_name),
            createdAt: orderCreatedAt,
          })
          .onConflictDoUpdate({
            target: orders.id,
            set: {
              tableId: sql`EXCLUDED.table_id`,
              tableCode: sql`EXCLUDED.table_code`,
              tokenNumber: sql`COALESCE(EXCLUDED.token_number, ${orders.tokenNumber})`,
              tokenDate: sql`COALESCE(EXCLUDED.token_date, ${orders.tokenDate})`,
              tabLabel: sql`EXCLUDED.tab_label`,
              guestCount: sql`EXCLUDED.guest_count`,
              scheduledFor: sql`EXCLUDED.scheduled_for`,
              depositMinor: sql`EXCLUDED.deposit_minor`,
              virtualBrandId: sql`EXCLUDED.virtual_brand_id`,
              advanceNotes: sql`EXCLUDED.advance_notes`,
              advanceStatus: sql`EXCLUDED.advance_status`,
              customerId: sql`EXCLUDED.customer_id`,
              guestName: sql`EXCLUDED.guest_name`,
              guestPhone: sql`EXCLUDED.guest_phone`,
              deliveryAddress: sql`EXCLUDED.delivery_address`,
              status: sql`EXCLUDED.status`,
              parentOrderId: sql`COALESCE(EXCLUDED.parent_order_id, ${orders.parentOrderId})`,
              mergedIntoOrderId: sql`EXCLUDED.merged_into_order_id`,
              discountMinor: sql`EXCLUDED.discount_minor`,
              chargesMinor: sql`EXCLUDED.charges_minor`,
              appliedCharges: sql`EXCLUDED.applied_charges`,
              packingWaived: sql`EXCLUDED.packing_waived`,
              estimatePrintCount: sql`GREATEST(${orders.estimatePrintCount}, EXCLUDED.estimate_print_count)`,
              notes: sql`EXCLUDED.notes`,
            },
            setWhere: and(
              eq(orders.tenantId, device.tenantId),
              eq(orders.outletId, device.outletId),
            ),
          });

        if (Array.isArray(payload.items)) {
          for (const rawItem of payload.items) {
            if (!rawItem || typeof rawItem !== 'object') continue;
            const it = rawItem as Record<string, unknown>;
            const iid = parseUuid(it.id);
            if (!iid) continue;
            await tx
              .insert(orderItems)
              .values({
                id: iid,
                tenantId: device.tenantId,
                outletId: device.outletId,
                orderId: id,
                menuItemId: parseUuid(it.menu_item_id),
                menuItemVariationId: parseUuid(it.menu_item_variation_id),
                variationName: asOptStr(it.variation_name),
                itemName: asStr(it.item_name),
                categoryName: asStr(it.category_name),
                dietaryType: asStr(it.dietary_type, 'VEG'),
                kitchenStation: asStr(it.kitchen_station, 'KITCHEN'),
                unitPriceMinor: Math.max(0, asInt(it.unit_price_minor, 0)),
                packingChargeMinor: Math.max(0, asInt(it.packing_charge_minor, 0)),
                packingChargeMode: asStr(it.packing_charge_mode, 'PER_ITEM'),
                quantityThousandths: Math.max(0, asInt(it.quantity_thousandths, 1000)),
                taxRateBps: asInt(it.tax_rate_bps, 0),
                isTaxInclusive: typeof it.is_tax_inclusive === 'boolean' ? it.is_tax_inclusive : null,
                isDiscountable: asBool(it.is_discountable, true),
                selectedModifiers: asObj(it.selected_modifiers, []),
                note: asStr(it.note),
                isComplimentary: asBool(it.is_complimentary, false),
                kitchenStatus: asStr(it.kitchen_status, 'PENDING'),
                courseCode: asOptStr(it.course_code),
                fireStatus: asStr(it.fire_status, 'IMMEDIATE'),
                seatNumber: asOptInt(it.seat_number),
                voidReason: asOptStr(it.void_reason),
                approvedByName: asOptStr(it.approved_by_name),
                kotId: parseUuid(it.kot_id),
              })
              .onConflictDoUpdate({
                target: orderItems.id,
                set: {
                  orderId: sql`EXCLUDED.order_id`,
                  variationName: sql`EXCLUDED.variation_name`,
                  itemName: sql`EXCLUDED.item_name`,
                  kitchenStation: sql`EXCLUDED.kitchen_station`,
                  unitPriceMinor: sql`EXCLUDED.unit_price_minor`,
                  packingChargeMinor: sql`EXCLUDED.packing_charge_minor`,
                  packingChargeMode: sql`EXCLUDED.packing_charge_mode`,
                  quantityThousandths: sql`EXCLUDED.quantity_thousandths`,
                  taxRateBps: sql`EXCLUDED.tax_rate_bps`,
                  isTaxInclusive: sql`EXCLUDED.is_tax_inclusive`,
                  isDiscountable: sql`EXCLUDED.is_discountable`,
                  selectedModifiers: sql`EXCLUDED.selected_modifiers`,
                  note: sql`EXCLUDED.note`,
                  isComplimentary: sql`EXCLUDED.is_complimentary`,
                  kitchenStatus: sql`EXCLUDED.kitchen_status`,
                  courseCode: sql`EXCLUDED.course_code`,
                  fireStatus: sql`EXCLUDED.fire_status`,
                  seatNumber: sql`EXCLUDED.seat_number`,
                  voidReason: sql`EXCLUDED.void_reason`,
                  approvedByName: sql`EXCLUDED.approved_by_name`,
                  kotId: sql`COALESCE(EXCLUDED.kot_id, ${orderItems.kotId})`,
                },
                setWhere: and(
                  eq(orderItems.tenantId, device.tenantId),
                  eq(orderItems.outletId, device.outletId),
                ),
              });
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
        const itemsVal = Array.isArray(payload.items) ? payload.items : [];
        const createdAt = parseTs(payload.created_at);
        await tx
          .insert(kitchenOrderTickets)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            orderId,
            kotNumber,
            stationCode,
            kotType: asStr(payload.kot_type, 'NEW'),
            kitchenStatus: asStr(payload.kitchen_status, 'PENDING'),
            reprintCount: asInt(payload.reprint_count, 0),
            items: itemsVal,
            createdByName: asStr(payload.created_by_name),
            createdAt,
          })
          .onConflictDoUpdate({
            target: kitchenOrderTickets.id,
            set: {
              orderId: sql`EXCLUDED.order_id`,
              kitchenStatus: sql`EXCLUDED.kitchen_status`,
              reprintCount: sql`GREATEST(${kitchenOrderTickets.reprintCount}, EXCLUDED.reprint_count)`,
              items:
                itemsVal.length > 0
                  ? itemsVal
                  : sql`${kitchenOrderTickets.items}`,
            },
            setWhere: and(
              eq(kitchenOrderTickets.tenantId, device.tenantId),
              eq(kitchenOrderTickets.outletId, device.outletId),
            ),
          });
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
        if (grandTotal < 0) {
          throw new SyncApplyError('quarantine', 'Invoice grand_total_minor cannot be negative');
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
        await tx
          .insert(invoices)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            orderId,
            invoiceNumber,
            invoiceType,
            subtotalMinor: asInt(payload.subtotal_minor, 0),
            discountMinor: asInt(payload.discount_minor, 0),
            chargesMinor: asInt(payload.charges_minor, 0),
            chargesBreakdown: asObj(payload.charges_breakdown, []),
            taxMinor: asInt(payload.tax_minor, 0),
            roundOffMinor: asInt(payload.round_off_minor, 0),
            grandTotalMinor: grandTotal,
            paidMinor: asInt(payload.paid_minor, 0),
            refundedMinor: asInt(payload.refunded_minor, 0),
            taxBreakdown: asObj(payload.tax_breakdown, []),
            lineItems: asObj(payload.line_items, []),
            status: asStr(payload.status, 'UNPAID'),
            taxRegime: asStr(payload.tax_regime, 'GST'),
            sellerTaxSnapshot: asObj(payload.seller_tax_snapshot, {}),
            supplyType: asStr(payload.supply_type, 'B2C'),
            buyerGstin,
            customerId: parseUuid(payload.customer_id),
            originalInvoiceId: parseUuid(payload.original_invoice_id),
            refundReason: asOptStr(payload.refund_reason),
            reprintCount: asInt(payload.reprint_count, 0),
            originalPrintedAt: origPrintedAt,
            zReportId: parseUuid(payload.z_report_id),
            createdByName: asStr(payload.created_by_name),
            createdAt: invCreatedAt,
          })
          .onConflictDoUpdate({
            target: invoices.id,
            set: {
              paidMinor: sql`GREATEST(${invoices.paidMinor}, EXCLUDED.paid_minor)`,
              refundedMinor: sql`GREATEST(${invoices.refundedMinor}, EXCLUDED.refunded_minor)`,
              status: sql`CASE
                WHEN ${invoices.status} = 'CANCELLED' THEN 'CANCELLED'
                WHEN ${invoices.status} = 'REFUNDED' THEN 'REFUNDED'
                WHEN ${invoices.status} = 'PAID' AND EXCLUDED.status IN ('UNPAID', 'OPEN', 'PARTIAL') THEN 'PAID'
                ELSE EXCLUDED.status
              END`,
              supplyType: sql`EXCLUDED.supply_type`,
              buyerGstin: sql`COALESCE(EXCLUDED.buyer_gstin, ${invoices.buyerGstin})`,
              customerId: sql`COALESCE(EXCLUDED.customer_id, ${invoices.customerId})`,
              originalInvoiceId: sql`COALESCE(EXCLUDED.original_invoice_id, ${invoices.originalInvoiceId})`,
              refundReason: sql`COALESCE(EXCLUDED.refund_reason, ${invoices.refundReason})`,
              reprintCount: sql`GREATEST(${invoices.reprintCount}, EXCLUDED.reprint_count)`,
              originalPrintedAt: sql`COALESCE(${invoices.originalPrintedAt}, EXCLUDED.original_printed_at)`,
              zReportId: sql`COALESCE(${invoices.zReportId}, EXCLUDED.z_report_id)`,
            },
            setWhere: and(
              eq(invoices.tenantId, device.tenantId),
              eq(invoices.outletId, device.outletId),
            ),
          });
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
        await tx
          .insert(payments)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            invoiceId,
            orderId,
            paymentType: asStr(payload.payment_type, 'PAYMENT'),
            tenderType: asStr(payload.tender_type, 'CASH').trim().toUpperCase() || 'CASH',
            amountMinor: Math.max(0, asInt(payload.amount_minor, 0)),
            tenderedMinor: asOptInt(payload.tendered_minor),
            tipMinor: Math.max(0, asInt(payload.tip_minor, 0)),
            pspRef: asOptStr(payload.psp_ref),
            customerId: parseUuid(payload.customer_id),
            createdByName: asStr(payload.created_by_name),
            createdAt,
          })
          .onConflictDoUpdate({
            target: payments.id,
            set: {
              tenderType: sql`EXCLUDED.tender_type`,
              pspRef: sql`COALESCE(EXCLUDED.psp_ref, ${payments.pspRef})`,
            },
            setWhere: and(
              eq(payments.tenantId, device.tenantId),
              eq(payments.outletId, device.outletId),
            ),
          });
        return;
      }

      case 'AUDIT_LOG': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing audit id');
        const createdAt = parseTs(payload.created_at);
        await tx
          .insert(posAuditLogs)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            stationId: device.stationId,
            action: asStr(payload.action, 'EVENT'),
            entityType: asStr(payload.entity_type, 'order'),
            entityId: parseUuid(payload.entity_id),
            actorName: asStr(payload.actor_name),
            approvedByName: asOptStr(payload.approved_by_name),
            reason: asStr(payload.reason),
            metadata: asObj(payload.metadata, {}),
            createdAt,
          })
          .onConflictDoNothing({ target: posAuditLogs.id });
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
        await tx
          .insert(cashShifts)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            stationId: device.stationId,
            openedByName: asStr(payload.opened_by_name),
            closedByName: asOptStr(payload.closed_by_name),
            openingCashMinor: Math.max(0, asInt(payload.opening_cash_minor, 0)),
            cashEvents: asObj(payload.cash_events, []),
            expectedCashMinor: asOptInt(payload.expected_cash_minor),
            countedCashMinor: asOptInt(payload.counted_cash_minor),
            varianceMinor: asOptInt(payload.variance_minor),
            status: asStr(payload.status, 'OPEN'),
            openedAt,
            closedAt,
          })
          .onConflictDoUpdate({
            target: cashShifts.id,
            set: {
              closedByName: sql`EXCLUDED.closed_by_name`,
              cashEvents: sql`EXCLUDED.cash_events`,
              expectedCashMinor: sql`EXCLUDED.expected_cash_minor`,
              countedCashMinor: sql`EXCLUDED.counted_cash_minor`,
              varianceMinor: sql`EXCLUDED.variance_minor`,
              status: sql`EXCLUDED.status`,
              closedAt: sql`EXCLUDED.closed_at`,
            },
            setWhere: and(
              eq(cashShifts.tenantId, device.tenantId),
              eq(cashShifts.outletId, device.outletId),
            ),
          });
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
        await tx
          .insert(dayEndReports)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            stationId: device.stationId,
            businessDate: bdate,
            billCount: asInt(payload.bill_count, 0),
            billSeqMin: asOptStr(payload.bill_seq_min),
            billSeqMax: asOptStr(payload.bill_seq_max),
            grandTotalSumMinor: asInt(payload.grand_total_sum_minor, 0),
            taxTotalMinor: asInt(payload.tax_total_minor, 0),
            discountTotalMinor: asInt(payload.discount_total_minor, 0),
            tenderBreakdown: asObj(payload.tender_breakdown, {}),
            cashDenominations: asObj(payload.cash_denominations, {}),
            expectedCashMinor: asInt(payload.expected_cash_minor, 0),
            countedCashMinor: asInt(payload.counted_cash_minor, 0),
            varianceMinor: asInt(payload.variance_minor, 0),
            closedByName: asStr(payload.closed_by_name),
            createdAt,
          })
          .onConflictDoNothing({ target: dayEndReports.id });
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

        const inserted = await tx
          .insert(stockLedger)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            idempotencyKey: finalKey,
            inventoryItemId: itemId,
            movementType: mvType,
            unitCode: asStr(payload.unit_code, 'g'),
            inputQtyTh: asInt(payload.input_qty_th, baseDelta),
            baseDeltaTh: baseDelta,
            unitCostMp: asInt(payload.unit_cost_mp, 0),
            totalCostMinor: asInt(payload.total_cost_minor, 0),
            referenceType: asStr(payload.reference_type, 'INVOICE'),
            referenceId: parseUuid(payload.reference_id),
            notes: asStr(payload.notes),
            actorName: asStr(payload.actor_name),
            createdAt,
          })
          .onConflictDoNothing({
            target: [stockLedger.outletId, stockLedger.idempotencyKey],
          })
          .returning({ id: stockLedger.id });

        if (inserted.length > 0 && baseDelta !== 0) {
          const [upd] = await tx
            .update(inventoryItems)
            .set({
              currentStockTh: sql`${inventoryItems.currentStockTh} + ${baseDelta}`,
              version: sql`${inventoryItems.version} + 1`,
            })
            .where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.outletId, device.outletId)))
            .returning({
              currentStockTh: inventoryItems.currentStockTh,
              storageArea: inventoryItems.storageArea,
            });

          if (upd) {
            const area = upd.storageArea || 'Dry Store';
            await tx
              .insert(stockAreaBalances)
              .values({
                tenantId: device.tenantId,
                outletId: device.outletId,
                inventoryItemId: itemId,
                storageArea: area,
                qtyTh: baseDelta,
              })
              .onConflictDoUpdate({
                target: [
                  stockAreaBalances.outletId,
                  stockAreaBalances.inventoryItemId,
                  stockAreaBalances.storageArea,
                ],
                set: {
                  qtyTh: sql`${stockAreaBalances.qtyTh} + ${baseDelta}`,
                  updatedAt: sql`now()`,
                },
              });
          }

          if (baseDelta < 0 && (mvType === 'SALE_DEPLETION' || mvType === 'WASTAGE')) {
            await consumeFefoBatchesTx(tx, device.outletId, itemId, Math.abs(baseDelta), null);
          } else if (baseDelta > 0 && mvType === 'REFUND_RESTOCK') {
            await restoreBatchQtyTx(tx, device.outletId, itemId, null, baseDelta);
          }

          if (upd) {
            const ns = Number(upd.currentStockTh);
            if (ns <= 0) {
              const [sRow] = await tx
                .select({ autoUnavailableOnZeroStock: outletSettings.autoUnavailableOnZeroStock })
                .from(outletSettings)
                .where(eq(outletSettings.outletId, device.outletId))
                .limit(1);
              if (sRow?.autoUnavailableOnZeroStock) {
                await tx
                  .update(inventoryItems)
                  .set({ autoDisabledByStock: true })
                  .where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.outletId, device.outletId)));
                const disabledDishes = await tx
                  .update(menuItems)
                  .set({ isAvailable: false, version: sql`${menuItems.version} + 1` })
                  .where(
                    and(
                      eq(menuItems.outletId, device.outletId),
                      eq(menuItems.directInventoryItemId, itemId),
                      eq(menuItems.isAvailable, true),
                    ),
                  )
                  .returning({ id: menuItems.id });
                if (disabledDishes.length > 0) {
                  await tx
                    .update(outletSyncCursors)
                    .set({ catalogVersion: sql`${outletSyncCursors.catalogVersion} + 1` })
                    .where(eq(outletSyncCursors.outletId, device.outletId));
                  await tx.execute(
                    sql`SELECT pg_notify('outlet_events', ${JSON.stringify({
                      outlet_id: device.outletId,
                      event_type: 'CATALOG_UPDATED',
                      ts: Math.floor(Date.now() / 1000),
                    })})`,
                  );
                }
              }
            } else if (baseDelta > 0) {
              await autoRestoreDishesForItemTx(tx, device.outletId, itemId, ns);
            }
          }

          await tx
            .update(outletSyncCursors)
            .set({ inventoryVersion: sql`${outletSyncCursors.inventoryVersion} + 1` })
            .where(eq(outletSyncCursors.outletId, device.outletId));
        }
        return;
      }

      case 'WASTAGE_LOG': {
        const id = parseUuid(payload.id);
        if (!id) throw new SyncApplyError('quarantine', 'Missing wastage id');
        const invItemId = parseUuid(payload.inventory_item_id);
        const menuItemId = parseUuid(payload.menu_item_id);
        if (!invItemId && !menuItemId) {
          throw new SyncApplyError('quarantine', 'WASTAGE_LOG requires inventory_item_id or menu_item_id');
        }
        const reason = asStr(payload.reason, 'OTHER').trim() || 'OTHER';
        const inputQty = Math.max(1, asInt(payload.input_qty_th, 1000));
        const baseQty = Math.max(1, asInt(payload.base_qty_th, inputQty));
        const createdAt = parseTs(payload.created_at);
        await tx
          .insert(wastageLogs)
          .values({
            id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            inventoryItemId: invItemId,
            menuItemId,
            unitCode: asStr(payload.unit_code, 'g'),
            inputQtyTh: inputQty,
            baseQtyTh: baseQty,
            reason,
            costMinor: Math.max(0, asInt(payload.cost_minor, 0)),
            notes: asStr(payload.notes),
            actorName: asStr(payload.actor_name),
            createdAt,
          })
          .onConflictDoNothing({ target: wastageLogs.id });
        return;
      }

      default:
        throw new SyncApplyError('deferred', `Unsupported sync event_type: ${eventType}`);
    }
  } catch (err) {
    if (err instanceof SyncApplyError) throw err;
    if (getPgErrorCode(err)) {
      throw mapPgSyncError(eventType, err);
    }
    console.error(`[pos-sync] unexpected error (${eventType}):`, err);
    throw new SyncApplyError('deferred', `${eventType}: internal sync error`);
  }
}

export async function processSyncPushBatch(
  tx: DbTx,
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

    const [prev] = await tx
      .select({
        status: syncEventReceipts.status,
        errorMessage: syncEventReceipts.errorMessage,
        tenantId: syncEventReceipts.tenantId,
        outletId: syncEventReceipts.outletId,
      })
      .from(syncEventReceipts)
      .where(eq(syncEventReceipts.clientEventId, ev.event_id))
      .limit(1);

    if (prev) {
      if (prev.tenantId !== device.tenantId || prev.outletId !== device.outletId) {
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
          error: prev.errorMessage ?? undefined,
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

    try {
      await tx.transaction(async (spTx) => {
        await applyEvent(spTx, device, ev.event_type, ev.payload ?? {});
      });
      if (ev.event_type === 'STOCK_LEDGER_ENTRY') inventoryTouched = true;
      await tx
        .insert(syncEventReceipts)
        .values({
          clientEventId: ev.event_id,
          tenantId: device.tenantId,
          outletId: device.outletId,
          stationId: device.stationId,
          eventType: ev.event_type,
          status: 'ACK',
          eventVersion,
          appVersion: clientApp,
          protocolVersion,
          updatedAt: sql`now()`,
        })
        .onConflictDoNothing({ target: syncEventReceipts.clientEventId });
      results.push({ event_id: ev.event_id, status: 'ACK' });
    } catch (err) {
      if (err instanceof SyncApplyError && err.kind === 'deferred') {
        results.push({ event_id: ev.event_id, status: 'DEFERRED', error: err.message });
      } else {
        const msg = err instanceof Error ? err.message : 'Unknown sync error';
        await tx
          .insert(syncEventReceipts)
          .values({
            clientEventId: ev.event_id,
            tenantId: device.tenantId,
            outletId: device.outletId,
            stationId: device.stationId,
            eventType: ev.event_type,
            status: 'DEAD_LETTER',
            errorMessage: msg,
            payload: ev.payload ?? {},
            eventVersion,
            appVersion: clientApp,
            protocolVersion,
            updatedAt: sql`now()`,
          })
          .onConflictDoNothing({ target: syncEventReceipts.clientEventId });
        results.push({ event_id: ev.event_id, status: 'QUARANTINED', error: msg });
      }
    }
  }

  return { results, inventoryTouched };
}
