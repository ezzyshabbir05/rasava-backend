'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowUpDownIcon,
  Award01Icon,
  ComputerIcon,
  Link01Icon,
  Logout01Icon,
  Moon02Icon,
  Search01Icon,
  Settings01Icon,
  Sun03Icon,
} from '@hugeicons/core-free-icons';
import { signOutAction, switchActiveOutlet } from '@/app/actions/auth-actions';
import { Kbd } from '@/components/kino/kbd';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSection,
  SidebarMenuSectionTrigger,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarTrigger,
} from '@/components/kino/sidebar';
import {
  UserMenu,
  UserMenuContent,
  UserMenuGroup,
  UserMenuHeader,
  UserMenuItem,
  UserMenuItemIcon,
  UserMenuSeparator,
  UserMenuTrigger,
  UserMenuWorkspace,
  UserMenuWorkspaces,
} from '@/components/kino/user-menu';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import type { OutletAssignmentSummary } from '@/lib/authz';
import type { ShellCounts } from '@/lib/shell-queries';
import { CommandPalette, type SavedViewItem } from './command-palette';
import { findActiveLeaf, findActiveSection, type NavSection } from './nav-config';
import { NavIcon } from './nav-icons';

function getInitials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? '')
      .join('') || 'U'
  );
}

const GROUP_ORDER: NavSection['group'][] = [
  'Core',
  'Catalog & Stock',
  'Insights',
  'Administration',
];

const HUB_HREFS: Record<string, string> = {
  operations: '/operations',
  menu: '/menu',
  inventory: '/inventory',
  reports: '/reports',
  crm: '/crm',
};

