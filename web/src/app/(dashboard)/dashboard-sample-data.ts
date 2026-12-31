export type TimeframeKey = 'today' | 'yesterday' | '7d' | '30d';

export type OrderChannel = 'Dine In' | 'Take Away' | 'Delivery';

export interface KpiCardData {
  id: 'totalSales' | 'dineIn' | 'takeAway' | 'delivery';
  label: string;
  amountMinor: number;
  orderCount: number;
  deltaPct: number;
  avgOrderMinor: number;
  sparkline: number[];
}

export interface RevenuePoint {
  label: string;
  dineIn: number; // rupees (for direct chart axis readability)
  takeAway: number;
  delivery: number;
  orders: number;
}

export interface RecentOrderRow {
  orderNo: string;
  channel: OrderChannel;
  source: string;
  itemsCount: number;
  amountMinor: number;
  status: 'Settled' | 'Open' | 'Billed' | 'Preparing';
  timeLabel: string;
}

export interface PaymentMixDatum {
  method: string;
  amount: number; // rupees
  count: number;
}

export interface SettlementRow {
  batchId: string;
  provider: string;
  grossMinor: number;
  feeMinor: number;
  netMinor: number;
  status: 'Settled' | 'Processing' | 'On Hold';
  dateLabel: string;
}

export interface VirtualOutletRow {
  id: string;
  brandName: string;
  platform: string;
  orders: number;
  revenueMinor: number;
  avgPrepMins: number;
  status: 'Live' | 'Busy' | 'Paused';
}

export interface NotAccountedRow {
  refNo: string;
  channel: OrderChannel | 'Online';
  reason: 'Pending Settlement' | 'Sync Queued' | 'Aggregator Hold' | 'Void Dispute';
  amountMinor: number;
  ageLabel: string;
  note: string;
}

export interface InsightItem {
  id: string;
  title: string;
  description: string;
  countLabel: string;
  severity: 'warning' | 'info' | 'destructive';
  href: string;
  ctaLabel: string;
}

export interface OrderStatsData {
  successOrders: number;
  cancelledOrders: number;
  complimentaryOrders: number;
  tableTurnAroundMinutes: number;
}

export interface DashboardDataset {
  label: string;
  compareLabel: string;
  lastSyncedLabel: string;
  kpis: KpiCardData[];
  revenueSeries: RevenuePoint[];
  orders: RecentOrderRow[];
  paymentMix: PaymentMixDatum[];
  settlements: SettlementRow[];
  virtualOutlets: VirtualOutletRow[];
  notAccounted: NotAccountedRow[];
  orderStats: OrderStatsData;
}

export const TIMEFRAME_OPTIONS: Array<{ value: TimeframeKey; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7d', label: 'Last 7 Days' },
  { value: '30d', label: 'Last 30 Days' },
];

export const DASHBOARD_INSIGHTS: InsightItem[] = [
  {
    id: 'missing-descriptions',
    title: 'Items missing description',
    description: 'Add short dish descriptions to improve conversion on Dine In QR & online menus.',
    countLabel: '18 items',
    severity: 'warning',
    href: '/menu/dishes',
    ctaLabel: 'Fix descriptions',
  },
  {
    id: 'missing-photos',
    title: 'Items missing photos',
    description: 'Menu items with photos see higher order rates across aggregators and kiosks.',
    countLabel: '24 items',
    severity: 'warning',
    href: '/menu/dishes',
    ctaLabel: 'Upload photos',
  },
  {
    id: 'ecommerce-tcs',
    title: 'Visibility of tax deducted by e-commerce',
    description: 'Verify whether TCS deducted by Swiggy / Zomato reflects accurately on your GST invoices.',
    countLabel: 'Review',
    severity: 'info',
    href: '/billing',
    ctaLabel: 'Check billing rules',
  },
  {
    id: 'low-stock',
    title: 'Raw materials below reorder level',
    description: 'Paneer, Basmati Rice & Cooking Cream are nearing minimum par stock thresholds.',
    countLabel: '3 items',
    severity: 'destructive',
    href: '/inventory/low-stock',
    ctaLabel: 'View low stock',
  },
];

