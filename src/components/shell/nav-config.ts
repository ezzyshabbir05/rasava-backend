import type { PermissionCode } from '@/lib/permissions';

export type NavIconKey =
  | 'home'
  | 'receipt'
  | 'menu'
  | 'box'
  | 'truck'
  | 'chart'
  | 'users'
  | 'shield'
  | 'grid'
  | 'file'
  | 'monitor'
  | 'link'
  | 'badge'
  | 'settings'
  | 'sliders'
  | 'alert'
  | 'wallet'
  | 'chef'
  | 'tag'
  | 'transfer'
  | 'scale'
  | 'trash'
  | 'clipboard'
  | 'clock'
  | 'factory'
  | 'store';

export interface NavLeafItem {
  id: string;
  href: string;
  label: string;
  description?: string;
  permission?: PermissionCode;
  iconKey: NavIconKey;
  keywords?: string[];
}

export interface NavSection {
  id: string;
  label: string;
  description: string;
  iconKey: NavIconKey;
  /** Group label shown on the root sidebar level */
  group: 'Core' | 'Catalog & Stock' | 'Insights' | 'Administration';
  /** Base route prefixes that automatically drill into this section */
  matchPrefixes: string[];
  children: NavLeafItem[];
}

export const NAV_HOME: NavLeafItem = {
  id: 'home',
  href: '/',
  label: 'Dashboard',
  description: 'Outlet KPIs, station health & quick status',
  permission: 'web.overview.view',
  iconKey: 'home',
  keywords: ['overview', 'home', 'kpi', 'summary'],
};

