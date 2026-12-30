import type { Pool, PoolClient } from 'pg';
import { todayIstDateString } from './india.ts';

export interface TaxComponentShare {
  code: string;
  name: string;
  share_bps: number;
}

export interface TaxSlabDto {
  code: string;
  tax_regime: string;
  label: string;
  rate_bps: number;
  cess_bps: number;
  components: TaxComponentShare[];
  is_default: boolean;
  effective_from: string | null;
  effective_to: string | null;
  sort_order: number;
  is_active: boolean;
}

export interface PlatformRulesSnapshot {
  version: number;
  tax_slabs: TaxSlabDto[];
  rules: Record<string, unknown>;
}

function toIsoDateOnly(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (typeof val === 'string') return val.slice(0, 10);
  return val.toISOString().slice(0, 10);
}

export function splitTaxByComponents(
  taxMinor: number,
  rateBps: number,
  components: TaxComponentShare[],
): Array<{ code: string; name: string; rateBps: number; amountMinor: number }> {
  if (taxMinor === 0 || components.length === 0) return [];
  const totalShare = components.reduce((acc, c) => acc + BigInt(Math.max(0, c.share_bps)), 0n);
  if (totalShare <= 0n) return [];
  const out: Array<{ code: string; name: string; rateBps: number; amountMinor: number }> = [];
  let remaining = BigInt(taxMinor);
  const lastIdx = components.length - 1;
  for (let i = 0; i < components.length; i++) {
    const comp = components[i]!;
    const shareBig = BigInt(comp.share_bps);
    const amt =
      i === lastIdx
        ? remaining
        : (BigInt(taxMinor) * shareBig) / totalShare;
    if (i !== lastIdx) remaining -= amt;
    const compRateBps = Number((BigInt(rateBps) * shareBig) / totalShare);
    out.push({
      code: comp.code,
      name: comp.name,
      rateBps: compRateBps,
      amountMinor: Number(amt),
    });
  }
  return out;
}

export function activeTaxSlabsOn(
  snapshot: PlatformRulesSnapshot,
  dateIst: string = todayIstDateString(),
): TaxSlabDto[] {
  return snapshot.tax_slabs.filter((s) => {
    if (!s.is_active) return false;
    if (s.effective_from && dateIst < s.effective_from) return false;
    if (s.effective_to && dateIst > s.effective_to) return false;
    return true;
  });
}

export function findTaxSlabByRate(
  snapshot: PlatformRulesSnapshot,
  rateBps: number,
  dateIst: string = todayIstDateString(),
): TaxSlabDto | null {
  const active = activeTaxSlabsOn(snapshot, dateIst);
  return active.find((s) => s.rate_bps === rateBps) ?? null;
}

