import type { PermissionCode } from '@/lib/permissions';

export interface NavItem {
  href: string;
  label: string;
  permission?: PermissionCode;
  iconKey: string;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const DASHBOARD_NAV: NavGroup[] = [
  {
    label: 'Overview',
    items: [
      { href: '/', label: 'Dashboard', permission: 'web.overview.view', iconKey: 'home' },
      { href: '/operations', label: 'Live Operations', permission: 'web.operations.view', iconKey: 'receipt' },
    ],
  },
  {
    label: 'Catalog & Stock',
    items: [
      { href: '/menu', label: 'Menu Studio', permission: 'web.menu.manage', iconKey: 'menu' },
      { href: '/inventory', label: 'Inventory', permission: 'web.inventory.manage', iconKey: 'box' },
      { href: '/procurement', label: 'Procurement', permission: 'web.procurement.manage', iconKey: 'truck' },
    ],
  },
  {
    label: 'Insights & Guests',
    items: [
      { href: '/reports', label: 'Reports & GST', permission: 'web.reports.view', iconKey: 'chart' },
      { href: '/crm', label: 'Guests & Khata', permission: 'web.crm.manage', iconKey: 'users' },
    ],
  },
  {
    label: 'Team & Setup',
    items: [
      { href: '/staff', label: 'Team & Roles', permission: 'web.staff.manage', iconKey: 'shield' },
      { href: '/floorplan', label: 'Floorplan', permission: 'web.floorplan.manage', iconKey: 'grid' },
      { href: '/billing', label: 'Billing Settings', permission: 'web.settings.manage', iconKey: 'file' },
      { href: '/devices', label: 'Master Station', permission: 'web.devices.manage', iconKey: 'monitor' },
      { href: '/license', label: 'License', permission: 'web.devices.manage', iconKey: 'badge' },
      { href: '/settings', label: 'Account & Security', iconKey: 'settings' },
    ],
  },
];
