/**
 * Complete, idempotent development seed script for Rasava Meridian (Drizzle ORM):
 *   • 1 Tenant (RASAVA)
 *   • 2 Outlets (IND1 Indiranagar, KOR1 Koramangala) with India-first defaults
 *   • 4 Universal accounts (2-scope RBAC + strict POS hash-sync minimization)
 *   • Floorplan (Main Dining T1–T6, Rooftop R1–R4) & Menu (4 categories, 10 dishes)
 *   • Suppliers (3), Inventory items (6 per outlet, incl. low-stock alerts), POs (2), GRN (1)
 *   • Customers (3 per outlet) & Khata ledger entries
 *   • Orders (6 per outlet: closed/open/billed), Order Items, KOTs, Invoices, Payments
 *   • Closed Cash Shift + Day-End (Z) Report per outlet
 *
 * Seeded Login Credentials (One Identity, Two Credentials — Web Password vs 6-digit POS PIN):
 *   • owner@rasava.in    (owner)       — Web: Rasava@1234  | POS PIN: 112233  (Immutable Owner · All Outlets · Web + POS)
 *   • manager1@rasava.in (manager1)    — Web: Manager@123  | POS PIN: 223344  (Multi-Outlet · IND1 Full · KOR1 Reports Only)
 *   • accounts@rasava.in (accountant1) — Web: Account@123  | POS PIN: (none)  (Multi-Outlet · Web Only — never synced to POS)
 *   • biller1            (synthetic)   — Web: (none)       | POS PIN: 334455  (IND1 Only · POS Only)
 *
 * Run: node --env-file=backend/.env.local --experimental-strip-types backend/src/db/seed.ts
 */
import { hash as argon2Hash } from '@node-rs/argon2';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema/index.ts';
import { ensureOutletDefaults } from '../lib/station/outlet-defaults.ts';

