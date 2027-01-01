import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCsvDocument,
  computeGstSupplySummary,
  computeHsnSummary,
  computeTable13Summary,
  extractDocumentSeries,
  type GstInvoiceInput,
} from '../src/lib/gst-report-helpers.ts';

const sampleRows: GstInvoiceInput[] = [
  {
    id: '1',
    invoiceNumber: 'INV-2627-0001',
    invoiceType: 'TAX_INVOICE',
    status: 'PAID',
    supplyType: 'B2C',
    buyerGstin: null,
    subtotalMinor: 100000,
    discountMinor: 0,
    chargesMinor: 0,
    taxMinor: 5000,
    roundOffMinor: 0,
    grandTotalMinor: 105000,
    originalInvoiceId: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    taxBreakdown: [
      { code: 'CGST', name: 'CGST', rate_bps: 250, taxable_minor: 100000, amount_minor: 2500 },
      { code: 'SGST', name: 'SGST', rate_bps: 250, taxable_minor: 100000, amount_minor: 2500 },
    ],
    lineItems: [
      { item_name: 'Paneer Tikka', hsn_sac_code: '996331', quantity_thousandths: 2000, amount_minor: 100000, tax_rate_bps: 500 },
    ],
  },
  {
    id: '2',
    invoiceNumber: 'INV-2627-0002',
    invoiceType: 'TAX_INVOICE',
    status: 'CANCELLED',
    supplyType: 'B2C',
    buyerGstin: null,
    subtotalMinor: 50000,
    discountMinor: 0,
    chargesMinor: 0,
    taxMinor: 2500,
    roundOffMinor: 0,
    grandTotalMinor: 52500,
    originalInvoiceId: null,
    createdAt: '2026-12-01T11:00:00.000Z',
    taxBreakdown: [],
    lineItems: [],
  },
  {
    id: '3',
    invoiceNumber: 'INV-2627-0003',
    invoiceType: 'TAX_INVOICE',
    status: 'PAID',
    supplyType: 'B2B',
    buyerGstin: '29ABCDE1234F1Z5',
    subtotalMinor: 200000,
    discountMinor: 0,
    chargesMinor: 0,
    taxMinor: 10000,
    roundOffMinor: 0,
    grandTotalMinor: 210000,
    originalInvoiceId: null,
    createdAt: '2026-12-02T12:00:00.000Z',
    taxBreakdown: [
      { code: 'CGST', name: 'CGST', rate_bps: 250, taxable_minor: 200000, amount_minor: 5000 },
      { code: 'SGST', name: 'SGST', rate_bps: 250, taxable_minor: 200000, amount_minor: 5000 },
    ],
    lineItems: [
      { item_name: 'Corporate Thali', hsn_sac_code: '996331', quantity_thousandths: 4000, amount_minor: 200000, tax_rate_bps: 500 },
    ],
  },
  {
    id: '4',
    invoiceNumber: 'CN/2627/00001',
    invoiceType: 'CREDIT_NOTE',
    status: 'PAID',
    supplyType: 'B2C',
    buyerGstin: null,
    subtotalMinor: 10000,
    discountMinor: 0,
    chargesMinor: 0,
    taxMinor: 0,
    roundOffMinor: 0,
    grandTotalMinor: 10000,
    originalInvoiceId: '1',
    createdAt: '2026-12-02T13:00:00.000Z',
    taxBreakdown: [],
    lineItems: [
      { item_name: 'Non-tax adjustment', hsn_sac_code: null, quantity_thousandths: 1000, amount_minor: 10000, tax_rate_bps: 0 },
    ],
  },
];

test('extractDocumentSeries handles dash and slash separators', () => {
  assert.equal(extractDocumentSeries('INV-2627-0001'), 'INV-2627');
  assert.equal(extractDocumentSeries('CN/2627/00001'), 'CN/2627');
});

test('computeTable13Summary tracks total, cancelled, and net per series', () => {
  const t13 = computeTable13Summary(sampleRows);
  assert.equal(t13.length, 2);
  const inv = t13.find((x) => x.series === 'INV-2627')!;
  assert.equal(inv.fromSerial, 'INV-2627-0001');
  assert.equal(inv.toSerial, 'INV-2627-0003');
  assert.equal(inv.totalIssued, 3);
  assert.equal(inv.cancelled, 1);
  assert.equal(inv.netIssued, 2);

  const cn = t13.find((x) => x.series === 'CN/2627')!;
  assert.equal(cn.totalIssued, 1);
  assert.equal(cn.cancelled, 0);
  assert.equal(cn.netIssued, 1);
});

test('computeGstSupplySummary excludes cancelled and separates B2B, B2C, and Credit Notes', () => {
  const s = computeGstSupplySummary(sampleRows);
  assert.equal(s.b2c.count, 1);
  assert.equal(s.b2c.cgstMinor, 2500);
  assert.equal(s.b2c.sgstMinor, 2500);
  assert.equal(s.b2b.count, 1);
  assert.equal(s.b2b.grandTotalMinor, 210000);
  assert.equal(s.creditNotes.count, 1);
  assert.equal(s.creditNotes.cgstMinor, 0);
});

