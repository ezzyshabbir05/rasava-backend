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
  | 'tag';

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
    label: 'Live Operations',
    description: 'Checks, prep tickets & invoices',
    iconKey: 'receipt',
    group: 'Core',
    matchPrefixes: ['/operations'],
    children: [
      {
        id: 'ops-orders',
        href: '/operations/orders',
        label: 'Orders',
        description: 'Open & completed guest checks',
        permission: 'web.operations.view',
        iconKey: 'receipt',
        keywords: ['checks', 'tables', 'dine-in', 'takeaway'],
      },
      {
        id: 'ops-kots',
        href: '/operations/kots',
        label: 'Kitchen (KOTs)',
        description: 'Live prep tickets by station',
        permission: 'web.operations.view',
        iconKey: 'chef',
        keywords: ['kitchen', 'tickets', 'kds', 'prep'],
      },
      {
        id: 'ops-invoices',
        href: '/operations/invoices',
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
    label: 'Menu Studio',
    description: 'Dishes, categories & availability',
    iconKey: 'menu',
    group: 'Catalog & Stock',
    matchPrefixes: ['/menu'],
    children: [
      {
        id: 'menu-dishes',
        href: '/menu/dishes',
        label: 'Dishes',
        description: 'Create & price menu items',
        permission: 'web.menu.manage',
        iconKey: 'menu',
        keywords: ['items', 'food', 'price', 'catalog'],
      },
      {
        id: 'menu-categories',
        href: '/menu/categories',
        label: 'Categories',
        description: 'Organize menu sections',
        permission: 'web.menu.manage',
        iconKey: 'tag',
        keywords: ['groups', 'starters', 'mains'],
      },
      {
        id: 'menu-availability',
        href: '/menu/availability',
        label: 'Availability',
        description: 'Quick 86 & stock toggles',
        permission: 'web.menu.manage',
        iconKey: 'sliders',
        keywords: ['86', 'out of stock', 'toggle', 'live'],
      },
    ],
  },
  {
    id: 'inventory',
    label: 'Inventory',
    description: 'Raw stock & reorder alerts',
    iconKey: 'box',
    group: 'Catalog & Stock',
    matchPrefixes: ['/inventory'],
    children: [
      {
        id: 'inv-items',
        href: '/inventory/items',
        label: 'Stock Items',
        description: 'All tracked raw materials',
        permission: 'web.inventory.manage',
        iconKey: 'box',
        keywords: ['ingredients', 'on hand', 'store'],
      },
      {
        id: 'inv-low',
        href: '/inventory/low-stock',
        label: 'Low Stock Alerts',
        description: 'Items at or below reorder level',
        permission: 'web.inventory.manage',
        iconKey: 'alert',
        keywords: ['reorder', 'shortage', 'critical'],
      },
    ],
  },
  {
    id: 'procurement',
    label: 'Procurement',
    description: 'Suppliers, POs & goods receipts',
    iconKey: 'truck',
    group: 'Catalog & Stock',
    matchPrefixes: ['/procurement'],
    children: [
      {
        id: 'proc-suppliers',
        href: '/procurement/suppliers',
        label: 'Suppliers',
        description: 'Vendor directory & terms',
        permission: 'web.procurement.manage',
        iconKey: 'users',
        keywords: ['vendors', 'contacts'],
      },
      {
        id: 'proc-orders',
        href: '/procurement/orders',
        label: 'Purchase Orders',
        description: 'Draft & issued POs',
        permission: 'web.procurement.manage',
        iconKey: 'file',
        keywords: ['po', 'orders', 'buy'],
      },
      {
        id: 'proc-grns',
        href: '/procurement/grns',
        label: 'Goods Receipts (GRN)',
        description: 'Received stock & payment status',
        permission: 'web.procurement.manage',
        iconKey: 'truck',
        keywords: ['grn', 'receiving', 'bills'],
      },
    ],
  },
  {
    id: 'reports',
    label: 'Reports & GST',
    description: 'Revenue, tenders & Z-reports',
    iconKey: 'chart',
    group: 'Insights',
    matchPrefixes: ['/reports'],
    children: [
      {
        id: 'rep-sales',
        href: '/reports/sales',
        label: 'Sales Summary',
        description: 'Revenue, tax & discount totals',
        permission: 'web.reports.view',
        iconKey: 'chart',
        keywords: ['revenue', 'gst', 'analytics'],
      },
      {
        id: 'rep-tenders',
        href: '/reports/tenders',
        label: 'Tender Breakdown',
        description: 'Cash, UPI, Card & Khata totals',
        permission: 'web.reports.view',
        iconKey: 'wallet',
        keywords: ['payments', 'upi', 'cash', 'card'],
      },
      {
        id: 'rep-z',
        href: '/reports/z-reports',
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
    matchPrefixes: ['/crm'],
    children: [
      {
        id: 'crm-guests',
        href: '/crm/guests',
        label: 'Guest Directory',
        description: 'All synced guest profiles',
        permission: 'web.crm.manage',
        iconKey: 'users',
        keywords: ['customers', 'phone', 'crm'],
      },
      {
        id: 'crm-khata',
        href: '/crm/khata',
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
    matchPrefixes: ['/staff'],
    children: [
      {
        id: 'staff-members',
        href: '/staff/members',
        label: 'Team Roster',
        description: 'Universal accounts across web & POS',
        permission: 'web.staff.manage',
        iconKey: 'users',
        keywords: ['employees', 'staff', 'users', 'login'],
      },
      {
        id: 'staff-roles',
        href: '/staff/roles',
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
    matchPrefixes: ['/floorplan', '/billing', '/devices', '/link', '/license'],
    children: [
      {
        id: 'setup-floorplan',
        href: '/floorplan',
        label: 'Floorplan',
        description: 'Dining sections & tables',
        permission: 'web.floorplan.manage',
        iconKey: 'grid',
        keywords: ['tables', 'sections', 'dining'],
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
  href: '/settings',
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

export interface Crumb {
  label: string;
  href?: string;
}

export function buildBreadcrumbs(
  pathname: string,
  sections: NavSection[],
): Crumb[] {
  if (pathname === '/') {
    return [{ label: 'Dashboard' }];
  }
  if (pathname === NAV_ACCOUNT.href || pathname.startsWith(`${NAV_ACCOUNT.href}/`)) {
    return [{ label: 'Home', href: '/' }, { label: NAV_ACCOUNT.label }];
  }
  const sec = findActiveSection(pathname, sections);
  if (!sec) {
    return [{ label: 'Home', href: '/' }];
  }
  const leaf = sec.children.find(
    (c) => pathname === c.href || pathname.startsWith(`${c.href}/`),
  );
  if (leaf) {
    return [
      { label: 'Home', href: '/' },
      { label: sec.label, href: sec.children[0]?.href },
      { label: leaf.label },
    ];
  }
  return [{ label: 'Home', href: '/' }, { label: sec.label }];
}