type Tx = Parameters<Parameters<ReturnType<typeof drizzle>['transaction']>[0]>[0];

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
  tx: Tx,
  tenantId: string,
  code: string,
  tradeName: string,
  address: string,
  pincode: string,
  stationCode: string,
): Promise<string> {
  const [outlet] = await tx
    .insert(schema.outlets)
    .values({
      tenantId,
      outletCode: code,
      tradeName,
      legalName: 'Rasava Demo Hospitality Pvt Ltd',
      outletType: 'DINE_IN',
      gstin: '29ABCDE1234F1Z5',
      gstStateCode: '29',
      addressLine1: address,
      city: 'Bengaluru',
      stateName: 'Karnataka',
      pincode,
      phone: '+919876543210',
      setupCompletedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [schema.outlets.tenantId, schema.outlets.outletCode],
      set: { tradeName },
    })
    .returning({ id: schema.outlets.id });
  const outletId = outlet!.id;

  await ensureOutletDefaults(tx as never, tenantId, outletId);

  await tx
    .update(schema.outletSettings)
    .set({
      gstRegistrationType: 'REGULAR',
      upiVpa: 'rasava@upi',
      upiPayeeName: tradeName,
    })
    .where(
      and(
        eq(schema.outletSettings.outletId, outletId),
        eq(schema.outletSettings.gstRegistrationType, 'UNREGISTERED'),
      ),
    );

  await tx
    .insert(schema.outletMasterStations)
    .values({ tenantId, outletId, stationCode, status: 'UNPAIRED' })
    .onConflictDoNothing({ target: schema.outletMasterStations.outletId });

  const now = new Date();
  await tx
    .insert(schema.outletLicenses)
    .values({
      tenantId,
      outletId,
      planId: '01940000-0000-7000-8000-000000000003',
      status: 'ACTIVE',
      startsAt: now,
      validUntil: new Date(now.getTime() + 365 * 86_400_000),
      graceUntil: new Date(now.getTime() + 372 * 86_400_000),
    })
    .onConflictDoNothing({ target: schema.outletLicenses.outletId });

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

async function seedStarterFloorAndMenu(tx: Tx, tenantId: string, outletId: string) {
  const tablesByCode = new Map<string, string>();
  const sections: Array<[string, number, string[]]> = [
    ['Main Dining', 1, ['T1', 'T2', 'T3', 'T4', 'T5', 'T6']],
    ['Rooftop', 2, ['R1', 'R2', 'R3', 'R4']],
  ];

  for (const [secName, order, tables] of sections) {
    const [existing] = await tx
      .select({ id: schema.floorSections.id })
      .from(schema.floorSections)
      .where(
        and(
          eq(schema.floorSections.tenantId, tenantId),
          eq(schema.floorSections.outletId, outletId),
          sql`lower(${schema.floorSections.name}) = lower(${secName})`,
        ),
      )
      .limit(1);

    const sectionId =
      existing?.id ??
      (
        await tx
          .insert(schema.floorSections)
          .values({ tenantId, outletId, name: secName, displayOrder: order })
          .returning({ id: schema.floorSections.id })
      )[0]!.id;

    for (let i = 0; i < tables.length; i++) {
      const code = tables[i]!;
      const [t] = await tx
        .insert(schema.diningTables)
        .values({
          tenantId,
          outletId,
          sectionId,
          tableCode: code,
          seatCapacity: 4,
          displayOrder: i + 1,
        })
        .onConflictDoUpdate({
          target: [schema.diningTables.outletId, schema.diningTables.tableCode],
          set: { sectionId },
        })
        .returning({ id: schema.diningTables.id });
      tablesByCode.set(code, t!.id);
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
    const [existingCat] = await tx
      .select({ id: schema.menuCategories.id })
      .from(schema.menuCategories)
      .where(
        and(
          eq(schema.menuCategories.tenantId, tenantId),
          eq(schema.menuCategories.outletId, outletId),
          sql`lower(${schema.menuCategories.name}) = lower(${group.category})`,
        ),
      )
      .limit(1);

    const catId =
      existingCat?.id ??
      (
        await tx
          .insert(schema.menuCategories)
          .values({
            tenantId,
            outletId,
            name: group.category,
            displayOrder: cIdx + 1,
          })
          .returning({ id: schema.menuCategories.id })
      )[0]!.id;

    for (let i = 0; i < group.items.length; i++) {
      const [name, shortCode, priceMinor, dietary, description] = group.items[i]!;
      const [existingItem] = await tx
        .select({ id: schema.menuItems.id })
        .from(schema.menuItems)
        .where(
          and(
            eq(schema.menuItems.tenantId, tenantId),
            eq(schema.menuItems.outletId, outletId),
            sql`lower(${schema.menuItems.name}) = lower(${name})`,
          ),
        )
        .limit(1);

      const itemId =
        existingItem?.id ??
        (
          await tx
            .insert(schema.menuItems)
            .values({
              tenantId,
              outletId,
              categoryId: catId,
              name,
              shortCode,
              description,
              dietaryType: dietary,
              basePriceMinor: priceMinor,
              gstRateBps: 500,
              hsnSacCode: '996331',
              kitchenStation: group.station,
              displayOrder: i + 1,
            })
            .returning({ id: schema.menuItems.id })
        )[0]!.id;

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

async function seedSuppliers(tx: Tx, tenantId: string): Promise<Map<string, string>> {
  const byName = new Map<string, string>();
  const rows: Array<[string, string, string, string, string, number]> = [
    ['FreshFarm Produce', 'Ramesh Gowda', '+919845011122', 'orders@freshfarm.in', '29AABCF1234A1Z1', 15],
    ['Metro Dairy & Poultry', 'Kavitha Menon', '+919845033344', 'billing@metrodairy.in', '29AABCM5678B1Z2', 7],
    ['SpiceCraft Traders', 'Suresh Iyer', '+919845055566', 'sales@spicecraft.in', '29AABCS9012C1Z3', 30],
  ];
  for (const [name, contactPerson, phone, email, gstin, paymentTermsDays] of rows) {
    const [existing] = await tx
      .select({ id: schema.suppliers.id })
      .from(schema.suppliers)
      .where(
        and(
          eq(schema.suppliers.tenantId, tenantId),
          sql`lower(${schema.suppliers.name}) = lower(${name})`,
          eq(schema.suppliers.isActive, true),
        ),
      )
      .limit(1);
    const id =
      existing?.id ??
      (
        await tx
          .insert(schema.suppliers)
          .values({
            tenantId,
            name,
            contactPerson,
            phone,
            email,
            gstin,
            address: 'Yeshwanthpur Market, Bengaluru',
            paymentTermsDays,
          })
          .returning({ id: schema.suppliers.id })
      )[0]!.id;
    byName.set(name, id);
  }
  return byName;
}

async function seedInventoryAndProcurement(
  tx: Tx,
  tenantId: string,
  outletId: string,
  outletCode: string,
  suppliers: Map<string, string>,
) {
  const dairyId = suppliers.get('Metro Dairy & Poultry')!;
  const produceId = suppliers.get('FreshFarm Produce')!;
  const spiceId = suppliers.get('SpiceCraft Traders')!;

  const items: Array<[string, string, string, string, string, number, number, number, number, string]> = [
    ['RM-PAN', 'Fresh Paneer', 'Dairy', 'kg', 'RAW', 1_800, 10_000, 3_000, 38_000, dairyId],
    ['RM-CHK', 'Chicken Breast', 'Meat', 'kg', 'RAW', 8_500, 15_000, 4_000, 29_000, dairyId],
    ['RM-RIC', 'Basmati Rice', 'Staples', 'kg', 'RAW', 4_000, 25_000, 8_000, 12_500, produceId],
    ['RM-CRM', 'Cooking Cream', 'Dairy', 'l', 'RAW', 1_500, 8_000, 2_500, 24_000, dairyId],
    ['RM-BTR', 'Salted Butter', 'Dairy', 'kg', 'RAW', 6_200, 10_000, 3_000, 52_000, dairyId],
    ['RM-GRM', 'Garam Masala', 'Spices', 'kg', 'RAW', 2_800, 5_000, 1_500, 84_000, spiceId],
  ];

  const invIds = new Map<string, string>();
  for (const [sku, name, category, baseUnitCode, itemClass, stockTh, parTh, reorderTh, costMp, supId] of items) {
    const [existing] = await tx
      .select({ id: schema.inventoryItems.id })
      .from(schema.inventoryItems)
      .where(
        and(
          eq(schema.inventoryItems.tenantId, tenantId),
          eq(schema.inventoryItems.outletId, outletId),
          sql`lower(${schema.inventoryItems.name}) = lower(${name})`,
          eq(schema.inventoryItems.isActive, true),
        ),
      )
      .limit(1);
    const id =
      existing?.id ??
      (
        await tx
          .insert(schema.inventoryItems)
          .values({
            tenantId,
            outletId,
            sku,
            name,
            category,
            storageArea: category,
            itemClass,
            baseUnitCode,
            gstRateBps: 500,
            preferredSupplierId: supId,
            currentStockTh: stockTh,
            parLevelTh: parTh,
            reorderLevelTh: reorderTh,
            avgUnitCostMp: costMp,
            lastPurchaseCostMp: costMp,
          })
          .returning({ id: schema.inventoryItems.id })
      )[0]!.id;
    invIds.set(sku, id);

    await tx
      .insert(schema.stockAreaBalances)
      .values({
        tenantId,
        outletId,
        inventoryItemId: id,
        storageArea: category,
        qtyTh: stockTh,
      })
      .onConflictDoNothing({
        target: [
          schema.stockAreaBalances.outletId,
          schema.stockAreaBalances.inventoryItemId,
          schema.stockAreaBalances.storageArea,
        ],
      });
  }

  const po1No = `PO-${outletCode}-0001`;
  const [po1Exists] = await tx
    .select({ id: schema.purchaseOrders.id })
    .from(schema.purchaseOrders)
    .where(and(eq(schema.purchaseOrders.outletId, outletId), eq(schema.purchaseOrders.poNumber, po1No)))
    .limit(1);
  if (!po1Exists) {
    const poSub = 10 * 38_000 + 8 * 24_000;
    const poTax = Math.round(poSub * 0.05);
    const poTot = poSub + poTax;
    const halfTax = Math.floor(poTax / 2);

    const [po] = await tx
      .insert(schema.purchaseOrders)
      .values({
        tenantId,
        outletId,
        poNumber: po1No,
        supplierId: dairyId,
        status: 'RECEIVED',
        expectedDate: sql`current_date - 1`,
        subtotalMinor: poSub,
        taxMinor: poTax,
        totalMinor: poTot,
        notes: 'Weekly dairy restock',
        createdByName: 'Demo Manager',
      })
      .returning({ id: schema.purchaseOrders.id });

    const [poItem1] = await tx
      .insert(schema.purchaseOrderItems)
      .values({
        tenantId,
        outletId,
        poId: po!.id,
        inventoryItemId: invIds.get('RM-PAN')!,
        unitCode: 'kg',
        inputQtyTh: 10_000,
        baseQtyTh: 10_000,
        receivedBaseTh: 10_000,
        unitCostMinor: 38_000,
        taxRateBps: 500,
        lineTotalMinor: 399_000,
      })
      .returning({ id: schema.purchaseOrderItems.id });

    const [poItem2] = await tx
      .insert(schema.purchaseOrderItems)
      .values({
        tenantId,
        outletId,
        poId: po!.id,
        inventoryItemId: invIds.get('RM-CRM')!,
        unitCode: 'l',
        inputQtyTh: 8_000,
        baseQtyTh: 8_000,
        receivedBaseTh: 8_000,
        unitCostMinor: 24_000,
        taxRateBps: 500,
        lineTotalMinor: 201_600,
      })
      .returning({ id: schema.purchaseOrderItems.id });

    const [grn] = await tx
      .insert(schema.goodsReceiptNotes)
      .values({
        tenantId,
        outletId,
        grnNumber: `GRN-${outletCode}-0001`,
        poId: po!.id,
        supplierId: dairyId,
        paymentStatus: 'PAID',
        paymentMode: 'NEFT',
        paidMinor: poTot,
        invoiceRef: `MD-${outletCode}-104`,
        subtotalMinor: poSub,
        taxMinor: poTax,
        cgstMinor: halfTax,
        sgstMinor: poTax - halfTax,
        totalMinor: poTot,
        receivedBy: 'Demo Manager',
        receivedAt: new Date(Date.now() - 86_400_000),
      })
      .returning({ id: schema.goodsReceiptNotes.id });

    await tx.insert(schema.grnItems).values([
      {
        tenantId,
        outletId,
        grnId: grn!.id,
        poItemId: poItem1!.id,
        orderedBaseTh: 10_000,
        inventoryItemId: invIds.get('RM-PAN')!,
        unitCode: 'kg',
        inputQtyTh: 10_000,
        baseQtyTh: 10_000,
        unitCostMinor: 38_000,
        taxRateBps: 500,
        cgstMinor: 9_500,
        sgstMinor: 9_500,
        lineTotalMinor: 399_000,
      },
      {
        tenantId,
        outletId,
        grnId: grn!.id,
        poItemId: poItem2!.id,
        orderedBaseTh: 8_000,
        inventoryItemId: invIds.get('RM-CRM')!,
        unitCode: 'l',
        inputQtyTh: 8_000,
        baseQtyTh: 8_000,
        unitCostMinor: 24_000,
        taxRateBps: 500,
        cgstMinor: 4_800,
        sgstMinor: 4_800,
        lineTotalMinor: 201_600,
      },
    ]);
  }

  const po2No = `PO-${outletCode}-0002`;
  const [po2Exists] = await tx
    .select({ id: schema.purchaseOrders.id })
    .from(schema.purchaseOrders)
    .where(and(eq(schema.purchaseOrders.outletId, outletId), eq(schema.purchaseOrders.poNumber, po2No)))
    .limit(1);
  if (!po2Exists) {
    const sub = 25 * 12_500;
    const tax = Math.round(sub * 0.05);
    const [po] = await tx
      .insert(schema.purchaseOrders)
      .values({
        tenantId,
        outletId,
        poNumber: po2No,
        supplierId: produceId,
        status: 'SENT',
        expectedDate: sql`current_date + 1`,
        subtotalMinor: sub,
        taxMinor: tax,
        totalMinor: sub + tax,
        notes: 'Low-stock Basmati Rice replenishment',
        createdByName: 'Demo Manager',
      })
      .returning({ id: schema.purchaseOrders.id });

    await tx.insert(schema.purchaseOrderItems).values({
      tenantId,
      outletId,
      poId: po!.id,
      inventoryItemId: invIds.get('RM-RIC')!,
      unitCode: 'kg',
      inputQtyTh: 25_000,
      baseQtyTh: 25_000,
      unitCostMinor: 12_500,
      taxRateBps: 500,
      lineTotalMinor: sub + tax,
    });
  }
}

async function seedCustomers(tx: Tx, tenantId: string, outletId: string): Promise<Map<string, string>> {
  const byPhone = new Map<string, string>();
  const guests: Array<[string, string, string | null, string | null, number, number, boolean, string]> = [
    ['Aarav Sharma', '+919845100001', 'aarav@example.com', null, 200_000, 65_000, true, 'Regular dinner guest; prefers less spicy'],
    ['Priya Nair', '+919845100002', 'priya@example.com', null, 0, 0, false, 'Birthday celebration booked last month'],
    ['Bistro Corp Pvt Ltd', '+919845100003', 'accounts@bistrocorp.in', '29AAACB1234D1Z9', 1_000_000, 185_000, true, 'Monthly corporate lunch account'],
  ];

  for (const [displayName, phone, email, gstin, creditLimitMinor, creditBalanceMinor, isCreditAllowed, notes] of guests) {
    const [existing] = await tx
      .select({ id: schema.customers.id })
      .from(schema.customers)
      .where(
        and(
          eq(schema.customers.tenantId, tenantId),
          eq(schema.customers.outletId, outletId),
          eq(schema.customers.phone, phone),
        ),
      )
      .limit(1);

    let custId = existing?.id;
    if (!custId) {
      const [ins] = await tx
        .insert(schema.customers)
        .values({
          tenantId,
          outletId,
          displayName,
          phone,
          email,
          gstin,
          creditLimitMinor,
          creditBalanceMinor,
          isCreditAllowed,
          notes,
        })
        .returning({ id: schema.customers.id });
      custId = ins!.id;

      if (creditBalanceMinor > 0) {
        await tx.insert(schema.customerLedgerEntries).values([
          {
            tenantId,
            outletId,
            customerId: custId,
            entryType: 'DEBIT_SALE',
            amountMinor: creditBalanceMinor + 25_000,
            notes: 'Opening house credit invoice',
            createdByName: 'Rasava Owner',
          },
          {
            tenantId,
            outletId,
            customerId: custId,
            entryType: 'CREDIT_PAYMENT',
            amountMinor: 25_000,
            notes: 'Partial UPI settlement',
            createdByName: 'Demo Manager',
          },
        ]);
      }
    }
    byPhone.set(phone, custId);
  }
  return byPhone;
}

async function seedOrdersInvoicesKots(
  tx: Tx,
  tenantId: string,
  outletId: string,
  outletCode: string,
  tables: Map<string, string>,
  menu: Map<string, SeededMenuItem>,
  customersMap: Map<string, string>,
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
    const [existing] = await tx
      .select({ id: schema.orders.id })
      .from(schema.orders)
      .where(and(eq(schema.orders.outletId, outletId), eq(schema.orders.orderNumber, s.num)))
      .limit(1);
    if (existing) continue;

    const createdAt = new Date(Date.now() - s.minutesAgo * 60_000);
    const custId = s.custPhone ? (customersMap.get(s.custPhone) ?? null) : null;
    const tableId = s.tableCode ? (tables.get(s.tableCode) ?? null) : null;

    const [order] = await tx
      .insert(schema.orders)
      .values({
        tenantId,
        outletId,
        orderNumber: s.num,
        orderChannelCode: s.channel,
        tableId,
        tableCode: s.tableCode ?? null,
        customerId: custId,
        guestName: s.guestName,
        status: s.status,
        createdByName: 'Demo Biller',
        createdAt,
      })
      .returning({ id: schema.orders.id });

    let subtotal = 0;
    const kotItems: Array<Record<string, unknown>> = [];
    const invoiceLines: Array<Record<string, unknown>> = [];
    for (const [code, qty] of s.items) {
      const m = menu.get(code)!;
      const lineSub = m.priceMinor * qty;
      subtotal += lineSub;
      kotItems.push({ name: m.name, qty, station: m.station });
      invoiceLines.push({
        item_name: m.name,
        hsn_sac_code: '996331',
        quantity_thousandths: qty * 1000,
        unit_price_minor: m.priceMinor,
        amount_minor: lineSub,
        tax_rate_bps: 500,
        is_complimentary: false,
      });
    }

    const [kot] = await tx
      .insert(schema.kitchenOrderTickets)
      .values({
        tenantId,
        outletId,
        orderId: order!.id,
        kotNumber: s.kotNum,
        stationCode: 'MAIN',
        kotType: 'NEW',
        kitchenStatus: s.kotStatus,
        items: kotItems,
        createdByName: 'Demo Biller',
        createdAt,
      })
      .returning({ id: schema.kitchenOrderTickets.id });

    await tx.insert(schema.orderItems).values(
      s.items.map(([code, qty]) => {
        const m = menu.get(code)!;
        return {
          tenantId,
          outletId,
          orderId: order!.id,
          menuItemId: m.id,
          itemName: m.name,
          categoryName: m.category,
          dietaryType: m.dietary,
          kitchenStation: m.station,
          unitPriceMinor: m.priceMinor,
          quantityThousandths: qty * 1000,
          taxRateBps: 500,
          kitchenStatus: s.kotStatus,
          kotId: kot!.id,
          createdAt,
        };
      }),
    );

    if (s.invNum && s.invStatus) {
      const taxMinor = Math.round(subtotal * 0.05);
      const halfTax = Math.floor(taxMinor / 2);
      const grandTotal = subtotal + taxMinor;
      const paidMinor = s.invStatus === 'PAID' ? grandTotal : 0;

      const [inv] = await tx
        .insert(schema.invoices)
        .values({
          tenantId,
          outletId,
          orderId: order!.id,
          invoiceNumber: s.invNum,
          invoiceType: 'TAX_INVOICE',
          subtotalMinor: subtotal,
          taxMinor,
          grandTotalMinor: grandTotal,
          paidMinor,
          taxBreakdown: [
            { code: 'CGST', name: 'CGST', rate_bps: 250, taxable_minor: subtotal, amount_minor: halfTax },
            { code: 'SGST', name: 'SGST', rate_bps: 250, taxable_minor: subtotal, amount_minor: taxMinor - halfTax },
          ],
          lineItems: invoiceLines,
          status: s.invStatus,
          customerId: custId,
          createdByName: 'Demo Biller',
          createdAt,
        })
        .returning({ id: schema.invoices.id });

      if (s.invStatus === 'PAID' && s.tender) {
        await tx.insert(schema.payments).values({
          tenantId,
          outletId,
          invoiceId: inv!.id,
          orderId: order!.id,
          paymentType: 'PAYMENT',
          tenderType: s.tender,
          amountMinor: grandTotal,
          tenderedMinor: grandTotal,
          customerId: custId,
          createdByName: 'Demo Biller',
          createdAt,
        });
        totalSettledMinor += grandTotal;
        totalTaxMinor += taxMinor;
        settledBills++;
        tenderTotals[s.tender] = (tenderTotals[s.tender] ?? 0) + grandTotal;
      }
    }
  }

  const [zExists] = await tx
    .select({ id: schema.dayEndReports.id })
    .from(schema.dayEndReports)
    .where(
      and(
        eq(schema.dayEndReports.tenantId, tenantId),
        eq(schema.dayEndReports.outletId, outletId),
        sql`${schema.dayEndReports.businessDate} = current_date - 1`,
      ),
    )
    .limit(1);

  if (!zExists) {
    const opening = 500_000;
    const cashSales = tenderTotals.CASH || 48_000;
    const expected = opening + cashSales;
    const now = Date.now();

    await tx.insert(schema.cashShifts).values({
      tenantId,
      outletId,
      openedByName: 'Demo Manager',
      closedByName: 'Demo Manager',
      openingCashMinor: opening,
      expectedCashMinor: expected,
      countedCashMinor: expected,
      varianceMinor: 0,
      status: 'CLOSED',
      openedAt: new Date(now - 36 * 3_600_000),
      closedAt: new Date(now - 24 * 3_600_000),
    });

    await tx.insert(schema.dayEndReports).values({
      tenantId,
      outletId,
      businessDate: sql`current_date - 1`,
      billCount: settledBills || 4,
      billSeqMin: `INV-${outletCode}-101`,
      billSeqMax: `INV-${outletCode}-104`,
      grandTotalSumMinor: totalSettledMinor || 425_000,
      taxTotalMinor: totalTaxMinor || 20_238,
      discountTotalMinor: 0,
      tenderBreakdown: tenderTotals,
      expectedCashMinor: expected,
      countedCashMinor: expected,
      varianceMinor: 0,
      closedByName: 'Demo Manager',
    });
  }
}

async function grantOutletAccess(
  tx: Tx,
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
  await tx
    .insert(schema.userOutletAccess)
    .values({
      tenantId: opts.tenantId,
      userId: opts.userId,
      outletId: opts.outletId,
      title: opts.title,
      maxDiscountBps: opts.maxDiscountBps,
      maxVoidMinor: opts.maxVoidMinor,
      isActive: true,
    })
    .onConflictDoUpdate({
      target: [schema.userOutletAccess.userId, schema.userOutletAccess.outletId],
      set: {
        title: opts.title,
        maxDiscountBps: opts.maxDiscountBps,
        maxVoidMinor: opts.maxVoidMinor,
        isActive: true,
      },
    });

  await tx
    .delete(schema.userOutletPermissions)
    .where(
      and(
        eq(schema.userOutletPermissions.userId, opts.userId),
        eq(schema.userOutletPermissions.outletId, opts.outletId),
      ),
    );

  if (opts.permissions.length > 0) {
    await tx.insert(schema.userOutletPermissions).values(
      opts.permissions.map((permissionCode) => ({
        userId: opts.userId,
        outletId: opts.outletId,
        permissionCode,
        tenantId: opts.tenantId,
      })),
    );
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required.');

  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool, { schema });

  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.is_super_admin', 'true', true)`);

      const [tenant] = await tx
        .insert(schema.tenants)
        .values({
          code: 'RASAVA',
          legalName: 'Rasava Demo Hospitality Pvt Ltd',
          displayName: 'Rasava Demo Kitchen',
          primaryEmail: 'owner@rasava.in',
          primaryPhone: '+919876543210',
        })
        .onConflictDoUpdate({
          target: schema.tenants.code,
          set: { displayName: 'Rasava Demo Kitchen' },
        })
        .returning({ id: schema.tenants.id });
      const tenantId = tenant!.id;

      const indId = await ensureOutlet(
        tx, tenantId, 'IND1', 'Rasava Indiranagar', '100 Feet Road, Indiranagar', '560038', 'MS-IND1',
      );
      const korId = await ensureOutlet(
        tx, tenantId, 'KOR1', 'Rasava Koramangala', '80 Feet Road, Koramangala', '560034', 'MS-KOR1',
      );

      const indFloorMenu = await seedStarterFloorAndMenu(tx, tenantId, indId);
      const korFloorMenu = await seedStarterFloorAndMenu(tx, tenantId, korId);

      const suppliers = await seedSuppliers(tx, tenantId);
      await seedInventoryAndProcurement(tx, tenantId, indId, 'IND1', suppliers);
      await seedInventoryAndProcurement(tx, tenantId, korId, 'KOR1', suppliers);

      const indCustomers = await seedCustomers(tx, tenantId, indId);
      const korCustomers = await seedCustomers(tx, tenantId, korId);

      await seedOrdersInvoicesKots(tx, tenantId, indId, 'IND1', indFloorMenu.tablesByCode, indFloorMenu.itemsByCode, indCustomers);
      await seedOrdersInvoicesKots(tx, tenantId, korId, 'KOR1', korFloorMenu.tablesByCode, korFloorMenu.itemsByCode, korCustomers);

      const now = new Date();
      // 1. Immutable Owner (Web password + independent 6-digit POS PIN)
      const ownerHash = await argon2Hash('Rasava@1234', ARGON2_OPTS);
      const ownerPinHash = await argon2Hash('112233', ARGON2_OPTS);
      const [owner] = await tx
        .insert(schema.users)
        .values({
          tenantId,
          email: 'owner@rasava.in',
          hasRealEmail: true,
          username: 'owner',
          displayUsername: 'owner',
          name: 'Rasava Owner',
          phone: '+919876543210',
          platformRole: 'USER',
          isOwner: true,
          canAccessMultipleOutlets: true,
          posPinHash: ownerPinHash,
          posPinUpdatedAt: now,
          setupCompletedAt: now,
        })
        .onConflictDoUpdate({
          target: schema.users.username,
          set: {
            name: 'Rasava Owner',
            isOwner: true,
            canAccessMultipleOutlets: true,
            posPinHash: ownerPinHash,
            posPinUpdatedAt: now,
          },
        })
        .returning({ id: schema.users.id });
      await tx
        .insert(schema.authAccounts)
        .values({ userId: owner!.id, accountId: owner!.id, providerId: 'credential', password: ownerHash })
        .onConflictDoUpdate({
          target: [schema.authAccounts.providerId, schema.authAccounts.accountId],
          set: { password: ownerHash },
        });

      // 2. Multi-outlet Manager (Web password + independent 6-digit POS PIN)
      const mgrHash = await argon2Hash('Manager@123', ARGON2_OPTS);
      const mgrPinHash = await argon2Hash('223344', ARGON2_OPTS);
      const [mgr] = await tx
        .insert(schema.users)
        .values({
          tenantId,
          email: 'manager1@rasava.in',
          hasRealEmail: true,
          username: 'manager1',
          displayUsername: 'manager1',
          name: 'Demo Manager',
          platformRole: 'USER',
          isOwner: false,
          canAccessMultipleOutlets: true,
          primaryOutletId: indId,
          posPinHash: mgrPinHash,
          posPinUpdatedAt: now,
          setupCompletedAt: now,
        })
        .onConflictDoUpdate({
          target: schema.users.username,
          set: {
            name: 'Demo Manager',
            canAccessMultipleOutlets: true,
            primaryOutletId: indId,
            posPinHash: mgrPinHash,
            posPinUpdatedAt: now,
          },
        })
        .returning({ id: schema.users.id });
      await tx
        .insert(schema.authAccounts)
        .values({ userId: mgr!.id, accountId: mgr!.id, providerId: 'credential', password: mgrHash })
        .onConflictDoUpdate({
          target: [schema.authAccounts.providerId, schema.authAccounts.accountId],
          set: { password: mgrHash },
        });
      await grantOutletAccess(tx, {
        tenantId, userId: mgr!.id, outletId: indId, title: 'Manager',
        maxDiscountBps: 5000, maxVoidMinor: 500_000,
        permissions: [...MANAGER_WEB_PERMS, 'pos.access', ...ALL_POS_PERMS],
      });
      await grantOutletAccess(tx, {
        tenantId, userId: mgr!.id, outletId: korId, title: 'Reports Viewer',
        maxDiscountBps: 0, maxVoidMinor: 0,
        permissions: ['web.access', 'web.overview.view', 'web.reports.view'],
      });

      // 3. Web-only Accountant (Web password only; NO POS PIN, never synced to POS)
      const acctHash = await argon2Hash('Account@123', ARGON2_OPTS);
      const [acct] = await tx
        .insert(schema.users)
        .values({
          tenantId,
          email: 'accounts@rasava.in',
          hasRealEmail: true,
          username: 'accountant1',
          displayUsername: 'accountant1',
          name: 'Demo Accountant',
          platformRole: 'USER',
          isOwner: false,
          canAccessMultipleOutlets: true,
          primaryOutletId: indId,
          posPinHash: null,
          posPinUpdatedAt: null,
          setupCompletedAt: now,
        })
        .onConflictDoUpdate({
          target: schema.users.username,
          set: {
            name: 'Demo Accountant',
            canAccessMultipleOutlets: true,
            primaryOutletId: indId,
            posPinHash: null,
            posPinUpdatedAt: null,
          },
        })
        .returning({ id: schema.users.id });
      await tx
        .insert(schema.authAccounts)
        .values({ userId: acct!.id, accountId: acct!.id, providerId: 'credential', password: acctHash })
        .onConflictDoUpdate({
          target: [schema.authAccounts.providerId, schema.authAccounts.accountId],
          set: { password: acctHash },
        });
      for (const oId of [indId, korId]) {
        await grantOutletAccess(tx, {
          tenantId, userId: acct!.id, outletId: oId, title: 'Accountant',
          maxDiscountBps: 0, maxVoidMinor: 0,
          permissions: ['web.access', 'web.overview.view', 'web.reports.view', 'web.audit.view'],
        });
      }

      // 4. POS-only Biller (6-digit POS PIN only; NO web password / auth_accounts row)
      const billerPinHash = await argon2Hash('334455', ARGON2_OPTS);
      const [biller] = await tx
        .insert(schema.users)
        .values({
          tenantId,
          email: 'biller1@staff.internal.rasava',
          hasRealEmail: false,
          username: 'biller1',
          displayUsername: 'biller1',
          name: 'Demo Biller',
          platformRole: 'USER',
          isOwner: false,
          canAccessMultipleOutlets: false,
          primaryOutletId: indId,
          posPinHash: billerPinHash,
          posPinUpdatedAt: now,
          setupCompletedAt: now,
        })
        .onConflictDoUpdate({
          target: schema.users.username,
          set: {
            name: 'Demo Biller',
            canAccessMultipleOutlets: false,
            primaryOutletId: indId,
            posPinHash: billerPinHash,
            posPinUpdatedAt: now,
          },
        })
        .returning({ id: schema.users.id });
      await tx
        .delete(schema.authAccounts)
        .where(
          and(
            eq(schema.authAccounts.userId, biller!.id),
            eq(schema.authAccounts.providerId, 'credential'),
          ),
        );
      await grantOutletAccess(tx, {
        tenantId, userId: biller!.id, outletId: indId, title: 'Biller',
        maxDiscountBps: 1000, maxVoidMinor: 0,
        permissions: ['pos.access', 'pos.order', 'pos.settle', 'pos.reprint', 'pos.discount'],
      });
    });

    console.log('Complete Drizzle ORM dev seed finished (IND1 + KOR1).');
    console.log('  owner       | Web: Rasava@1234 | POS PIN: 112233');
    console.log('  manager1    | Web: Manager@123 | POS PIN: 223344');
    console.log('  accountant1 | Web: Account@123 | POS PIN: (none — Web only)');
    console.log('  biller1     | Web: (none)      | POS PIN: 334455 (POS only)');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
