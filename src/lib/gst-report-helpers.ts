import { csvEscape } from './validators.ts';

export interface GstInvoiceInput {
  id: string;
  invoiceNumber: string;
  invoiceType: string;
  status: string;
  supplyType: string;
  buyerGstin: string | null;
  subtotalMinor: number;
  discountMinor: number;
  chargesMinor: number;
  taxMinor: number;
  roundOffMinor: number;
  grandTotalMinor: number;
  originalInvoiceId: string | null;
  createdAt: string;
  taxBreakdown: Array<{
    code?: string;
    name?: string;
    rate_bps?: number;
    taxable_minor?: number;
    amount_minor?: number;
  }>;
  lineItems: Array<{
    item_name?: string;
    hsn_sac_code?: string | null;
    quantity_thousandths?: number;
    amount_minor?: number;
    tax_rate_bps?: number;
    is_complimentary?: boolean;
  }>;
}

export interface Table13Row {
  nature: string;
  series: string;
  fromSerial: string;
  toSerial: string;
  totalIssued: number;
  cancelled: number;
  netIssued: number;
}

export interface TaxBucketTotals {
  count: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  cessMinor: number;
  otherTaxMinor: number;
  grandTotalMinor: number;
}

export interface HsnSummaryRow {
  hsnCode: string;
  rateBps: number;
  qtyThousandths: number;
  taxableMinor: number;
  taxMinor: number;
  totalMinor: number;
}

export function extractDocumentSeries(invoiceNumber: string): string {
  const clean = invoiceNumber.trim();
  const slashIdx = clean.lastIndexOf('/');
  if (slashIdx > 0) return clean.slice(0, slashIdx);
  const dashIdx = clean.lastIndexOf('-');
  if (dashIdx > 0) return clean.slice(0, dashIdx);
  return 'DEFAULT';
}

function docNatureLabel(invoiceType: string): string {
  if (invoiceType === 'CREDIT_NOTE') return 'Credit Notes';
  if (invoiceType === 'BILL_OF_SUPPLY') return 'Bills of Supply';
  return 'Invoices for outward supply';
}

export function computeTable13Summary(rows: GstInvoiceInput[]): Table13Row[] {
  const groups = new Map<
    string,
    { nature: string; series: string; serials: string[]; totalIssued: number; cancelled: number }
  >();

  for (const r of rows) {
    const nature = docNatureLabel(r.invoiceType);
    const series = extractDocumentSeries(r.invoiceNumber);
    const key = `${nature}|${series}`;
    let g = groups.get(key);
    if (!g) {
      g = { nature, series, serials: [], totalIssued: 0, cancelled: 0 };
      groups.set(key, g);
    }
    g.serials.push(r.invoiceNumber);
    g.totalIssued += 1;
    if (r.status === 'CANCELLED') g.cancelled += 1;
  }

  return Array.from(groups.values())
    .map((g) => {
      const sorted = [...g.serials].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      return {
        nature: g.nature,
        series: g.series,
        fromSerial: sorted[0] ?? '—',
        toSerial: sorted[sorted.length - 1] ?? '—',
        totalIssued: g.totalIssued,
        cancelled: g.cancelled,
        netIssued: Math.max(0, g.totalIssued - g.cancelled),
      };
    })
    .sort((a, b) => a.nature.localeCompare(b.nature) || a.series.localeCompare(b.series));
}

function emptyTaxBucket(): TaxBucketTotals {
  return {
    count: 0,
    taxableMinor: 0,
    cgstMinor: 0,
    sgstMinor: 0,
    igstMinor: 0,
    cessMinor: 0,
    otherTaxMinor: 0,
    grandTotalMinor: 0,
  };
}

function accumulateInvoiceIntoBucket(bucket: TaxBucketTotals, inv: GstInvoiceInput): void {
  bucket.count += 1;
  bucket.grandTotalMinor += inv.grandTotalMinor;
  const slabTaxable = new Map<string, number>();

  for (const tb of inv.taxBreakdown ?? []) {
    const code = (tb.code ?? '').toUpperCase();
    const amt = Number(tb.amount_minor ?? 0);
    const base = Number(tb.taxable_minor ?? 0);
    const rate = Number(tb.rate_bps ?? 0);

    if (code.includes('CGST')) {
      bucket.cgstMinor += amt;
      if (base > 0) slabTaxable.set(`GST:${rate * 2}`, Math.max(slabTaxable.get(`GST:${rate * 2}`) ?? 0, base));
    } else if (code.includes('SGST') || code.includes('UTGST')) {
      bucket.sgstMinor += amt;
      if (base > 0) slabTaxable.set(`GST:${rate * 2}`, Math.max(slabTaxable.get(`GST:${rate * 2}`) ?? 0, base));
    } else if (code.includes('IGST')) {
      bucket.igstMinor += amt;
      if (base > 0) slabTaxable.set(`GST:${rate}`, Math.max(slabTaxable.get(`GST:${rate}`) ?? 0, base));
    } else if (code.includes('CESS')) {
      bucket.cessMinor += amt;
    } else {
      bucket.otherTaxMinor += amt;
      if (base > 0) slabTaxable.set(`OTHER:${code}:${rate}`, Math.max(slabTaxable.get(`OTHER:${code}:${rate}`) ?? 0, base));
    }
  }

  let totalTaxable = 0;
  for (const v of slabTaxable.values()) totalTaxable += v;

  bucket.taxableMinor +=
    totalTaxable > 0
      ? totalTaxable
      : Math.max(0, inv.grandTotalMinor - inv.taxMinor - inv.roundOffMinor);
}

