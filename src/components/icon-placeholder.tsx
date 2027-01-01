'use client';

import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  CancelCircleIcon,
  ComputerIcon,
  Moon02Icon,
  MoreHorizontalIcon,
  Search01Icon,
  SidebarLeftIcon,
  Sun03Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';

const HUGEICON_MAP = {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  CancelCircleIcon,
  ComputerIcon,
  Moon02Icon,
  MoreHorizontalIcon,
  Search01Icon,
  SidebarLeftIcon,
  Sun03Icon,
  Tick02Icon,
} as const;

export function IconPlaceholder({
  hugeicons,
  className,
  'aria-hidden': ariaHidden,
}: {
  lucide?: string;
  tabler?: string;
  hugeicons?: string;
  phosphor?: string;
  remixicon?: string;
  className?: string;
  'aria-hidden'?: boolean;
}) {
  const icon =
    hugeicons && hugeicons in HUGEICON_MAP
      ? HUGEICON_MAP[hugeicons as keyof typeof HUGEICON_MAP]
      : ArrowUpRight01Icon;

  return <HugeiconsIcon icon={icon} className={className} aria-hidden={ariaHidden} />;
}
