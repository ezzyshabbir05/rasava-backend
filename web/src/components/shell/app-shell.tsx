'use client';

import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Analytics01Icon,
  Award01Icon,
  ComputerIcon,
  DeliveryTruck01Icon,
  File01Icon,
  GridViewIcon,
  Home01Icon,
  Logout01Icon,
  Menu01Icon,
  Moon02Icon,
  PackageIcon,
  ReceiptDollarIcon,
  Restaurant01Icon,
  Settings01Icon,
  ShieldUserIcon,
  Sun03Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons';
import { cn } from '@/lib/utils';
import { switchActiveOutlet, signOutAction } from '@/app/actions/auth-actions';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { NavGroup } from './nav-config';
import type { OutletAssignmentSummary } from '@/lib/authz';
import { useState } from 'react';

const ICON_MAP = {
  home: Home01Icon,
  receipt: ReceiptDollarIcon,
  menu: Restaurant01Icon,
  box: PackageIcon,
  truck: DeliveryTruck01Icon,
  chart: Analytics01Icon,
  users: UserGroupIcon,
  shield: ShieldUserIcon,
  grid: GridViewIcon,
  file: File01Icon,
  monitor: ComputerIcon,
  badge: Award01Icon,
  settings: Settings01Icon,
} as const;

export function AppShell({
  tenantName,
  userName,
  userHandle,
  activeOutlet,
  assignments,
  navGroups,
  children,
}: {
  tenantName: string;
  userName: string;
  userHandle: string;
  activeOutlet: OutletAssignmentSummary;
  assignments: OutletAssignmentSummary[];
  navGroups: NavGroup[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);

  async function onOutletChange(nextOutletId: string) {
    if (nextOutletId === activeOutlet.outletId) return;
    await switchActiveOutlet(nextOutletId);
    router.refresh();
  }

  const sidebarContent = (
    <div className="flex h-full flex-col gap-4 p-4">
      <div className="flex items-center gap-2.5 px-1">
        <Image src="/Rasava_Logo_Circle.svg" alt="Rasava" width={28} height={28} />
        <div className="min-w-0">
          <div className="truncate font-serif text-sm font-semibold leading-tight">
            {tenantName}
          </div>
          <div className="truncate text-[11px] text-muted-foreground">Rasava Meridian</div>
        </div>
      </div>

      {assignments.length > 1 ? (
        <Select value={activeOutlet.outletId} onValueChange={onOutletChange}>
          <SelectTrigger className="h-9 bg-background text-xs">
            <SelectValue placeholder="Select outlet" />
          </SelectTrigger>
          <SelectContent>
            {assignments.map((a) => (
              <SelectItem key={a.outletId} value={a.outletId}>
                {a.tradeName} · {a.city}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <div className="rounded-lg border bg-background px-3 py-2 text-xs">
          <div className="truncate font-medium">{activeOutlet.tradeName}</div>
          <div className="truncate text-[11px] text-muted-foreground">
            {activeOutlet.outletCode} · {activeOutlet.city}
          </div>
        </div>
      )}

      <nav className="flex-1 space-y-5 overflow-y-auto pr-1">
        {navGroups.map((group) => (
          <div key={group.label} className="space-y-1">
            <div className="px-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              {group.label}
            </div>
            {group.items.map((item) => {
              const active =
                item.href === '/'
                  ? pathname === '/'
                  : pathname === item.href || pathname.startsWith(`${item.href}/`);
              const icon = ICON_MAP[item.iconKey as keyof typeof ICON_MAP] ?? Home01Icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className={cn(
                    'flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition-colors',
                    active
                      ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                      : 'text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground',
                  )}
                >
                  <HugeiconsIcon icon={icon} className="size-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="border-t pt-3">
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="min-w-0">
            <div className="truncate text-xs font-medium">{userName}</div>
            <div className="truncate text-[11px] text-muted-foreground">@{userHandle}</div>
          </div>
          <Badge variant="secondary" className="text-[10px]">
            {activeOutlet.roleName}
          </Badge>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-background">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-sidebar-border bg-sidebar lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-black/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative z-10 w-64 bg-sidebar shadow-xl">{sidebarContent}</aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b bg-background/95 px-4 backdrop-blur lg:px-6">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon-sm"
              className="lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open menu"
            >
              <HugeiconsIcon icon={Menu01Icon} className="size-5" />
            </Button>
            <span className="text-sm font-medium text-muted-foreground">
              {activeOutlet.tradeName}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
              aria-label="Toggle theme"
            >
              <HugeiconsIcon
                icon={resolvedTheme === 'dark' ? Sun03Icon : Moon02Icon}
                className="size-4"
              />
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm">
                  {userName}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuLabel>
                  <div className="text-xs font-medium text-foreground">{userName}</div>
                  <div className="text-[11px] font-normal text-muted-foreground">@{userHandle}</div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href="/settings">Account & Security</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/link">Link Master Station</Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => {
                    void signOutAction();
                  }}
                >
                  <HugeiconsIcon icon={Logout01Icon} className="size-4" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] flex-1 p-4 lg:p-6">{children}</main>
      </div>
    </div>
  );
}
