export type PermissionScope = 'access' | 'web' | 'pos';

export interface PermissionDef {
  code: string;
  scope: PermissionScope;
  category: string;
  label: string;
  description: string;
  isDangerous: boolean;
}

/**
 * Canonical unified permission registry shared across Next.js 16 Dashboard
 * and Rust Master Station sync (`vps/api/src/auth/permissions.rs`).
 *
 * - `web.access`: Gates signing in to the Web Dashboard.
 * - `pos.access`: Gates syncing & signing in to the local POS Terminal.
 * - `web.*`:      Module-level dashboard permissions.
 * - `pos.*` etc:  Exact 17 terminal permissions enforced offline by pos-desktop.
 */
export const PERMISSION_REGISTRY = [
  // Access Gates
  {
    code: 'web.access',
    scope: 'access',
    category: 'Platform Access',
    label: 'Web Dashboard Access',
    description: 'Allow this role to sign in to the Rasava Meridian web dashboard.',
    isDangerous: true,
  },
  {
    code: 'pos.access',
    scope: 'access',
    category: 'Platform Access',
    label: 'POS Terminal Access',
    description: 'Sync this role and its users to the local POS terminal for offline sign-in.',
    isDangerous: false,
  },

  // Web Dashboard Modules
  {
    code: 'web.overview.view',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'View overview dashboard',
    description: 'View KPI cards, sales summary, and outlet readiness status.',
    isDangerous: false,
  },
  {
    code: 'web.operations.view',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'View live operations',
    description: 'Browse synced guest checks, KOTs, invoices, reservations, and waitlist.',
    isDangerous: false,
  },
  {
    code: 'web.menu.manage',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'Manage menu & pricing',
    description: 'Edit categories, dishes, variations, add-on groups, discounts, and CSV menu sync.',
    isDangerous: false,
  },
  {
    code: 'web.inventory.manage',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'Manage inventory & recipes',
    description: 'Manage raw materials, recipes (BOM), production batches, wastage, and stock counts.',
    isDangerous: false,
  },
  {
    code: 'web.procurement.manage',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'Manage procurement & AP',
    description: 'Manage suppliers, purchase orders, GRNs, returns, and supplier payments.',
    isDangerous: true,
  },
  {
    code: 'web.reports.view',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'View reports & GST exports',
    description: 'Access sales, tax/GSTR-1, tenders, shifts, leakage, peak hours, and accounting exports.',
    isDangerous: false,
  },
  {
    code: 'web.ho.view',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'View head office summary',
    description: 'Access consolidated multi-outlet analytics and cross-outlet audit feed.',
    isDangerous: false,
  },
  {
    code: 'web.crm.manage',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'Manage guests & khata',
    description: 'View guest directory, house credit balances, and khata ledger history.',
    isDangerous: false,
  },
  {
    code: 'web.floorplan.manage',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'Manage floorplan & tables',
    description: 'Create, edit, reorder, and toggle dining sections and tables.',
    isDangerous: false,
  },
  {
    code: 'web.staff.manage',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'Manage team & roles',
    description: 'Invite/create universal accounts, assign outlets, and configure role permissions.',
    isDangerous: true,
  },
  {
    code: 'web.settings.manage',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'Manage outlet & billing setup',
    description: 'Edit outlet profile, GST/invoice settings, custom charges, channels, and tenders.',
    isDangerous: true,
  },
  {
    code: 'web.devices.manage',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'Manage terminals & license',
    description: 'Pair or revoke the Master Billing Station and view license status.',
    isDangerous: true,
  },
  {
    code: 'web.audit.view',
    scope: 'web',
    category: 'Web Dashboard',
    label: 'View activity audit log',
    description: 'Inspect platform and POS security/void/override audit trails.',
    isDangerous: false,
  },

  // POS Terminal Permissions (must stay 1:1 with pos-desktop & vps/api)
  {
    code: 'pos.order',
    scope: 'pos',
    category: 'POS · Floor Matrix & Checks',
    label: 'Manage guest checks',
    description: 'Seat tables, open guest checks, edit unsent dishes, and fire prep tickets.',
    isDangerous: false,
  },
  {
    code: 'pos.settle',
    scope: 'pos',
    category: 'POS · Floor Matrix & Checks',
    label: 'Issue & settle tax invoices',
    description: 'Generate tax invoices and record cash, UPI, card, or house credit payments.',
    isDangerous: false,
  },
  {
    code: 'pos.reprint',
    scope: 'pos',
    category: 'POS · Floor Matrix & Checks',
    label: 'Reprint tax invoices',
    description: 'Reprint a tax invoice that has already been printed once.',
    isDangerous: false,
  },
  {
    code: 'pos.reopen',
    scope: 'pos',
    category: 'POS · Floor Matrix & Checks',
    label: 'Reopen billed unpaid check',
    description: 'Reopen a billed unpaid check or perform a pre-day-close tender correction.',
    isDangerous: true,
  },
  {
    code: 'pos.discount',
    scope: 'pos',
    category: 'POS · Discounts, Voids & Refunds',
    label: 'Apply discounts',
    description: "Apply discounts up to this role's maximum discount percentage.",
    isDangerous: true,
  },
  {
    code: 'pos.waive_charge',
    scope: 'pos',
    category: 'POS · Discounts, Voids & Refunds',
    label: 'Waive or remove check charges',
    description: 'Remove optional charges or waive packing and order-level charges before billing.',
    isDangerous: true,
  },
  {
    code: 'pos.comp',
    scope: 'pos',
    category: 'POS · Discounts, Voids & Refunds',
    label: 'Mark complimentary',
    description: 'Mark ordered dishes as complimentary (zero-charge).',
    isDangerous: true,
  },
  {
    code: 'pos.void_item',
    scope: 'pos',
    category: 'POS · Discounts, Voids & Refunds',
    label: 'Void fired dishes',
    description: "Void dishes already sent to the kitchen up to this role's void limit.",
    isDangerous: true,
  },
  {
    code: 'pos.cancel_bill',
    scope: 'pos',
    category: 'POS · Discounts, Voids & Refunds',
    label: 'Cancel unpaid invoices',
    description: 'Cancel an unpaid tax invoice while preserving its sequential number.',
    isDangerous: true,
  },
  {
    code: 'pos.refund',
    scope: 'pos',
    category: 'POS · Discounts, Voids & Refunds',
    label: 'Issue credit notes',
    description: 'Refund settled tax invoices by issuing GST credit notes.',
    isDangerous: true,
  },
  {
    code: 'kds.manage',
    scope: 'pos',
    category: 'POS · Kitchen Pass',
    label: 'Update prep tickets',
    description: 'Advance prep ticket status through Preparing, Ready, and Served.',
    isDangerous: false,
  },
  {
    code: 'customers.manage',
    scope: 'pos',
    category: 'POS · Hospitality',
    label: 'Manage guests & house credit',
    description: 'Create/edit guest profiles and record house credit (khata) repayments.',
    isDangerous: false,
  },
  {
    code: 'reservations.manage',
    scope: 'pos',
    category: 'POS · Hospitality',
    label: 'Manage bookings & wait queue',
    description: 'Add, update, seat, or cancel table bookings and wait queue entries.',
    isDangerous: false,
  },
  {
    code: 'menu.manage',
    scope: 'pos',
    category: 'POS · Menu Studio & Stock',
    label: 'Manage dish availability',
    description: 'Mark dishes, variations, or add-ons out of stock on the terminal.',
    isDangerous: false,
  },
  {
    code: 'inventory.manage',
    scope: 'pos',
    category: 'POS · Menu Studio & Stock',
    label: 'Adjust stock & wastage',
    description: 'Record stock adjustments and kitchen wastage entries locally.',
    isDangerous: false,
  },
  {
    code: 'reports.view',
    scope: 'pos',
    category: 'POS · Insights & Terminal Setup',
    label: 'View revenue insights & shifts',
    description: 'Open revenue insights, shift drawers (X-Close), and fiscal day-close previews.',
    isDangerous: false,
  },
  {
    code: 'settings.manage',
    scope: 'pos',
    category: 'POS · Insights & Terminal Setup',
    label: 'Manage terminal setup',
    description: 'Configure printers, node terminal linking, and host terminal preferences.',
    isDangerous: true,
  },
] as const satisfies readonly PermissionDef[];