export function AppShell({
  tenantName,
  planLabel,
  userName,
  userHandle,
  activeOutlet,
  assignments,
  canSwitchOutlets,
  showHome,
  sections,
  shellCounts,
  visibility,
  children,
}: {
  tenantName: string;
  planLabel: string;
  userName: string;
  userHandle: string;
  activeOutlet: OutletAssignmentSummary;
  assignments: OutletAssignmentSummary[];
  canSwitchOutlets: boolean;
  showHome: boolean;
  sections: NavSection[];
  shellCounts: ShellCounts;
  visibility: { kots: boolean; inventory: boolean };
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();

  const [commandOpen, setCommandOpen] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(() => {
    const matched = findActiveSection(pathname, sections);
    return matched ? { [matched.id]: true } : {};
  });

  // Auto-expand the section containing the current route on navigation
  useEffect(() => {
    const matched = findActiveSection(pathname, sections);
    if (matched) {
      setOpenSections((prev) => (prev[matched.id] ? prev : { ...prev, [matched.id]: true }));
    }
  }, [pathname, sections]);

  const activeLeaf = useMemo(() => findActiveLeaf(pathname, sections), [pathname, sections]);

  const groupedSections = useMemo(
    () =>
      GROUP_ORDER.map((group) => ({
        group,
        items: sections.filter((s) => s.group === group),
      })).filter((g) => g.items.length > 0),
    [sections],
  );

  const savedViews = useMemo<SavedViewItem[]>(() => {
    const list: SavedViewItem[] = [
      {
        id: 'sv-unpaid',
        label: 'Unpaid invoices',
        href: '/operations/invoices',
        count: shellCounts.unpaidInvoices,
        iconKey: 'file',
      },
      {
        id: 'sv-orders',
        label: 'Open orders',
        href: '/operations/orders',
        count: shellCounts.openOrders,
        iconKey: 'receipt',
      },
    ];
    if (visibility.kots) {
      list.push({
        id: 'sv-kots',
        label: 'Active KOTs',
        href: '/operations/kots',
        count: shellCounts.activeKots,
        iconKey: 'chef',
      });
    }
    if (visibility.inventory) {
      list.push({
        id: 'sv-low-stock',
        label: 'Low stock',
        href: '/inventory/low-stock',
        count: shellCounts.lowStock,
        iconKey: 'alert',
      });
    }
    return list;
  }, [shellCounts, visibility]);

  async function onOutletChange(nextOutletId: string) {
    if (nextOutletId === activeOutlet.outletId) return;
    await switchActiveOutlet(nextOutletId);
    router.refresh();
  }

  const initials = getInitials(userName);

  const outletMonogram = (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
      <Image
        src="/Rasava_Logo_Circle.svg"
        alt={tenantName}
        width={20}
        height={20}
        className="size-4.5 object-contain invert dark:invert-0"
      />
    </span>
  );

  return (
    <SidebarProvider>
      <div className="flex min-h-dvh w-full bg-sidebar text-sidebar-foreground">
        <Sidebar variant="inset" collapsible="icon" aria-label="Primary navigation">
          {/* Top Outlet / Plan Switcher */}
          <SidebarHeader>
            {canSwitchOutlets ? (
              <UserMenu>
                <UserMenuTrigger
                  render={
                    <SidebarMenuButton
                      size="lg"
                      tooltip={activeOutlet.tradeName}
                      className="w-full justify-between"
                    />
                  }
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {outletMonogram}
                    <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]/sidebar:hidden">
                      <span className="truncate text-xs font-semibold">
                        {activeOutlet.tradeName}
                      </span>
                      <span className="truncate text-[11px] text-muted-foreground">
                        {planLabel}
                      </span>
                    </span>
                  </span>
                  <HugeiconsIcon
                    icon={ArrowUpDownIcon}
                    className="size-3.5 shrink-0 text-muted-foreground group-data-[collapsible=icon]/sidebar:hidden"
                  />
                </UserMenuTrigger>
                <UserMenuContent align="start" className="w-60">
                  <UserMenuWorkspaces
                    value={activeOutlet.outletId}
                    onValueChange={(next) => void onOutletChange(String(next))}
                  >
                    {assignments.map((a) => (
                      <UserMenuWorkspace
                        key={a.outletId}
                        value={a.outletId}
                        description={a.title}
                        logo={
                          <span className="flex size-6 items-center justify-center rounded-md bg-muted text-[10px] font-semibold">
                            {getInitials(a.tradeName)}
                          </span>
                        }
                      >
                        {a.tradeName}
                      </UserMenuWorkspace>
                    ))}
                  </UserMenuWorkspaces>
                </UserMenuContent>
              </UserMenu>
            ) : (
              <SidebarMenuButton
                size="lg"
                tooltip={activeOutlet.tradeName}
                render={<Link href="/" />}
                className="w-full"
              >
                {outletMonogram}
                <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]/sidebar:hidden">
                  <span className="truncate text-xs font-semibold">
                    {activeOutlet.tradeName}
                  </span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    {planLabel}
                  </span>
                </span>
              </SidebarMenuButton>
            )}
          </SidebarHeader>

          {/* Main Distributed Hierarchical Navigation */}
          <SidebarContent>
            {showHome && (
              <SidebarGroup>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={pathname === '/'}
                      tooltip="Dashboard"
                      render={<Link href="/" />}
                    >
                      <NavIcon iconKey="home" />
                      <span>Dashboard</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroup>
            )}

            {groupedSections.map(({ group, items }) => (
              <SidebarGroup key={group}>
                <SidebarGroupLabel>{group}</SidebarGroupLabel>
                <SidebarMenu>
                  {items.map((sec) => {
                    const hubHref = HUB_HREFS[sec.id];
                    const sectionActive =
                      (hubHref && pathname === hubHref) ||
                      sec.children.some(
                        (c) => pathname === c.href || pathname.startsWith(`${c.href}/`),
                      );
                    const isOpen = Boolean(openSections[sec.id]);

                    return (
                      <SidebarMenuSection
                        key={sec.id}
                        open={isOpen}
                        onOpenChange={(next) =>
                          setOpenSections((prev) => ({ ...prev, [sec.id]: next }))
                        }
                      >
                        <SidebarMenuSectionTrigger
                          tooltip={sec.label}
                          className={
                            sectionActive
                              ? 'font-medium text-foreground'
                              : undefined
                          }
                        >
                          <NavIcon iconKey={sec.iconKey} />
                          <span>{sec.label}</span>
                        </SidebarMenuSectionTrigger>
                        <SidebarMenuSub>
                          {hubHref && (
                            <SidebarMenuSubItem>
                              <SidebarMenuSubButton
                                isActive={pathname === hubHref}
                                render={<Link href={hubHref} />}
                              >
                                <span>Overview</span>
                              </SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          )}
                          {sec.children.map((child) => {
                            const active =
                              child.href === '/reports'
                                ? pathname === '/reports'
                                : pathname === child.href ||
                                  pathname.startsWith(`${child.href}/`);
                            return (
                              <SidebarMenuSubItem key={child.id}>
                                <SidebarMenuSubButton
                                  isActive={active}
                                  render={<Link href={child.href} />}
                                >
                                  <span>{child.label}</span>
                                </SidebarMenuSubButton>
                              </SidebarMenuSubItem>
                            );
                          })}
                        </SidebarMenuSub>
                      </SidebarMenuSection>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroup>
            ))}

            {/* Saved Views (Live Count Pills) */}
            <SidebarGroup>
              <SidebarGroupLabel>Saved views</SidebarGroupLabel>
              <SidebarMenu>
                {savedViews.map((sv) => (
                  <SidebarMenuItem key={sv.id}>
                    <SidebarMenuButton
                      isActive={pathname === sv.href}
                      tooltip={`${sv.label} (${sv.count})`}
                      render={<Link href={sv.href} />}
                    >
                      <NavIcon iconKey={sv.iconKey} />
                      <span>{sv.label}</span>
                      <SidebarMenuBadge className="tabular-nums">
                        {sv.count}
                      </SidebarMenuBadge>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          </SidebarContent>

          {/* Bottom User Profile Menu (No goal progress card per spec) */}
          <SidebarFooter>
            <UserMenu>
              <UserMenuTrigger
                render={
                  <SidebarMenuButton
                    size="lg"
                    tooltip={userName}
                    className="w-full justify-between"
                  />
                }
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Avatar className="size-7 shrink-0">
                    <AvatarFallback className="text-[11px] font-semibold">
                      {initials}
                    </AvatarFallback>
                  </Avatar>
                  <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]/sidebar:hidden">
                    <span className="truncate text-xs font-semibold">{userName}</span>
                    <span className="truncate text-[11px] text-muted-foreground">
                      @{userHandle}
                    </span>
                  </span>
                </span>
                <HugeiconsIcon
                  icon={ArrowUpDownIcon}
                  className="size-3.5 shrink-0 text-muted-foreground group-data-[collapsible=icon]/sidebar:hidden"
                />
              </UserMenuTrigger>
              <UserMenuContent align="start" side="top" className="w-60">
                <UserMenuHeader
                  name={userName}
                  email={`@${userHandle} · ${activeOutlet.title}`}
                  avatar={
                    <Avatar className="size-8 shrink-0">
                      <AvatarFallback className="text-xs font-semibold">
                        {initials}
                      </AvatarFallback>
                    </Avatar>
                  }
                />
                <UserMenuSeparator />
                <UserMenuGroup>
                  <UserMenuItem render={<Link href="/settings" />}>
                    <UserMenuItemIcon>
                      <HugeiconsIcon icon={Settings01Icon} className="size-4" />
                    </UserMenuItemIcon>
                    Account &amp; Security
                  </UserMenuItem>
                  <UserMenuItem render={<Link href="/devices" />}>
                    <UserMenuItemIcon>
                      <HugeiconsIcon icon={ComputerIcon} className="size-4" />
                    </UserMenuItemIcon>
                    Master Station
                  </UserMenuItem>
                  <UserMenuItem render={<Link href="/link" />}>
                    <UserMenuItemIcon>
                      <HugeiconsIcon icon={Link01Icon} className="size-4" />
                    </UserMenuItemIcon>
                    Link Terminal
                  </UserMenuItem>
                  <UserMenuItem render={<Link href="/license" />}>
                    <UserMenuItemIcon>
                      <HugeiconsIcon icon={Award01Icon} className="size-4" />
                    </UserMenuItemIcon>
                    License
                  </UserMenuItem>
                </UserMenuGroup>
                <UserMenuSeparator />
                <UserMenuGroup>
                  <UserMenuItem
                    onSelect={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
                  >
                    <UserMenuItemIcon>
                      <HugeiconsIcon
                        icon={resolvedTheme === 'dark' ? Sun03Icon : Moon02Icon}
                        className="size-4"
                      />
                    </UserMenuItemIcon>
                    Switch to {resolvedTheme === 'dark' ? 'light' : 'dark'} mode
                  </UserMenuItem>
                </UserMenuGroup>
                <UserMenuSeparator />
                <UserMenuItem
                  className="text-destructive focus:bg-destructive/10 focus:text-destructive"
                  onSelect={() => {
                    void signOutAction();
                  }}
                >
                  <UserMenuItemIcon>
                    <HugeiconsIcon icon={Logout01Icon} className="size-4" />
                  </UserMenuItemIcon>
                  Sign out
                </UserMenuItem>
              </UserMenuContent>
            </UserMenu>
          </SidebarFooter>
        </Sidebar>

        {/* Rounded Inset Main Workspace Panel */}
        <SidebarInset className="flex min-w-0 flex-1 flex-col bg-background md:m-2 md:ml-0 md:rounded-xl md:border md:border-border/80 md:shadow-xs">
          <header className="sticky top-0 z-20 flex h-13 shrink-0 items-center justify-between gap-4 border-b border-border/70 bg-background/95 px-4 backdrop-blur md:rounded-t-xl sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <SidebarTrigger />
              <Separator orientation="vertical" className="data-[orientation=vertical]:h-4" />
              <h1 className="truncate text-sm font-semibold tracking-tight">
                {activeLeaf?.label ??
                  (pathname === '/operations'
                    ? 'Operations'
                    : pathname === '/menu'
                      ? 'Menu Management'
                      : pathname === '/inventory'
                        ? 'Inventory'
                        : pathname === '/crm'
                          ? 'Guests & Khata'
                          : 'Dashboard')}
              </h1>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCommandOpen(true)}
                className="h-8 w-44 justify-between gap-2 px-2.5 text-xs font-normal text-muted-foreground sm:w-60"
              >
                <span className="flex items-center gap-1.5 truncate">
                  <HugeiconsIcon icon={Search01Icon} className="size-3.5 shrink-0" />
                  <span className="truncate">Search</span>
                </span>
                <span className="hidden items-center gap-0.5 sm:inline-flex">
                  <Kbd>Ctrl</Kbd>
                  <Kbd>K</Kbd>
                </span>
              </Button>
            </div>
          </header>

          <div className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-4 sm:px-6 sm:py-5">
            {children}
          </div>
        </SidebarInset>
      </div>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        showHome={showHome}
        sections={sections}
        savedViews={savedViews}
        assignments={assignments}
        activeOutletId={activeOutlet.outletId}
        canSwitchOutlets={canSwitchOutlets}
      />
    </SidebarProvider>
  );
}
