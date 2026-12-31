'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { AnimatePresence, motion } from 'motion/react';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  ComputerIcon,
  Link01Icon,
  Logout01Icon,
  Menu01Icon,
  Moon02Icon,
  Search01Icon,
  Settings01Icon,
  Sun03Icon,
  Award01Icon,
} from '@hugeicons/core-free-icons';
import { switchActiveOutlet, signOutAction } from '@/app/actions/auth-actions';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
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
import {
  buildBreadcrumbs,
  findActiveSection,
  NAV_ACCOUNT,
  type NavLeafItem,
  type NavSection,
} from './nav-config';
import { NavIcon } from './nav-icons';
import type { OutletAssignmentSummary } from '@/lib/authz';

function getInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('') || 'U';
}

const GROUP_ORDER: NavSection['group'][] = [
  'Core',
  'Catalog & Stock',
  'Insights',
  'Administration',
];

const SLIDE_SPRING = {
  type: 'tween' as const,
  duration: 0.2,
  ease: [0.22, 1, 0.36, 1] as [number, number, number, number],
};

export function AppShell({
  tenantName,
  userName,
  userHandle,
  activeOutlet,
  assignments,
  canSwitchOutlets,
  showHome,
  sections,
  children,
}: {
  tenantName: string;
  userName: string;
  userHandle: string;
  activeOutlet: OutletAssignmentSummary;
  assignments: OutletAssignmentSummary[];
  canSwitchOutlets: boolean;
  showHome: boolean;
  sections: NavSection[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [mobileOpen, setMobileOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeSectionId, setActiveSectionId] = useState<string | null>(
    () => findActiveSection(pathname, sections)?.id ?? null,
  );
  // +1 = drilling forward (right -> left), -1 = going back (left -> right)
  const [direction, setDirection] = useState<1 | -1>(1);

  // Sync drill-down level whenever URL changes directly (links, back/forward, refresh)
  useEffect(() => {
    const matched = findActiveSection(pathname, sections);
    if (matched) {
      if (matched.id !== activeSectionId) {
        setDirection(1);
        setActiveSectionId(matched.id);
      }
    } else if (pathname === '/' || pathname === '/settings') {
      if (activeSectionId !== null) {
        setDirection(-1);
        setActiveSectionId(null);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, sections]);

  // Keyboard shortcut: `/` focuses sidebar search when not typing in an input
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      searchInputRef.current?.focus();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const currentSection = useMemo(
    () => sections.find((s) => s.id === activeSectionId) ?? null,
    [sections, activeSectionId],
  );

  const breadcrumbs = useMemo(
    () => buildBreadcrumbs(pathname, sections),
    [pathname, sections],
  );

  const flatSearchItems = useMemo(() => {
    const list: Array<{ item: NavLeafItem; parentLabel?: string }> = [];
    if (showHome) {
      list.push({
        item: {
          id: 'home',
          href: '/',
          label: 'Dashboard',
          description: 'Outlet KPIs, station health & quick status',
          iconKey: 'home',
          keywords: ['overview', 'home', 'kpi', 'summary'],
        },
      });
    }
    for (const sec of sections) {
      for (const child of sec.children) {
        list.push({ item: child, parentLabel: sec.label });
      }
    }
    list.push({ item: NAV_ACCOUNT });
    return list;
  }, [sections, showHome]);

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return flatSearchItems.filter(({ item, parentLabel }) => {
      const hay = [
        item.label,
        item.description ?? '',
        parentLabel ?? '',
        ...(item.keywords ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [query, flatSearchItems]);

  const groupedSections = useMemo(
    () =>
      GROUP_ORDER.map((group) => ({
        group,
        items: sections.filter((s) => s.group === group),
      })).filter((g) => g.items.length > 0),
    [sections],
  );

  function drillInto(sectionId: string) {
    setDirection(1);
    setActiveSectionId(sectionId);
    setQuery('');
  }

  function goBack() {
    setDirection(-1);
    setActiveSectionId(null);
  }

  async function onOutletChange(nextOutletId: string) {
    if (nextOutletId === activeOutlet.outletId) return;
    await switchActiveOutlet(nextOutletId);
    router.refresh();
  }

  const initials = getInitials(userName);

  const sidebarInner = (
    <div className="flex h-full flex-col">
      {/* Brand Logo */}
      <div className="flex h-14 shrink-0 items-center border-b border-sidebar-border px-4">
        <Link href="/" className="flex items-center" onClick={() => setMobileOpen(false)}>
          <Image
            src="/Logo.svg"
            alt={tenantName}
            width={479}
            height={135}
            priority
            className="h-6 w-auto dark:invert"
          />
        </Link>
      </div>

      {/* Outlet Switcher (shown only when multi-outlet access is enabled & user has 2+ web outlets) */}
      {canSwitchOutlets && (
        <div className="shrink-0 px-3 pt-3">
          <Select value={activeOutlet.outletId} onValueChange={onOutletChange}>
            <SelectTrigger>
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
        </div>
      )}

      {/* Sidebar Search Bar */}
      <div className="shrink-0 px-3 pt-3 pb-1">
        <div className="relative">
          <HugeiconsIcon
            icon={Search01Icon}
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchInputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search pages…"
            aria-label="Search navigation"
            className="pr-9 pl-9"
          />
          {query ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute top-1/2 right-1 -translate-y-1/2"
            >
              <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
            </Button>
          ) : (
            <kbd className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 rounded border bg-muted px-1.5 py-0.5 font-mono text-xs leading-none text-muted-foreground">
              /
            </kbd>
          )}
        </div>
      </div>

      {/* Navigation Body (Search results OR Animated Cloudflare drill-down) */}
      <div className="relative flex-1 overflow-x-hidden overflow-y-auto px-3 py-3">
        {query.trim() ? (
          <motion.div
            key="search-results"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.14 }}
            className="space-y-1"
          >
            <div className="px-2 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Results ({searchResults.length})
            </div>
            {searchResults.length === 0 ? (
              <div className="px-2 py-6 text-center text-xs text-muted-foreground">
                No pages match &ldquo;{query.trim()}&rdquo;
              </div>
            ) : (
              searchResults.map(({ item, parentLabel }) => {
                const active =
                  item.href === '/'
                    ? pathname === '/'
                    : pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <Button
                    key={item.id}
                    asChild
                    size="sm"
                    variant={active ? 'secondary' : 'ghost'}
                    className="h-auto w-full justify-start py-1.5 text-left"
                  >
                    <Link
                      href={item.href}
                      onClick={() => {
                        setQuery('');
                        setMobileOpen(false);
                      }}
                    >
                      <NavIcon iconKey={item.iconKey} className="mt-0.5 size-4 shrink-0 self-start" />
                      <div className="min-w-0">
                        <div className="truncate leading-tight">{item.label}</div>
                        {parentLabel && (
                          <div className="truncate text-xs font-normal text-muted-foreground">
                            {parentLabel}
                          </div>
                        )}
                      </div>
                    </Link>
                  </Button>
                );
              })
            )}
          </motion.div>
        ) : (
          <AnimatePresence mode="wait" initial={false} custom={direction}>
            {currentSection === null ? (
              <motion.nav
                key="root-level"
                custom={direction}
                initial={{ opacity: 0, x: direction > 0 ? 22 : -22 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: direction > 0 ? -22 : 22 }}
                transition={SLIDE_SPRING}
                className="space-y-4"
              >
                {showHome && (
                  <div className="space-y-0.5">
                    <Button
                      asChild
                      size="sm"
                      variant={pathname === '/' ? 'secondary' : 'ghost'}
                      className="w-full justify-start"
                    >
                      <Link href="/" onClick={() => setMobileOpen(false)}>
                        <NavIcon iconKey="home" />
                        <span className="truncate">Dashboard</span>
                      </Link>
                    </Button>
                  </div>
                )}

                {groupedSections.map(({ group, items }) => (
                  <div key={group} className="space-y-0.5">
                    <div className="px-3 pb-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                      {group}
                    </div>
                    {items.map((sec) => {
                      const containsActive = sec.children.some(
                        (c) => pathname === c.href || pathname.startsWith(`${c.href}/`),
                      );
                      return (
                        <Button
                          key={sec.id}
                          type="button"
                          size="sm"
                          variant={containsActive ? 'secondary' : 'ghost'}
                          className="group w-full justify-between"
                          onClick={() => drillInto(sec.id)}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <NavIcon iconKey={sec.iconKey} />
                            <span className="truncate">{sec.label}</span>
                          </span>
                          <HugeiconsIcon
                            icon={ArrowRight01Icon}
                            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5"
                          />
                        </Button>
                      );
                    })}
                  </div>
                ))}
              </motion.nav>
            ) : (
              <motion.nav
                key={`section-${currentSection.id}`}
                custom={direction}
                initial={{ opacity: 0, x: direction > 0 ? 22 : -22 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: direction > 0 ? -22 : 22 }}
                transition={SLIDE_SPRING}
                className="space-y-2"
              >
                {/* Cloudflare-style Back button */}
                <Button
                  type="button"
                  size="sm"
                  variant="default"
                  className="group w-full justify-start"
                  onClick={goBack}
                >
                  <HugeiconsIcon
                    icon={ArrowLeft01Icon}
                    className="size-4 shrink-0 transition-transform duration-150 group-hover:-translate-x-0.5"
                  />
                  <span className="truncate">Back to home</span>
                </Button>

                {/* Child Links */}
                <div className="space-y-0.5">
                  {currentSection.children.map((child) => {
                    const active =
                      pathname === child.href || pathname.startsWith(`${child.href}/`);
                    return (
                      <Button
                        key={child.id}
                        asChild
                        size="sm"
                        variant={active ? 'secondary' : 'ghost'}
                        className="w-full justify-start"
                      >
                        <Link href={child.href} onClick={() => setMobileOpen(false)}>
                          <NavIcon iconKey={child.iconKey} />
                          <span className="truncate">{child.label}</span>
                        </Link>
                      </Button>
                    );
                  })}
                </div>
              </motion.nav>
            )}
          </AnimatePresence>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex min-h-dvh w-full">
      {/* Non-collapsible fixed desktop sidebar (application-shell-01 frame) */}
      <aside className="hidden w-[272px] shrink-0 border-r border-sidebar-border bg-sidebar text-sidebar-foreground lg:block">
        <div className="sticky top-0 h-dvh">{sidebarInner}</div>
      </aside>

      {/* Mobile slide-over drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
              onClick={() => setMobileOpen(false)}
            />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={SLIDE_SPRING}
              className="relative z-10 h-dvh w-[272px] border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-xl"
            >
              {sidebarInner}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* Right Column: Sticky Header + Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-4 px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <Button
                variant="ghost"
                size="icon-sm"
                className="lg:hidden"
                onClick={() => setMobileOpen(true)}
                aria-label="Open navigation"
              >
                <HugeiconsIcon icon={Menu01Icon} className="size-5" />
              </Button>
              <Separator
                orientation="vertical"
                className="hidden data-[orientation=vertical]:h-4 sm:block lg:hidden"
              />
              <Breadcrumb className="min-w-0">
                <BreadcrumbList className="flex-nowrap overflow-hidden">
                  {breadcrumbs.map((crumb, idx) => {
                    const isLast = idx === breadcrumbs.length - 1;
                    return (
                      <Fragment key={`${crumb.label}-${idx}`}>
                        {idx > 0 && <BreadcrumbSeparator />}
                        <BreadcrumbItem className="min-w-0 truncate">
                          {isLast || !crumb.href ? (
                            <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
                          ) : (
                            <BreadcrumbLink asChild>
                              <Link href={crumb.href} className="truncate">
                                {crumb.label}
                              </Link>
                            </BreadcrumbLink>
                          )}
                        </BreadcrumbItem>
                      </Fragment>
                    );
                  })}
                </BreadcrumbList>
              </Breadcrumb>
            </div>

            <div className="flex shrink-0 items-center gap-2">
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

              {/* Profile dropdown modeled after @ss-blocks/application-shell-01 */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" className="relative rounded-full">
                    <Avatar>
                      <AvatarFallback>{initials}</AvatarFallback>
                    </Avatar>
                    <span className="absolute right-0 bottom-0 block size-2 rounded-full bg-success ring-2 ring-background" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuLabel className="p-0 font-normal">
                    <div className="flex items-center gap-2.5 px-2 py-1.5 text-left text-sm">
                      <div className="relative shrink-0">
                        <Avatar>
                          <AvatarFallback>{initials}</AvatarFallback>
                        </Avatar>
                        <span className="absolute right-0 bottom-0 block size-2 rounded-full bg-success ring-2 ring-popover" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold">{userName}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          @{userHandle} · {activeOutlet.title}
                        </div>
                      </div>
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link href="/settings">
                      <HugeiconsIcon icon={Settings01Icon} className="size-4" />
                      Account &amp; Security
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/devices">
                      <HugeiconsIcon icon={ComputerIcon} className="size-4" />
                      Master Station
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/link">
                      <HugeiconsIcon icon={Link01Icon} className="size-4" />
                      Link Terminal
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/license">
                      <HugeiconsIcon icon={Award01Icon} className="size-4" />
                      License
                    </Link>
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
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6">
          {children}
        </main>
      </div>
    </div>
  );
}
