'use client';

import { HugeiconsIcon } from '@hugeicons/react';
import {
  Alert02Icon,
  Analytics01Icon,
  Award01Icon,
  ChefHatIcon,
  ComputerIcon,
  DeliveryTruck01Icon,
  File01Icon,
  GridViewIcon,
  Home01Icon,
  Link01Icon,
  PackageIcon,
  ReceiptDollarIcon,
  Restaurant01Icon,
  Settings01Icon,
  ShieldUserIcon,
  SlidersHorizontalIcon,
  Tag01Icon,
  UserGroupIcon,
  Wallet01Icon,
} from '@hugeicons/core-free-icons';
import type { NavIconKey } from './nav-config';

const MAP = {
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
  link: Link01Icon,
  badge: Award01Icon,
  settings: Settings01Icon,
  sliders: SlidersHorizontalIcon,
  alert: Alert02Icon,
  wallet: Wallet01Icon,
  chef: ChefHatIcon,
  tag: Tag01Icon,
} as const;

export function NavIcon({
  iconKey,
  className = 'size-4 shrink-0',
}: {
  iconKey: NavIconKey;
  className?: string;
}) {
  return <HugeiconsIcon icon={MAP[iconKey] ?? Home01Icon} className={className} />;
}