export function defaultIndiaRules(): PlatformRulesSnapshot {
  const split5050: TaxComponentShare[] = [
    { code: 'CGST', name: 'CGST', share_bps: 5000 },
    { code: 'SGST', name: 'SGST', share_bps: 5000 },
  ];
  return {
    version: 1,
    tax_slabs: [
      { code: 'GST_0', tax_regime: 'GST', label: '0% (Exempt)', rate_bps: 0, cess_bps: 0, components: [], is_default: false, effective_from: null, effective_to: null, sort_order: 1, is_active: true },
      { code: 'GST_5', tax_regime: 'GST', label: 'GST 5%', rate_bps: 500, cess_bps: 0, components: split5050, is_default: true, effective_from: null, effective_to: null, sort_order: 2, is_active: true },
      { code: 'GST_12', tax_regime: 'GST', label: 'GST 12%', rate_bps: 1200, cess_bps: 0, components: split5050, is_default: false, effective_from: null, effective_to: null, sort_order: 3, is_active: true },
      { code: 'GST_18', tax_regime: 'GST', label: 'GST 18%', rate_bps: 1800, cess_bps: 0, components: split5050, is_default: false, effective_from: null, effective_to: null, sort_order: 4, is_active: true },
      { code: 'GST_28', tax_regime: 'GST', label: 'GST 28%', rate_bps: 2800, cess_bps: 0, components: split5050, is_default: false, effective_from: null, effective_to: null, sort_order: 5, is_active: true },
    ],
    rules: {
      'tax.default_sac_code': '996331',
      'billing.rounding_modes': [
        { code: 'NEAREST_WHOLE', label: 'Nearest ₹1 (Recommended)', short_label: 'Nearest ₹1', step_minor: 100 },
        { code: 'NONE', label: 'Exact paise (No rounding)', short_label: 'Exact paise', step_minor: 0 },
      ],
      'billing.invoice_rule46_max_length': 16,
      'billing.invoice_template_max_length': 24,
      'catalog.tags': [
        { code: 'JAIN', label: 'Jain' },
        { code: 'VEGAN', label: 'Vegan' },
        { code: 'SPICY', label: 'Spicy' },
        { code: 'MILD', label: 'Mild' },
        { code: 'GLUTEN_FREE', label: 'Gluten Free' },
        { code: 'BESTSELLER', label: 'Bestseller' },
        { code: 'CHEF_SPECIAL', label: 'Chef Special' },
        { code: 'NEW', label: 'New' },
        { code: 'CONTAINS_NUTS', label: 'Contains Nuts' },
        { code: 'DAIRY', label: 'Dairy' },
      ],
      'catalog.units': ['pcs', 'plate', 'kg', 'g', 'l', 'ml', 'portion', 'box'],
      'floorplan.limits': { max_seat_capacity: 50, max_service_charge_bps: 2500, max_bulk_batch: 50, max_bulk_action_ids: 200 },
      'kds.limits': { warning_min: 1, warning_max: 240, overdue_min: 1, overdue_max: 360 },
      'licensing.payment_modes': ['UPI', 'NEFT', 'IMPS', 'CARD', 'CASH', 'RAZORPAY', 'ADMIN_COMP'],
      'inventory.wastage_reasons': ['SPOILAGE', 'OVER_PREP', 'DROPPED', 'EXPIRED', 'STAFF_MEAL', 'OTHER'],
    },
  };
}

export async function loadPlatformRulesFromDb(
  dbOrClient: Pool | PoolClient,
): Promise<PlatformRulesSnapshot> {
  const slabRes = await dbOrClient.query<{
    code: string;
    tax_regime: string;
    label: string;
    rate_bps: number;
    cess_bps: number;
    components: TaxComponentShare[];
    is_default: boolean;
    effective_from: Date | string | null;
    effective_to: Date | string | null;
    sort_order: number;
    is_active: boolean;
    updated_at: Date;
  }>(
    `SELECT code, tax_regime, label, rate_bps, cess_bps, components, is_default,
            effective_from, effective_to, sort_order, is_active, updated_at
     FROM tax_slabs
     ORDER BY sort_order ASC, rate_bps ASC, code ASC`,
  );

  const ruleRes = await dbOrClient.query<{
    rule_key: string;
    value: unknown;
    version: string;
    updated_at: Date;
  }>('SELECT rule_key, value, version::text AS version, updated_at FROM platform_rules ORDER BY rule_key ASC');

  let maxVer = 1;
  let maxTs = 0;

  const taxSlabs: TaxSlabDto[] = slabRes.rows.map((r) => {
    maxTs = Math.max(maxTs, Math.floor(new Date(r.updated_at).getTime() / 1000));
    return {
      code: r.code,
      tax_regime: r.tax_regime,
      label: r.label,
      rate_bps: Number(r.rate_bps),
      cess_bps: Number(r.cess_bps),
      components: Array.isArray(r.components) ? r.components : [],
      is_default: Boolean(r.is_default),
      effective_from: toIsoDateOnly(r.effective_from),
      effective_to: toIsoDateOnly(r.effective_to),
      sort_order: Number(r.sort_order),
      is_active: Boolean(r.is_active),
    };
  });

  const rules: Record<string, unknown> = {};
  for (const r of ruleRes.rows) {
    maxVer = Math.max(maxVer, Number(r.version) || 1);
    maxTs = Math.max(maxTs, Math.floor(new Date(r.updated_at).getTime() / 1000));
    rules[r.rule_key] = r.value;
  }

  return {
    version: maxTs * 1000 + Math.max(maxVer, 1),
    tax_slabs: taxSlabs.length > 0 ? taxSlabs : defaultIndiaRules().tax_slabs,
    rules: Object.keys(rules).length > 0 ? rules : defaultIndiaRules().rules,
  };
}
