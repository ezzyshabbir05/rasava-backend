'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ComputerIcon,
  Moon02Icon,
  Store01Icon,
  Sun03Icon,
} from '@hugeicons/core-free-icons';
import { switchActiveOutlet } from '@/app/actions/auth-actions';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandHint,
  CommandInput,
  CommandItem,
  CommandItemIcon,
  CommandItemText,
  CommandList,
  CommandSeparator,
} from '@/components/kino/command';
import type { OutletAssignmentSummary } from '@/lib/authz';
import { NAV_ACCOUNT, NAV_HOME, type NavSection } from './nav-config';
import { NavIcon } from './nav-icons';

export interface SavedViewItem {
  id: string;
  label: string;
  href: string;
  count: number;
  iconKey: 'receipt' | 'chef' | 'file' | 'alert';
}

export function CommandPalette({
  open,
  onOpenChange,
  showHome,
  sections,
  savedViews,
  assignments,
  activeOutletId,
  canSwitchOutlets,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  showHome: boolean;
  sections: NavSection[];
  savedViews: SavedViewItem[];
  assignments: OutletAssignmentSummary[];
  activeOutletId: string;
  canSwitchOutlets: boolean;
}) {
  const router = useRouter();
  const { setTheme } = useTheme();

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  function navigate(href: string) {
    onOpenChange(false);
    router.push(href);
  }

  async function selectOutlet(outletId: string) {
    onOpenChange(false);
    if (outletId === activeOutletId) return;
    await switchActiveOutlet(outletId);
    router.refresh();
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search Rasava">
      <Command aria-label="Command menu">
        <CommandInput placeholder="Search pages, reports, outlets, or actions…" />
        <CommandList>
          <CommandEmpty>No matching pages or commands.</CommandEmpty>

          <CommandGroup>
            <CommandGroupLabel>Quick access</CommandGroupLabel>
            {showHome && (
              <CommandItem
                value="Dashboard overview home kpi"
                onSelect={() => navigate(NAV_HOME.href)}
              >
                <CommandItemIcon>
                  <NavIcon iconKey="home" />
                </CommandItemIcon>
                <CommandItemText>Dashboard</CommandItemText>
              </CommandItem>
            )}
            {savedViews.map((sv) => (
              <CommandItem
                key={sv.id}
                value={`${sv.label} saved view queue`}
                onSelect={() => navigate(sv.href)}
              >
                <CommandItemIcon>
                  <NavIcon iconKey={sv.iconKey} />
                </CommandItemIcon>
                <CommandItemText>{sv.label}</CommandItemText>
                <span className="ms-auto rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                  {sv.count}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>

          {sections.map((sec) => (
            <CommandGroup key={sec.id}>
              <CommandSeparator />
              <CommandGroupLabel>{sec.label}</CommandGroupLabel>
              {sec.children.map((child) => (
                <CommandItem
                  key={child.id}
                  value={`${sec.label} ${child.label} ${child.description ?? ''} ${(child.keywords ?? []).join(' ')}`}
                  onSelect={() => navigate(child.href)}
                >
                  <CommandItemIcon>
                    <NavIcon iconKey={child.iconKey} />
                  </CommandItemIcon>
                  <CommandItemText>
                    <span>{child.label}</span>
                  </CommandItemText>
                </CommandItem>
              ))}
            </CommandGroup>
          ))}

          {canSwitchOutlets && assignments.length > 1 && (
            <CommandGroup>
              <CommandSeparator />
              <CommandGroupLabel>Switch outlet</CommandGroupLabel>
              {assignments.map((a) => (
                <CommandItem
                  key={a.outletId}
                  value={`outlet switch ${a.tradeName} ${a.title}`}
                  onSelect={() => void selectOutlet(a.outletId)}
                >
                  <CommandItemIcon>
                    <HugeiconsIcon icon={Store01Icon} className="size-4" />
                  </CommandItemIcon>
                  <CommandItemText>{a.tradeName}</CommandItemText>
                  {a.outletId === activeOutletId && (
                    <span className="ms-auto text-[11px] text-muted-foreground">Active</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          )}

          <CommandGroup>
            <CommandSeparator />
            <CommandGroupLabel>Preferences &amp; account</CommandGroupLabel>
            <CommandItem value="theme light mode" onSelect={() => { onOpenChange(false); setTheme('light'); }}>
              <CommandItemIcon>
                <HugeiconsIcon icon={Sun03Icon} className="size-4" />
              </CommandItemIcon>
              <CommandItemText>Light theme</CommandItemText>
            </CommandItem>
            <CommandItem value="theme dark mode" onSelect={() => { onOpenChange(false); setTheme('dark'); }}>
              <CommandItemIcon>
                <HugeiconsIcon icon={Moon02Icon} className="size-4" />
              </CommandItemIcon>
              <CommandItemText>Dark theme</CommandItemText>
            </CommandItem>
            <CommandItem value="theme system auto" onSelect={() => { onOpenChange(false); setTheme('system'); }}>
              <CommandItemIcon>
                <HugeiconsIcon icon={ComputerIcon} className="size-4" />
              </CommandItemIcon>
              <CommandItemText>System theme</CommandItemText>
            </CommandItem>
            <CommandItem
              value={`${NAV_ACCOUNT.label} password security profile`}
              onSelect={() => navigate(NAV_ACCOUNT.href)}
            >
              <CommandItemIcon>
                <NavIcon iconKey={NAV_ACCOUNT.iconKey} />
              </CommandItemIcon>
              <CommandItemText>{NAV_ACCOUNT.label}</CommandItemText>
            </CommandItem>
          </CommandGroup>
        </CommandList>
        <CommandFooter>
          <CommandHint keys={['↑', '↓']}>Navigate</CommandHint>
          <CommandHint keys={['Enter']}>Open</CommandHint>
          <CommandHint keys={['Esc']}>Close</CommandHint>
        </CommandFooter>
      </Command>
    </CommandDialog>
  );
}
