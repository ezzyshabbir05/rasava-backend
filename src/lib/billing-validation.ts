import { z } from 'zod';

const RULE46_LITERALS_RE = /^[A-Za-z0-9/\-]+$/;
const SERVICE_CHARGE_RE = /\b(service\s*charge|svc\s*charge|staff\s*contribution|discretionary\s*charge)\b/i;

/**
 * Renders the worst-case invoice number length for a given template to enforce
 * CGST Rule 46(b) (max 16 chars, alphanumeric + '-' + '/' only).
 */
export function renderWorstCaseInvoiceNumber(template: string): string {
  return template
    .trim()
    .replace(/\{FY\}/gi, '2627')
    .replace(/\{YYYY\}/gi, '2027')
    .replace(/\{YY\}/gi, '27')
    .replace(/\{SEQ:(\d+)\}/gi, (_m, n: string) => {
      const width = Math.max(1, Math.min(10, Number(n) || 4));
      return '9'.repeat(width);
    })
    .replace(/\{SEQ\}/gi, '99999');
}

export function renderSampleInvoiceNumber(template: string): string {
  return template
    .trim()
    .replace(/\{FY\}/gi, '2627')
    .replace(/\{YYYY\}/gi, '2027')
    .replace(/\{YY\}/gi, '27')
    .replace(/\{SEQ:(\d+)\}/gi, (_m, n: string) => {
      const width = Math.max(1, Math.min(10, Number(n) || 4));
      return '1'.padStart(width, '0');
    })
    .replace(/\{SEQ\}/gi, '00001');
}

export function validateInvoiceTemplateRule46(
  template: string,
  maxLen = 16,
): string | null {
  const trimmed = template.trim();
  if (!trimmed) return 'Invoice number template is required.';
  const strippedTokens = trimmed
    .replace(/\{FY\}/gi, '')
    .replace(/\{YYYY\}/gi, '')
    .replace(/\{YY\}/gi, '')
    .replace(/\{SEQ:\d+\}/gi, '')
    .replace(/\{SEQ\}/gi, '');
  if (/[{}]/.test(strippedTokens)) {
    return 'Unsupported token in invoice template. Use {FY}, {YYYY}, {YY}, {SEQ}, or {SEQ:N}.';
  }
  if (strippedTokens && !RULE46_LITERALS_RE.test(strippedTokens)) {
    return 'Invoice template may only contain letters, digits, "/", "-", and tokens like {FY} or {SEQ:5}.';
  }
  const worstCase = renderWorstCaseInvoiceNumber(trimmed);
  if (worstCase.length > maxLen) {
    return `Invoice number "${worstCase}" (${worstCase.length} chars) exceeds the CGST Rule 46(b) limit of ${maxLen} characters.`;
  }
  return null;
}

export function isServiceChargeLabel(label: string): boolean {
  return SERVICE_CHARGE_RE.test(label.trim());
}

export const customChargeTemplateSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    label: z.string().trim().min(1, 'Charge label is required.').max(48),
    rate_type: z.enum(['PERCENT_BPS', 'FLAT_MINOR']),
    rate_value: z.number().int().min(0).max(1_000_000),
    is_voluntary: z.boolean(),
    is_taxable: z.boolean(),
    default_applied: z.boolean(),
    channels: z.array(z.string().trim().toUpperCase()).optional(),
    section_ids: z.array(z.string().trim()).optional(),
    is_active: z.boolean().default(true),
  })
  .superRefine((c, ctx) => {
    if (c.rate_type === 'PERCENT_BPS' && c.rate_value > 2500) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['rate_value'],
        message: 'Percentage charge cannot exceed 25%.',
      });
    }
    if (c.is_voluntary && (c.default_applied || c.is_taxable)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['is_voluntary'],
        message: 'Voluntary charges cannot auto-apply or carry GST.',
      });
    }
    if (isServiceChargeLabel(c.label) && (!c.is_voluntary || c.default_applied || c.is_taxable)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['label'],
        message:
          'Under CCPA / Delhi HC rules, "Service Charge" must be voluntary (not auto-applied and without GST).',
      });
    }
  });

export type CustomChargeTemplate = z.infer<typeof customChargeTemplateSchema>;
