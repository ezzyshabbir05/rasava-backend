import assert from 'node:assert/strict';
import test from 'node:test';
import {
  customChargeTemplateSchema,
  isServiceChargeLabel,
  renderSampleInvoiceNumber,
  renderWorstCaseInvoiceNumber,
  validateInvoiceTemplateRule46,
} from '../src/lib/billing-validation.ts';

test('validateInvoiceTemplateRule46 accepts valid <= 16 char templates', () => {
  assert.equal(validateInvoiceTemplateRule46('INV/{FY}/{SEQ:5}'), null);
  assert.equal(validateInvoiceTemplateRule46('INV-{FY}-{SEQ:4}'), null);
  assert.equal(renderSampleInvoiceNumber('INV/{FY}/{SEQ:5}'), 'INV/2627/00001');
  assert.equal(renderWorstCaseInvoiceNumber('INV/{FY}/{SEQ:5}'), 'INV/2627/99999');
});

test('validateInvoiceTemplateRule46 rejects > 16 chars, bad chars, and unknown tokens', () => {
  assert.match(
    validateInvoiceTemplateRule46('TAXINV/{YYYY}/{SEQ:6}') ?? '',
    /16 characters/i,
  );
  assert.match(
    validateInvoiceTemplateRule46('INV_{FY}_{SEQ:4}') ?? '',
    /only contain/i,
  );
  assert.match(
    validateInvoiceTemplateRule46('INV/{FOO}/{SEQ:4}') ?? '',
    /Unsupported token/i,
  );
  assert.match(
    validateInvoiceTemplateRule46('INV:001/{SEQ:4}') ?? '',
    /only contain/i,
  );
});

test('isServiceChargeLabel detects service charge variants', () => {
  assert.equal(isServiceChargeLabel('Service Charge'), true);
  assert.equal(isServiceChargeLabel('Discretionary Charge'), true);
  assert.equal(isServiceChargeLabel('Staff Contribution'), true);
  assert.equal(isServiceChargeLabel('Packaging Fee'), false);
});

test('customChargeTemplateSchema enforces CCPA / Delhi HC voluntary rules', () => {
  assert.equal(
    customChargeTemplateSchema.safeParse({
      id: 'chg_1',
      label: 'Service Charge',
      rate_type: 'PERCENT_BPS',
      rate_value: 500,
      is_voluntary: true,
      is_taxable: false,
      default_applied: false,
    }).success,
    true,
  );

  // Non-voluntary Service Charge must be rejected
  assert.equal(
    customChargeTemplateSchema.safeParse({
      id: 'chg_2',
      label: 'Service Charge',
      rate_type: 'PERCENT_BPS',
      rate_value: 500,
      is_voluntary: false,
      is_taxable: false,
      default_applied: true,
    }).success,
    false,
  );

  // Voluntary charge with GST enabled must be rejected
  assert.equal(
    customChargeTemplateSchema.safeParse({
      id: 'chg_3',
      label: 'Lounge Fee',
      rate_type: 'FLAT_MINOR',
      rate_value: 5000,
      is_voluntary: true,
      is_taxable: true,
      default_applied: false,
    }).success,
    false,
  );
});