export const NAV_SECTIONS: NavSection[] = [
  {
    id: 'operations',
    label: 'Operations',
    description: 'Checks, prep tickets & invoices',
    iconKey: 'receipt',
    group: 'Core',
    matchPrefixes: ['/orders', '/kots', '/invoices'],
    children: [
      {
        id: 'ops-orders',
        href: '/orders',
        label: 'Orders',
        description: 'Open & completed guest checks',
        permission: 'web.operations.view',
        iconKey: 'receipt',
        keywords: ['checks', 'tables', 'dine-in', 'takeaway'],
      },
      {
        id: 'ops-kots',
        href: '/kots',
        label: 'Kitchen (KOTs)',
        description: 'Live prep tickets by station',
        permission: 'web.operations.view',
        iconKey: 'chef',
        keywords: ['kitchen', 'tickets', 'kds', 'prep'],
      },
      {
        id: 'ops-invoices',
        href: '/invoices',
        label: 'Invoices',
        description: 'GST invoices & credit notes',
        permission: 'web.operations.view',
        iconKey: 'file',
        keywords: ['bills', 'receipts', 'tax', 'gst'],
      },
    ],
  },
  {
    id: 'menu',
    label: 'Menu Management',
    description: 'Base catalog, add-ons, scheduling & channels',
    iconKey: 'menu',
    group: 'Catalog & Stock',
    matchPrefixes: ['/dishes', '/categories', '/addons', '/availability', '/schedules', '/notes', '/channels'],
    children: [
      {
        id: 'menu-dishes',
        href: '/dishes',
        label: 'Base Menu',
        description: 'Dishes, prices, GST slabs, kitchen routing & CSV tools',
        permission: 'web.menu.manage',
        iconKey: 'menu',
        keywords: ['items', 'dishes', 'food', 'price', 'catalog', 'base menu', 'gst', 'tax', 'routing', 'csv', 'import', 'export'],
      },
      {
        id: 'menu-categories',
        href: '/categories',
        label: 'Categories',
        description: 'Organize menu sections',
        permission: 'web.menu.manage',
        iconKey: 'tag',
        keywords: ['groups', 'starters', 'mains', 'sections'],
      },
      {
        id: 'menu-addons',
        href: '/addons',
        label: 'Add-on Groups',
        description: 'Reusable modifiers & toppings',
        permission: 'web.menu.manage',
        iconKey: 'grid',
        keywords: ['addons', 'modifiers', 'toppings', 'extras', 'options'],
      },
      {
        id: 'menu-availability',
        href: '/availability',
        label: 'Availability',
        description: 'Instant ON/OFF controls & auto turn-on',
        permission: 'web.menu.manage',
        iconKey: 'sliders',
        keywords: ['out of stock', 'unavailable', 'toggle', 'pause'],
      },
      {
        id: 'menu-schedules',
        href: '/schedules',
        label: 'Schedules',
        description: 'Reusable dayparts & timed menu windows',
        permission: 'web.menu.manage',
        iconKey: 'clock',
        keywords: ['schedule', 'timing', 'daypart', 'breakfast', 'lunch', 'dinner', 'hours'],
      },
      {
        id: 'menu-notes',
        href: '/notes',
        label: 'Special Notes Presets',
        description: 'POS autofill kitchen instructions',
        permission: 'web.menu.manage',
        iconKey: 'file',
        keywords: ['notes', 'instructions', 'kitchen', 'kot', 'presets', 'suggestions'],
      },
      {
        id: 'menu-channels',
        href: '/channels',
        label: 'Multi-Menu & Channels',
        description: 'Area & channel price overrides',
        permission: 'web.menu.manage',
        iconKey: 'link',
        keywords: ['channels', 'order type', 'delivery', 'takeaway', 'dine-in', 'markup'],
      },
    ],
  },
  {
    id: 'inventory',
    label: 'Inventory',
    description: 'Raw materials, recipes, purchasing, transfers & audits',
    iconKey: 'box',
    group: 'Catalog & Stock',
    matchPrefixes: [
      '/raw-materials',
      '/recipes',
      '/conversions',
      '/indents',
      '/purchase-orders',
      '/purchases',
      '/purchase-returns',
      '/suppliers',
      '/transfers',
      '/raw-sales',
      '/wastage',
      '/stock-audit',
      '/low-stock',
      '/inventory-settings',
    ],
    children: [
      {
        id: 'inv-raw-materials',
        href: '/raw-materials',
        label: 'Raw Materials',
        description: 'Stock master, multi-unit factors & quick adjustments',
        permission: 'web.inventory.manage',
        iconKey: 'box',
        keywords: ['ingredients', 'on hand', 'store', 'stock items', 'units'],
      },
      {
        id: 'inv-recipes',
        href: '/recipes',
        label: 'Recipes & Semi-Finished',
        description: 'Dish BOMs, sub-recipes & production batches',
        permission: 'web.inventory.manage',
        iconKey: 'factory',
        keywords: ['bom', 'sub-recipe', 'semi-finished', 'food cost', 'production'],
      },
      {
        id: 'inv-conversions',
        href: '/conversions',
        label: 'Conversions',
        description: 'Bulk repack & raw-to-prepped yield conversions',
        permission: 'web.inventory.manage',
        iconKey: 'scale',
        keywords: ['bulk', 'repack', 'yield', 'unit conversion'],
      },
      {
        id: 'inv-indents',
        href: '/indents',
        label: 'Indents / Requests',
        description: 'Raise purchase or central kitchen stock requests',
        permission: 'web.inventory.manage',
        iconKey: 'clipboard',
        keywords: ['requisition', 'request', 'indent', 'central kitchen'],
      },
      {
        id: 'inv-po',
        href: '/purchase-orders',
        label: 'Purchase Orders',
        description: 'Draft, approve & send vendor POs',
        permission: 'web.procurement.manage',
        iconKey: 'file',
        keywords: ['po', 'orders', 'buy', 'vendor'],
      },
      {
        id: 'inv-purchases',
        href: '/purchases',
        label: 'Purchases / GRN',
        description: 'Receive stock against PO or direct cash/credit buy',
        permission: 'web.procurement.manage',
        iconKey: 'truck',
        keywords: ['grn', 'receiving', 'bills', 'purchase'],
      },
      {
        id: 'inv-purchase-returns',
        href: '/purchase-returns',
        label: 'Purchase Returns',
        description: 'Supplier debit notes & GST reversals',
        permission: 'web.procurement.manage',
        iconKey: 'transfer',
        keywords: ['debit note', 'return', 'vendor return'],
      },
      {
        id: 'inv-suppliers',
        href: '/suppliers',
        label: 'Suppliers & Parties',
        description: 'Vendors, buyers, price matrix & AP payments',
        permission: 'web.procurement.manage',
        iconKey: 'users',
        keywords: ['vendors', 'third party', 'buyers', 'payments', 'ap'],
      },
      {
        id: 'inv-transfers',
        href: '/transfers',
        label: 'Internal Transfers',
        description: 'Storage area & inter-outlet CK transfers',
        permission: 'web.inventory.manage',
        iconKey: 'transfer',
        keywords: ['transfer', 'challan', 'dispatch', 'receive', 'area'],
      },
      {
        id: 'inv-sales',
        href: '/raw-sales',
        label: 'Raw Material Sales',
        description: 'B2B / franchise raw sales & credit returns',
        permission: 'web.inventory.manage',
        iconKey: 'store',
        keywords: ['raw sale', 'b2b', 'franchise', 'sales return'],
      },
      {
        id: 'inv-wastage',
        href: '/wastage',
        label: 'Wastage Entry',
        description: 'Spoilage, expired stock & staff meal tracking',
        permission: 'web.inventory.manage',
        iconKey: 'trash',
        keywords: ['spoilage', 'expired', 'damaged', 'staff meal', 'waste'],
      },
      {
        id: 'inv-audit',
        href: '/stock-audit',
        label: 'Closing & Stock Audit',
        description: 'Opening/closing counts, physical audit & ledger',
        permission: 'web.inventory.manage',
        iconKey: 'clipboard',
        keywords: ['opening', 'closing', 'physical', 'variance', 'ledger', 'audit'],
      },
      {
        id: 'inv-low',
        href: '/low-stock',
        label: 'Low Stock Alerts',
        description: 'Reorder alerts & expiring batches',
        permission: 'web.inventory.manage',
        iconKey: 'alert',
        keywords: ['reorder', 'shortage', 'critical', 'expiry'],
      },
      {
        id: 'inv-settings',
        href: '/inventory-settings',
        label: 'Inventory Settings',
        description: 'Tracking, costing, PO, audit & series controls',
        permission: 'web.settings.manage',
        iconKey: 'settings',
        keywords: ['settings', 'config', 'edit setting', 'period lock', 'coco', 'fofo'],
      },
    ],
  },
  {
    id: 'reports',
    label: 'Reports & GST',
    description: 'Revenue, tenders & Z-reports',
    iconKey: 'chart',
    group: 'Insights',
    matchPrefixes: ['/sales-summary', '/gst', '/tenders', '/z-reports'],
    children: [
      {
        id: 'rep-sales',
        href: '/sales-summary',
        label: 'Sales Summary',
        description: 'Revenue, tax & discount totals',
        permission: 'web.reports.view',
        iconKey: 'chart',
        keywords: ['revenue', 'gst', 'analytics'],
      },
      {
        id: 'rep-gst',
        href: '/gst',
        label: 'GST / GSTR-1',
        description: 'Table 13, B2B/B2C, Credit Notes & HSN',
        permission: 'web.reports.view',
        iconKey: 'file',
        keywords: ['gst', 'gstr1', 'table 13', 'hsn', 'sac', 'credit notes', 'filing'],
      },
      {
        id: 'rep-tenders',
        href: '/tenders',
        label: 'Tender Breakdown',
        description: 'Cash, UPI, Card & Khata totals',
        permission: 'web.reports.view',
        iconKey: 'wallet',
        keywords: ['payments', 'upi', 'cash', 'card'],
      },
      {
        id: 'rep-z',
        href: '/z-reports',
        label: 'Day-End (Z) Reports',
        description: 'Closed shifts & cash variance',
        permission: 'web.reports.view',
        iconKey: 'file',
        keywords: ['day end', 'z report', 'close', 'variance'],
      },
    ],
  },
  {
    id: 'crm',
    label: 'Guests & Khata',
    description: 'Customer profiles & credit ledger',
    iconKey: 'users',
    group: 'Insights',
    matchPrefixes: ['/guests', '/khata'],
    children: [
      {
        id: 'crm-guests',
        href: '/guests',
        label: 'Guest Directory',
        description: 'All synced guest profiles',
        permission: 'web.crm.manage',
        iconKey: 'users',
        keywords: ['customers', 'phone', 'crm'],
      },
      {
        id: 'crm-khata',
        href: '/khata',
        label: 'Khata Balances',
        description: 'House credit limits & dues',
        permission: 'web.crm.manage',
        iconKey: 'wallet',
        keywords: ['credit', 'ledger', 'dues', 'outstanding'],
      },
    ],
  },
  {
    id: 'staff',
    label: 'Team & Access',
    description: 'Universal users & RBAC permissions',
    iconKey: 'shield',
    group: 'Administration',
    matchPrefixes: ['/members', '/roles'],
    children: [
      {
        id: 'staff-members',
        href: '/members',
        label: 'Team Roster',
        description: 'Universal accounts across web & POS',
        permission: 'web.staff.manage',
        iconKey: 'users',
        keywords: ['employees', 'staff', 'users', 'login'],
      },
      {
        id: 'staff-roles',
        href: '/roles',
        label: 'Roles & Permissions',
        description: 'Web/POS access gates & limits',
        permission: 'web.staff.manage',
        iconKey: 'shield',
        keywords: ['rbac', 'access', 'permissions', 'limits'],
      },
    ],
  },
  {
    id: 'outlet-setup',
    label: 'Outlet Setup',
    description: 'Floorplan, billing & terminals',
    iconKey: 'settings',
    group: 'Administration',
    matchPrefixes: ['/tables', '/sections', '/billing', '/outlet', '/integrations', '/devices', '/link', '/license'],
    children: [
      {
        id: 'setup-outlet-profile',
        href: '/outlet',
        label: 'Outlet Profile & Modes',
        description: 'Restaurant preset, channels & terminal profiles',
        permission: 'web.settings.manage',
        iconKey: 'sliders',
        keywords: ['type', 'archetype', 'qsr', 'fine dine', 'cafe', 'bar', 'bakery', 'cloud kitchen', 'modes', 'channels'],
      },
      {
        id: 'setup-tables',
        href: '/tables',
        label: 'Tables',
        description: 'Dining tables & seating capacity',
        permission: 'web.floorplan.manage',
        iconKey: 'grid',
        keywords: ['tables', 'floorplan', 'dining', 'seats'],
      },
      {
        id: 'setup-sections',
        href: '/sections',
        label: 'Sections',
        description: 'Dining areas & display order',
        permission: 'web.floorplan.manage',
        iconKey: 'tag',
        keywords: ['sections', 'areas', 'floorplan', 'hall', 'rooftop'],
      },
      {
        id: 'setup-billing',
        href: '/billing',
        label: 'Billing Settings',
        description: 'GST mode, UPI QR & receipts',
        permission: 'web.settings.manage',
        iconKey: 'file',
        keywords: ['gst', 'receipt', 'upi', 'kot', 'print'],
      },
      {
        id: 'setup-integrations',
        href: '/integrations',
        label: 'Integrations',
        description: 'Payments, accounting, messaging & APIs',
        permission: 'web.settings.manage',
        iconKey: 'sliders',
        keywords: ['integrations', 'upi', 'edc', 'tally', 'zoho', 'whatsapp', 'sms', 'webhooks', 'api'],
      },
      {
        id: 'setup-devices',
        href: '/devices',
        label: 'Master Station',
        description: 'Paired billing PC & audit log',
        permission: 'web.devices.manage',
        iconKey: 'monitor',
        keywords: ['terminal', 'pos', 'pc', 'hardware'],
      },
      {
        id: 'setup-link',
        href: '/link',
        label: 'Link Terminal',
        description: 'Approve 6-char pairing code',
        permission: 'web.devices.manage',
        iconKey: 'link',
        keywords: ['pair', 'code', 'otp', 'connect'],
      },
      {
        id: 'setup-license',
        href: '/license',
        label: 'License',
        description: 'Plan status & billing history',
        permission: 'web.devices.manage',
        iconKey: 'badge',
        keywords: ['subscription', 'plan', 'renewal'],
      },
    ],
  },
];

export const NAV_ACCOUNT: NavLeafItem = {
  id: 'account',
  href: '/account',
  label: 'Account & Security',
  description: 'Profile, password & active sessions',
  iconKey: 'settings',
  keywords: ['password', 'sessions', 'profile', 'security'],
};

export function findActiveSection(
  pathname: string,
  sections: NavSection[],
): NavSection | null {
  for (const sec of sections) {
    if (
      sec.matchPrefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`)) ||
      sec.children.some((c) => pathname === c.href || pathname.startsWith(`${c.href}/`))
    ) {
      return sec;
    }
  }
  return null;
}

export function findActiveLeaf(
  pathname: string,
  sections: NavSection[],
): NavLeafItem | null {
  if (pathname === '/') {
    return NAV_HOME;
  }
  if (pathname === NAV_ACCOUNT.href || pathname.startsWith(`${NAV_ACCOUNT.href}/`)) {
    return NAV_ACCOUNT;
  }
  let best: NavLeafItem | null = null;
  for (const sec of sections) {
    for (const c of sec.children) {
      if (pathname === c.href) return c;
      if (pathname.startsWith(`${c.href}/`)) {
        if (!best || c.href.length > best.href.length) {
          best = c;
        }
      }
    }
  }
  return best;
}