export type PermissionCode = (typeof PERMISSION_REGISTRY)[number]['code'];

export const ALL_PERMISSION_CODES: readonly PermissionCode[] = PERMISSION_REGISTRY.map(
  (p) => p.code,
);

const VALID_CODES = new Set<string>(ALL_PERMISSION_CODES);

export function isValidPermission(code: string): code is PermissionCode {
  return VALID_CODES.has(code);
}

export function normalizeAndValidatePermissions(codes: string[]): {
  ok: true;
  permissions: PermissionCode[];
} | {
  ok: false;
  invalid: string[];
} {
  const seen = new Set<PermissionCode>();
  const invalid: string[] = [];
  for (const raw of codes) {
    const code = raw.trim().toLowerCase();
    if (!code) continue;
    if (!isValidPermission(code)) {
      invalid.push(code);
      continue;
    }
    seen.add(code);
  }
  if (invalid.length > 0) {
    return { ok: false, invalid };
  }
  return { ok: true, permissions: Array.from(seen) };
}

/**
 * Prevents privilege escalation: a non-owner editing a role can only grant
 * permissions that their own active role already holds.
 */
export function findEscalatedPermissions(
  actorIsOwner: boolean,
  actorPerms: Iterable<string>,
  requestedPerms: string[],
): string[] {
  if (actorIsOwner) return [];
  const allowed = new Set(actorPerms);
  return requestedPerms.filter((p) => !allowed.has(p));
}

