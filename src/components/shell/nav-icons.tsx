'use client';

import { HugeiconsIcon } from '@hugeicons/react';
import {
  Alert02Icon,
  Analytics01Icon,
  ArrowLeftRightIcon,
  Award01Icon,
  ChefHatIcon,
  ClipboardIcon,
  Clock01Icon,
  ComputerIcon,
  Delete02Icon,
  DeliveryTruck01Icon,
  FactoryIcon,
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
  Store01Icon,
  Tag01Icon,
  UserGroupIcon,
  Wallet01Icon,
  WeightScale01Icon,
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
  transfer: ArrowLeftRightIcon,
  scale: WeightScale01Icon,
  trash: Delete02Icon,
  clipboard: ClipboardIcon,
  clock: Clock01Icon,
  factory: FactoryIcon,
  store: Store01Icon,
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