test('computeHsnSummary groups by HSN/SAC and rate and skips cancelled invoices', () => {
  const hsn = computeHsnSummary(sampleRows);
  const food = hsn.find((x) => x.hsnCode === '996331')!;
  assert.equal(food.qtyThousandths, 6000);
  assert.equal(food.taxableMinor, 300000);
  assert.equal(food.taxMinor, 15000);
  assert.equal(food.totalMinor, 315000);
});

test('computeHsnSummary weights tax by rate and handles tax-inclusive lines', () => {
  const mixed: GstInvoiceInput = {
    id: 'mix-1',
    invoiceNumber: 'INV-2627-0100',
    invoiceType: 'TAX_INVOICE',
    status: 'PAID',
    supplyType: 'B2C',
    buyerGstin: null,
    subtotalMinor: 200000,
    discountMinor: 0,
    chargesMinor: 0,
    taxMinor: 18000,
    roundOffMinor: 0,
    grandTotalMinor: 218000,
    originalInvoiceId: null,
    createdAt: '2026-12-01T12:00:00.000Z',
    taxBreakdown: [],
    lineItems: [
      { item_name: 'Exempt Water', hsn_sac_code: '2201', quantity_thousandths: 1000, amount_minor: 100000, tax_rate_bps: 0 },
      { item_name: 'Taxable Beverage', hsn_sac_code: '2202', quantity_thousandths: 1000, amount_minor: 100000, tax_rate_bps: 1800 },
    ],
  };
  const hsn = computeHsnSummary([mixed]);
  const exempt = hsn.find((x) => x.hsnCode === '2201')!;
  const taxable = hsn.find((x) => x.hsnCode === '2202')!;
  assert.equal(exempt.taxMinor, 0);
  assert.equal(exempt.taxableMinor, 100000);
  assert.equal(taxable.taxMinor, 18000);
  assert.equal(taxable.taxableMinor, 100000);
  assert.equal(taxable.totalMinor, 118000);

  const inclusive: GstInvoiceInput = {
    ...mixed,
    id: 'inc-1',
    subtotalMinor: 105000,
    taxMinor: 5000,
    grandTotalMinor: 105000,
    lineItems: [
      { item_name: 'Inclusive Dish', hsn_sac_code: '996331', quantity_thousandths: 1000, amount_minor: 105000, tax_rate_bps: 500 },
    ],
  };
  const incHsn = computeHsnSummary([inclusive])[0]!;
  assert.equal(incHsn.taxableMinor, 100000);
  assert.equal(incHsn.taxMinor, 5000);
  assert.equal(incHsn.totalMinor, 105000);
});

test('buildCsvDocument escapes commas and quotes properly', () => {
  const csv = buildCsvDocument(['Name', 'Note'], [['Paneer, Tikka', 'Said "hot"']]);
  assert.equal(csv, 'Name,Note\r\n"Paneer, Tikka","Said ""hot"""');
});

test('computeGstSupplySummary sums distinct tax slabs instead of taking max', () => {
  const multiSlab: GstInvoiceInput = {
    id: 'multi-1',
    invoiceNumber: 'INV-2627-0099',
    invoiceType: 'TAX_INVOICE',
    status: 'PAID',
    supplyType: 'B2C',
    buyerGstin: null,
    subtotalMinor: 200000,
    discountMinor: 0,
    chargesMinor: 0,
    taxMinor: 23000,
    roundOffMinor: 0,
    grandTotalMinor: 223000,
    originalInvoiceId: null,
    createdAt: '2026-12-01T12:00:00.000Z',
    taxBreakdown: [
      { code: 'CGST', name: 'CGST 2.5%', rate_bps: 250, taxable_minor: 100000, amount_minor: 2500 },
      { code: 'SGST', name: 'SGST 2.5%', rate_bps: 250, taxable_minor: 100000, amount_minor: 2500 },
      { code: 'CGST', name: 'CGST 9%', rate_bps: 900, taxable_minor: 100000, amount_minor: 9000 },
      { code: 'SGST', name: 'SGST 9%', rate_bps: 900, taxable_minor: 100000, amount_minor: 9000 },
    ],
    lineItems: [],
  };
  const summary = computeGstSupplySummary([multiSlab]);
  assert.equal(summary.b2c.taxableMinor, 200000);
  assert.equal(summary.b2c.cgstMinor, 11500);
  assert.equal(summary.b2c.sgstMinor, 11500);
});

test('buildCsvDocument neutralizes formula injection prefixes', () => {
  const csv = buildCsvDocument(['Name'], [['=SUM(A1:A2)'], ['+cmd'], ['@evil']]);
  assert.ok(csv.includes("'=SUM(A1:A2)"));
  assert.ok(csv.includes("'+cmd"));
  assert.ok(csv.includes("'@evil"));
});