export const POS_PERMISSION_CODES: readonly PermissionCode[] = PERMISSION_REGISTRY
  .filter((p) => p.scope === 'pos')
  .map((p) => p.code);

export interface RolePreset {
  id: string;
  label: string;
  description: string;
  maxDiscountBps: number;
  maxVoidMinor: number;
  permissions: PermissionCode[];
}

/**
 * In-memory starter permission templates for fast UI setup.
 * Zero DB role tables — applied directly into per-outlet `user_outlet_permissions`.
 */
export const ROLE_PRESETS: readonly RolePreset[] = [
  {
    id: 'manager',
    label: 'Manager',
    description: 'Full daily operations, web reports, and POS overrides.',
    maxDiscountBps: 5000,
    maxVoidMinor: 500_000,
    permissions: [
      'web.access',
      'web.overview.view',
      'web.operations.view',
      'web.menu.manage',
      'web.inventory.manage',
      'web.procurement.manage',
      'web.reports.view',
      'web.crm.manage',
      'web.floorplan.manage',
      'web.audit.view',
      'pos.access',
      ...POS_PERMISSION_CODES,
    ],
  },
  {
    id: 'accountant',
    label: 'Accountant (Web only)',
    description: 'Reports, GST exports, and audit logs. Never synced to POS terminals.',
    maxDiscountBps: 0,
    maxVoidMinor: 0,
    permissions: [
      'web.access',
      'web.overview.view',
      'web.reports.view',
      'web.audit.view',
    ],
  },
  {
    id: 'biller',
    label: 'Biller (POS only)',
    description: 'Billing, settlement, reprints, and capped discounts on POS only.',
    maxDiscountBps: 1000,
    maxVoidMinor: 0,
    permissions: [
      'pos.access',
      'pos.order',
      'pos.settle',
      'pos.reprint',
      'pos.discount',
    ],
  },
  {
    id: 'captain',
    label: 'Captain (POS only)',
    description: 'Table orders, KOT punching, reservations, and KDS updates.',
    maxDiscountBps: 0,
    maxVoidMinor: 0,
    permissions: [
      'pos.access',
      'pos.order',
      'kds.manage',
      'reservations.manage',
    ],
  },
  {
    id: 'chef',
    label: 'Chef (KDS only)',
    description: 'Kitchen Display System ticket updates only.',
    maxDiscountBps: 0,
    maxVoidMinor: 0,
    permissions: ['pos.access', 'kds.manage'],
  },
];

export function hasPermission(
  isOwner: boolean,
  perms: Iterable<string>,
  code: PermissionCode,
): boolean {
  if (isOwner) return true;
  for (const p of perms) {
    if (p === code) return true;
  }
  return false;
}