export const DASHBOARD_DATASETS: Record<TimeframeKey, DashboardDataset> = {
  today: {
    label: 'Today',
    compareLabel: 'vs yesterday',
    lastSyncedLabel: 'Order synced 6m ago · POS synced 1m ago',
    kpis: [
      {
        id: 'totalSales',
        label: 'Total Sales',
        amountMinor: 12_485_000,
        orderCount: 148,
        deltaPct: 12.4,
        avgOrderMinor: 84_358,
        sparkline: [4200, 6800, 14500, 18900, 12600, 15200, 24100, 28550],
      },
      {
        id: 'dineIn',
        label: 'Dine In',
        amountMinor: 6_420_000,
        orderCount: 62,
        deltaPct: 8.6,
        avgOrderMinor: 103_548,
        sparkline: [1200, 2400, 8200, 10800, 5600, 6400, 14200, 15400],
      },
      {
        id: 'takeAway',
        label: 'Take Away',
        amountMinor: 2_315_000,
        orderCount: 41,
        deltaPct: 4.2,
        avgOrderMinor: 56_463,
        sparkline: [1400, 2100, 2600, 3100, 2800, 3600, 3400, 4150],
      },
      {
        id: 'delivery',
        label: 'Delivery',
        amountMinor: 3_750_000,
        orderCount: 45,
        deltaPct: 21.3,
        avgOrderMinor: 83_333,
        sparkline: [1600, 2300, 3700, 5000, 4200, 5200, 6500, 9000],
      },
    ],
    revenueSeries: [
      { label: '10 AM', dineIn: 1200, takeAway: 1400, delivery: 1600, orders: 8 },
      { label: '12 PM', dineIn: 6800, takeAway: 2400, delivery: 3200, orders: 19 },
      { label: '2 PM', dineIn: 11200, takeAway: 3300, delivery: 5100, orders: 26 },
      { label: '4 PM', dineIn: 4800, takeAway: 2800, delivery: 3900, orders: 14 },
      { label: '6 PM', dineIn: 7900, takeAway: 3900, delivery: 5800, orders: 21 },
      { label: '8 PM', dineIn: 15800, takeAway: 4600, delivery: 8400, orders: 31 },
      { label: '10 PM', dineIn: 16500, takeAway: 4750, delivery: 9500, orders: 29 },
    ],
    orders: [
      { orderNo: 'INV-1482', channel: 'Dine In', source: 'Table T-04', itemsCount: 6, amountMinor: 164_000, status: 'Open', timeLabel: '2m ago' },
      { orderNo: 'INV-1481', channel: 'Delivery', source: 'Zomato #9821', itemsCount: 4, amountMinor: 92_500, status: 'Preparing', timeLabel: '5m ago' },
      { orderNo: 'INV-1480', channel: 'Take Away', source: 'Counter 1', itemsCount: 2, amountMinor: 48_000, status: 'Settled', timeLabel: '11m ago' },
      { orderNo: 'INV-1479', channel: 'Delivery', source: 'Swiggy #4410', itemsCount: 5, amountMinor: 118_000, status: 'Settled', timeLabel: '18m ago' },
      { orderNo: 'INV-1478', channel: 'Dine In', source: 'Table R-02', itemsCount: 8, amountMinor: 242_000, status: 'Billed', timeLabel: '24m ago' },
      { orderNo: 'INV-1477', channel: 'Take Away', source: 'QR Pickup', itemsCount: 3, amountMinor: 61_500, status: 'Settled', timeLabel: '31m ago' },
    ],
    paymentMix: [
      { method: 'UPI', amount: 54200, count: 69 },
      { method: 'Aggregator', amount: 31800, count: 38 },
      { method: 'Card', amount: 21450, count: 21 },
      { method: 'Cash', amount: 14100, count: 16 },
      { method: 'Khata', amount: 3300, count: 4 },
    ],
    settlements: [
      { batchId: 'STL-20261231-UPI', provider: 'Razorpay UPI', grossMinor: 5_420_000, feeMinor: 0, netMinor: 5_420_000, status: 'Settled', dateLabel: 'Today · 1:45 PM' },
      { batchId: 'STL-20261231-ZOM', provider: 'Zomato Payout', grossMinor: 1_840_000, feeMinor: 331_200, netMinor: 1_508_800, status: 'Processing', dateLabel: 'ETA Tomorrow' },
      { batchId: 'STL-20261231-SWG', provider: 'Swiggy Payout', grossMinor: 1_340_000, feeMinor: 254_600, netMinor: 1_085_400, status: 'Processing', dateLabel: 'ETA Tomorrow' },
      { batchId: 'STL-20261231-POS', provider: 'Card Terminal', grossMinor: 2_145_000, feeMinor: 36_465, netMinor: 2_108_535, status: 'Settled', dateLabel: 'Today · 11:30 AM' },
    ],
    virtualOutlets: [
      { id: 'direct', brandName: 'Rasava Direct', platform: 'Dine In / Web', orders: 76, revenueMinor: 7_240_000, avgPrepMins: 18, status: 'Live' },
      { id: 'biryani', brandName: 'Biryani House', platform: 'Zomato / Swiggy', orders: 38, revenueMinor: 2_980_000, avgPrepMins: 22, status: 'Busy' },
      { id: 'tandoor', brandName: 'Tandoor Box', platform: 'Swiggy', orders: 22, revenueMinor: 1_540_000, avgPrepMins: 19, status: 'Live' },
      { id: 'chaat', brandName: 'Chaat Express', platform: 'Zomato', orders: 12, revenueMinor: 725_000, avgPrepMins: 11, status: 'Live' },
    ],
    notAccounted: [
      { refNo: 'ORD-1482', channel: 'Dine In', reason: 'Pending Settlement', amountMinor: 164_000, ageLabel: '24m', note: 'Open check at Table T-04' },
      { refNo: 'ZOM-9788', channel: 'Online', reason: 'Aggregator Hold', amountMinor: 84_500, ageLabel: '3h', note: 'Customer partial refund dispute' },
      { refNo: 'POS-1463', channel: 'Take Away', reason: 'Sync Queued', amountMinor: 52_000, ageLabel: '12m', note: 'Waiting on secondary terminal sync' },
      { refNo: 'INV-1449', channel: 'Dine In', reason: 'Void Dispute', amountMinor: 112_000, ageLabel: '5h', note: 'Awaiting manager PIN verification' },
    ],
    orderStats: {
      successOrders: 142,
      cancelledOrders: 4,
      complimentaryOrders: 2,
      tableTurnAroundMinutes: 42,
    },
  },

  yesterday: {
    label: 'Yesterday',
    compareLabel: 'vs day before',
    lastSyncedLabel: 'Closed day-end at 11:58 PM · Z-Report verified',
    kpis: [
      { id: 'totalSales', label: 'Total Sales', amountMinor: 11_108_000, orderCount: 134, deltaPct: -3.1, avgOrderMinor: 82_895, sparkline: [3900, 5600, 12900, 16200, 11400, 13900, 21800, 25380] },
      { id: 'dineIn', label: 'Dine In', amountMinor: 5_912_000, orderCount: 58, deltaPct: -1.8, avgOrderMinor: 101_931, sparkline: [1400, 2200, 7400, 9900, 5100, 6200, 12900, 14020] },
      { id: 'takeAway', label: 'Take Away', amountMinor: 2_221_000, orderCount: 39, deltaPct: 2.5, avgOrderMinor: 56_949, sparkline: [1100, 1900, 2400, 2900, 2700, 3100, 3900, 4210] },
      { id: 'delivery', label: 'Delivery', amountMinor: 2_975_000, orderCount: 37, deltaPct: -8.4, avgOrderMinor: 80_405, sparkline: [1400, 1500, 3100, 3400, 3600, 4600, 5000, 7150] },
    ],
    revenueSeries: [
      { label: '10 AM', dineIn: 1400, takeAway: 1100, delivery: 1400, orders: 7 },
      { label: '12 PM', dineIn: 6200, takeAway: 2200, delivery: 2700, orders: 17 },
      { label: '2 PM', dineIn: 10400, takeAway: 3100, delivery: 4100, orders: 23 },
      { label: '4 PM', dineIn: 4500, takeAway: 2500, delivery: 3200, orders: 12 },
      { label: '6 PM', dineIn: 7600, takeAway: 3800, delivery: 4800, orders: 20 },
      { label: '8 PM', dineIn: 14100, takeAway: 4500, delivery: 6400, orders: 27 },
      { label: '10 PM', dineIn: 14920, takeAway: 5010, delivery: 7150, orders: 28 },
    ],
    orders: [
      { orderNo: 'INV-1334', channel: 'Dine In', source: 'Table T-09', itemsCount: 7, amountMinor: 198_000, status: 'Settled', timeLabel: '11:42 PM' },
      { orderNo: 'INV-1333', channel: 'Delivery', source: 'Swiggy #4218', itemsCount: 3, amountMinor: 76_000, status: 'Settled', timeLabel: '11:18 PM' },
      { orderNo: 'INV-1332', channel: 'Take Away', source: 'Counter 2', itemsCount: 2, amountMinor: 42_500, status: 'Settled', timeLabel: '10:55 PM' },
      { orderNo: 'INV-1331', channel: 'Dine In', source: 'Table T-01', itemsCount: 5, amountMinor: 141_000, status: 'Settled', timeLabel: '10:34 PM' },
    ],
    paymentMix: [
      { method: 'UPI', amount: 47800, count: 61 },
      { method: 'Aggregator', amount: 26900, count: 33 },
      { method: 'Card', amount: 19400, count: 19 },
      { method: 'Cash', amount: 13880, count: 17 },
      { method: 'Khata', amount: 3100, count: 4 },
    ],
    settlements: [
      { batchId: 'STL-20261230-UPI', provider: 'Razorpay UPI', grossMinor: 4_780_000, feeMinor: 0, netMinor: 4_780_000, status: 'Settled', dateLabel: 'Dec 30' },
      { batchId: 'STL-20261230-ZOM', provider: 'Zomato Payout', grossMinor: 1_510_000, feeMinor: 271_800, netMinor: 1_238_200, status: 'Settled', dateLabel: 'Dec 30' },
      { batchId: 'STL-20261230-SWG', provider: 'Swiggy Payout', grossMinor: 1_180_000, feeMinor: 224_200, netMinor: 955_800, status: 'On Hold', dateLabel: 'KYC check' },
    ],
    virtualOutlets: [
      { id: 'direct', brandName: 'Rasava Direct', platform: 'Dine In / Web', orders: 69, revenueMinor: 6_450_000, avgPrepMins: 17, status: 'Live' },
      { id: 'biryani', brandName: 'Biryani House', platform: 'Zomato / Swiggy', orders: 34, revenueMinor: 2_610_000, avgPrepMins: 21, status: 'Live' },
      { id: 'tandoor', brandName: 'Tandoor Box', platform: 'Swiggy', orders: 20, revenueMinor: 1_380_000, avgPrepMins: 20, status: 'Live' },
      { id: 'chaat', brandName: 'Chaat Express', platform: 'Zomato', orders: 11, revenueMinor: 668_000, avgPrepMins: 12, status: 'Paused' },
    ],
    notAccounted: [
      { refNo: 'SWG-4102', channel: 'Online', reason: 'Aggregator Hold', amountMinor: 69_000, ageLabel: '1d', note: 'Missing delivery confirmation photo' },
    ],
    orderStats: {
      successOrders: 129,
      cancelledOrders: 3,
      complimentaryOrders: 2,
      tableTurnAroundMinutes: 44,
    },
  },

  '7d': {
    label: 'Last 7 Days',
    compareLabel: 'vs previous 7 days',
    lastSyncedLabel: 'Aggregated across 7 closed business days',
    kpis: [
      { id: 'totalSales', label: 'Total Sales', amountMinor: 89_420_000, orderCount: 1042, deltaPct: 14.8, avgOrderMinor: 85_815, sparkline: [108000, 114000, 121000, 119000, 146000, 161200, 125000] },
      { id: 'dineIn', label: 'Dine In', amountMinor: 47_650_000, orderCount: 448, deltaPct: 11.2, avgOrderMinor: 106_361, sparkline: [58000, 61000, 65000, 64000, 79000, 86500, 63000] },
      { id: 'takeAway', label: 'Take Away', amountMinor: 16_240_000, orderCount: 286, deltaPct: 6.4, avgOrderMinor: 56_783, sparkline: [19500, 21000, 22400, 21800, 26000, 28700, 23000] },
      { id: 'delivery', label: 'Delivery', amountMinor: 25_530_000, orderCount: 308, deltaPct: 24.1, avgOrderMinor: 82_890, sparkline: [30500, 32000, 33600, 33200, 41000, 46000, 39000] },
    ],
    revenueSeries: [
      { label: 'Mon', dineIn: 58000, takeAway: 19500, delivery: 30500, orders: 128 },
      { label: 'Tue', dineIn: 61000, takeAway: 21000, delivery: 32000, orders: 134 },
      { label: 'Wed', dineIn: 65000, takeAway: 22400, delivery: 33600, orders: 141 },
      { label: 'Thu', dineIn: 64000, takeAway: 21800, delivery: 33200, orders: 139 },
      { label: 'Fri', dineIn: 79000, takeAway: 26000, delivery: 41000, orders: 168 },
      { label: 'Sat', dineIn: 86500, takeAway: 28700, delivery: 46000, orders: 184 },
      { label: 'Sun', dineIn: 63000, takeAway: 23000, delivery: 39000, orders: 148 },
    ],
    orders: [
      { orderNo: 'INV-1482', channel: 'Dine In', source: 'Table T-04', itemsCount: 6, amountMinor: 164_000, status: 'Open', timeLabel: 'Today' },
      { orderNo: 'INV-1410', channel: 'Delivery', source: 'Zomato #9411', itemsCount: 5, amountMinor: 142_000, status: 'Settled', timeLabel: 'Sat' },
      { orderNo: 'INV-1378', channel: 'Dine In', source: 'Table R-05', itemsCount: 9, amountMinor: 312_000, status: 'Settled', timeLabel: 'Fri' },
      { orderNo: 'INV-1304', channel: 'Take Away', source: 'Corporate Pack', itemsCount: 12, amountMinor: 285_000, status: 'Settled', timeLabel: 'Thu' },
    ],
    paymentMix: [
      { method: 'UPI', amount: 392000, count: 478 },
      { method: 'Aggregator', amount: 228000, count: 274 },
      { method: 'Card', amount: 151200, count: 152 },
      { method: 'Cash', amount: 98400, count: 112 },
      { method: 'Khata', amount: 24600, count: 26 },
    ],
    settlements: [
      { batchId: 'WK52-UPI', provider: 'Razorpay UPI', grossMinor: 39_200_000, feeMinor: 0, netMinor: 39_200_000, status: 'Settled', dateLabel: 'Dec 25–31' },
      { batchId: 'WK52-ZOM', provider: 'Zomato Payout', grossMinor: 12_900_000, feeMinor: 2_322_000, netMinor: 10_578_000, status: 'Settled', dateLabel: 'Dec 25–31' },
      { batchId: 'WK52-SWG', provider: 'Swiggy Payout', grossMinor: 9_900_000, feeMinor: 1_881_000, netMinor: 8_019_000, status: 'Processing', dateLabel: 'ETA Jan 2' },
    ],
    virtualOutlets: [
      { id: 'direct', brandName: 'Rasava Direct', platform: 'Dine In / Web', orders: 540, revenueMinor: 51_200_000, avgPrepMins: 18, status: 'Live' },
      { id: 'biryani', brandName: 'Biryani House', platform: 'Zomato / Swiggy', orders: 264, revenueMinor: 21_400_000, avgPrepMins: 21, status: 'Busy' },
      { id: 'tandoor', brandName: 'Tandoor Box', platform: 'Swiggy', orders: 148, revenueMinor: 10_820_000, avgPrepMins: 19, status: 'Live' },
      { id: 'chaat', brandName: 'Chaat Express', platform: 'Zomato', orders: 90, revenueMinor: 6_000_000, avgPrepMins: 12, status: 'Live' },
    ],
    notAccounted: [
      { refNo: 'ORD-1482', channel: 'Dine In', reason: 'Pending Settlement', amountMinor: 164_000, ageLabel: '24m', note: 'Open check at Table T-04' },
      { refNo: 'ZOM-9788', channel: 'Online', reason: 'Aggregator Hold', amountMinor: 84_500, ageLabel: '3h', note: 'Partial refund dispute' },
      { refNo: 'SWG-4102', channel: 'Online', reason: 'Aggregator Hold', amountMinor: 69_000, ageLabel: '1d', note: 'Delivery confirmation missing' },
      { refNo: 'INV-1291', channel: 'Dine In', reason: 'Void Dispute', amountMinor: 148_000, ageLabel: '2d', note: 'Post-KOT void review' },
    ],
    orderStats: {
      successOrders: 1004,
      cancelledOrders: 24,
      complimentaryOrders: 14,
      tableTurnAroundMinutes: 43,
    },
  },

  '30d': {
    label: 'Last 30 Days',
    compareLabel: 'vs previous 30 days',
    lastSyncedLabel: 'Monthly preview · 30 business days',
    kpis: [
      { id: 'totalSales', label: 'Total Sales', amountMinor: 368_900_000, orderCount: 4312, deltaPct: 18.2, avgOrderMinor: 85_552, sparkline: [780000, 845000, 912000, 968000, 1084000] },
      { id: 'dineIn', label: 'Dine In', amountMinor: 196_400_000, orderCount: 1860, deltaPct: 15.6, avgOrderMinor: 105_591, sparkline: [420000, 455000, 498000, 524000, 581000] },
      { id: 'takeAway', label: 'Take Away', amountMinor: 68_100_000, orderCount: 1188, deltaPct: 9.8, avgOrderMinor: 57_323, sparkline: [148000, 159000, 169000, 178000, 195000] },
      { id: 'delivery', label: 'Delivery', amountMinor: 104_400_000, orderCount: 1264, deltaPct: 28.4, avgOrderMinor: 82_595, sparkline: [212000, 231000, 245000, 266000, 308000] },
    ],
    revenueSeries: [
      { label: 'W1', dineIn: 420000, takeAway: 148000, delivery: 212000, orders: 912 },
      { label: 'W2', dineIn: 455000, takeAway: 159000, delivery: 231000, orders: 994 },
      { label: 'W3', dineIn: 498000, takeAway: 169000, delivery: 245000, orders: 1088 },
      { label: 'W4', dineIn: 591000, takeAway: 205000, delivery: 356000, orders: 1318 },
    ],
    orders: [
      { orderNo: 'INV-4312', channel: 'Dine In', source: 'Table T-04', itemsCount: 6, amountMinor: 164_000, status: 'Open', timeLabel: 'Dec 31' },
      { orderNo: 'INV-4120', channel: 'Delivery', source: 'Zomato #9012', itemsCount: 8, amountMinor: 218_000, status: 'Settled', timeLabel: 'Dec 28' },
      { orderNo: 'INV-3880', channel: 'Take Away', source: 'Party Order', itemsCount: 18, amountMinor: 495_000, status: 'Settled', timeLabel: 'Dec 24' },
    ],
    paymentMix: [
      { method: 'UPI', amount: 1620000, count: 1984 },
      { method: 'Aggregator', amount: 940000, count: 1126 },
      { method: 'Card', amount: 618000, count: 612 },
      { method: 'Cash', amount: 405000, count: 482 },
      { method: 'Khata', amount: 106000, count: 108 },
    ],
    settlements: [
      { batchId: 'DEC-UPI', provider: 'Razorpay UPI', grossMinor: 162_000_000, feeMinor: 0, netMinor: 162_000_000, status: 'Settled', dateLabel: 'Dec 2026' },
      { batchId: 'DEC-ZOM', provider: 'Zomato Payout', grossMinor: 53_400_000, feeMinor: 9_612_000, netMinor: 43_788_000, status: 'Settled', dateLabel: 'Dec 2026' },
      { batchId: 'DEC-SWG', provider: 'Swiggy Payout', grossMinor: 40_600_000, feeMinor: 7_714_000, netMinor: 32_886_000, status: 'Processing', dateLabel: 'Dec 2026' },
    ],
    virtualOutlets: [
      { id: 'direct', brandName: 'Rasava Direct', platform: 'Dine In / Web', orders: 2210, revenueMinor: 210_400_000, avgPrepMins: 18, status: 'Live' },
      { id: 'biryani', brandName: 'Biryani House', platform: 'Zomato / Swiggy', orders: 1086, revenueMinor: 88_200_000, avgPrepMins: 22, status: 'Live' },
      { id: 'tandoor', brandName: 'Tandoor Box', platform: 'Swiggy', orders: 624, revenueMinor: 44_900_000, avgPrepMins: 19, status: 'Live' },
      { id: 'chaat', brandName: 'Chaat Express', platform: 'Zomato', orders: 392, revenueMinor: 25_400_000, avgPrepMins: 12, status: 'Live' },
    ],
    notAccounted: [
      { refNo: 'ZOM-9788', channel: 'Online', reason: 'Aggregator Hold', amountMinor: 84_500, ageLabel: '3h', note: 'Partial refund dispute' },
      { refNo: 'SWG-4102', channel: 'Online', reason: 'Aggregator Hold', amountMinor: 69_000, ageLabel: '1d', note: 'Delivery confirmation missing' },
      { refNo: 'INV-3112', channel: 'Dine In', reason: 'Void Dispute', amountMinor: 225_000, ageLabel: '9d', note: 'Pending owner sign-off' },
    ],
    orderStats: {
      successOrders: 4168,
      cancelledOrders: 92,
      complimentaryOrders: 52,
      tableTurnAroundMinutes: 41,
    },
  },
};