export function computeGstSupplySummary(rows: GstInvoiceInput[]): {
  b2b: TaxBucketTotals;
  b2c: TaxBucketTotals;
  creditNotes: TaxBucketTotals;
} {
  const b2b = emptyTaxBucket();
  const b2c = emptyTaxBucket();
  const creditNotes = emptyTaxBucket();

  for (const r of rows) {
    if (r.status === 'CANCELLED') continue;
    if (r.invoiceType === 'CREDIT_NOTE') {
      accumulateInvoiceIntoBucket(creditNotes, r);
    } else if (r.supplyType === 'B2B' || Boolean(r.buyerGstin)) {
      accumulateInvoiceIntoBucket(b2b, r);
    } else {
      accumulateInvoiceIntoBucket(b2c, r);
    }
  }
  return { b2b, b2c, creditNotes };
}

export function computeHsnSummary(rows: GstInvoiceInput[]): HsnSummaryRow[] {
  const map = new Map<string, HsnSummaryRow>();

  for (const r of rows) {
    if (r.status === 'CANCELLED') continue;
    const sign = r.invoiceType === 'CREDIT_NOTE' ? -1 : 1;
    const activeLines = (r.lineItems ?? []).filter((ln) => !ln.is_complimentary);
    if (activeLines.length === 0) continue;

    const absLineAmounts = activeLines.map((ln) => Math.abs(Number(ln.amount_minor ?? 0)));
    const sumLineAmounts = absLineAmounts.reduce((a, b) => a + b, 0);
    const targetExclRound = Math.abs(r.grandTotalMinor - r.roundOffMinor);

    // Detect whether line amount_minor values are tax-inclusive or tax-exclusive.
    const diffAsInclusive = Math.abs(sumLineAmounts - targetExclRound);
    const diffAsExclusive = Math.abs(sumLineAmounts + Math.abs(r.taxMinor) - targetExclRound);
    const isInclusive = r.taxMinor > 0 && sumLineAmounts > 0 ? diffAsInclusive < diffAsExclusive : false;

    // Allocate order-level tax weighted by amount * tax_rate_bps so 0%-rated items do not absorb GST.
    const weights = activeLines.map((ln, idx) => {
      const rate = Math.max(0, Number(ln.tax_rate_bps ?? 0));
      return absLineAmounts[idx] * rate;
    });
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const fallbackWeightSum = sumLineAmounts || 1;
    const totalTaxAbs = Math.abs(r.taxMinor);
    let allocatedTax = 0;

    // Allocate discount pro-rata across lines for exclusive taxable base approximation.
    const discountAbs = Math.max(0, Math.abs(r.discountMinor));
    let allocatedDisc = 0;

    for (let i = 0; i < activeLines.length; i++) {
      const ln = activeLines[i]!;
      const hsnCode = (ln.hsn_sac_code ?? '').trim() || 'UNCLASSIFIED';
      const rateBps = Number(ln.tax_rate_bps ?? 0);
      const qtyTh = Number(ln.quantity_thousandths ?? 0) * sign;
      const amtAbs = absLineAmounts[i]!;
      const isLast = i === activeLines.length - 1;

      const lineTaxAbs =
        totalTaxAbs > 0
          ? isLast
            ? Math.max(0, totalTaxAbs - allocatedTax)
            : totalWeight > 0
              ? Math.round((totalTaxAbs * weights[i]!) / totalWeight)
              : Math.round((totalTaxAbs * amtAbs) / fallbackWeightSum)
          : 0;
      allocatedTax += lineTaxAbs;

      const lineDiscAbs =
        discountAbs > 0 && sumLineAmounts > 0
          ? isLast
            ? Math.max(0, discountAbs - allocatedDisc)
            : Math.round((discountAbs * amtAbs) / sumLineAmounts)
          : 0;
      allocatedDisc += lineDiscAbs;

      const taxableAbs = isInclusive
        ? Math.max(0, amtAbs - lineTaxAbs)
        : Math.max(0, amtAbs - lineDiscAbs);
      const totalAbs = taxableAbs + lineTaxAbs;

      const key = `${hsnCode}|${rateBps}`;
      const existing = map.get(key) ?? {
        hsnCode,
        rateBps,
        qtyThousandths: 0,
        taxableMinor: 0,
        taxMinor: 0,
        totalMinor: 0,
      };
      existing.qtyThousandths += qtyTh;
      existing.taxableMinor += taxableAbs * sign;
      existing.taxMinor += lineTaxAbs * sign;
      existing.totalMinor += totalAbs * sign;
      map.set(key, existing);
    }
  }

  return Array.from(map.values()).sort(
    (a, b) => a.hsnCode.localeCompare(b.hsnCode) || a.rateBps - b.rateBps,
  );
}

export function escapeCsvCell(value: string | number | null | undefined): string {
  return csvEscape(value);
}

export function buildCsvDocument(headers: string[], rows: Array<Array<string | number>>): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const r of rows) {
    lines.push(r.map(escapeCsvCell).join(','));
  }
  return lines.join('\r\n');
}
