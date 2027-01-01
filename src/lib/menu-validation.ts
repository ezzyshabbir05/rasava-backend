import { z } from 'zod';

export const ORDER_CHANNELS = ['DINE_IN', 'TAKEAWAY', 'DELIVERY'] as const;
export type OrderChannel = (typeof ORDER_CHANNELS)[number];

export const ORDER_CHANNEL_LABELS: Record<string, string> = {
  DINE_IN: 'Dine-In',
  TAKEAWAY: 'Takeaway',
  DELIVERY: 'Delivery',
};

export const orderChannelSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9_]{1,31}$/, 'Invalid order channel code.');

const HH_MM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const availabilityWindowSchema = z.object({
  /** ISO weekdays: 1 = Mon .. 7 = Sun. Empty/omitted means every day. */
  days: z.array(z.number().int().min(1).max(7)).optional(),
  start: z.string().regex(HH_MM_RE, 'Start time must be HH:MM (24-hour).'),
  end: z.string().regex(HH_MM_RE, 'End time must be HH:MM (24-hour).'),
});

export const scheduleWindowsSchema = z
  .array(availabilityWindowSchema)
  .min(1, 'Add at least one time window.')
  .max(14, 'At most 14 time windows per schedule.');

export const availabilityScheduleSchema = z.object({
  windows: scheduleWindowsSchema,
});

export type AvailabilityWindow = z.infer<typeof availabilityWindowSchema>;
export type AvailabilitySchedule = z.infer<typeof availabilityScheduleSchema>;

export const WEEKDAY_LABELS: Array<{ day: number; short: string; label: string }> = [
  { day: 1, short: 'Mon', label: 'Monday' },
  { day: 2, short: 'Tue', label: 'Tuesday' },
  { day: 3, short: 'Wed', label: 'Wednesday' },
  { day: 4, short: 'Thu', label: 'Thursday' },
  { day: 5, short: 'Fri', label: 'Friday' },
  { day: 6, short: 'Sat', label: 'Saturday' },
  { day: 7, short: 'Sun', label: 'Sunday' },
];

export const AUTO_RESTORE_PRESETS = [
  { value: 'MANUAL', label: 'Until turned on manually' },
  { value: '30M', label: '30 minutes' },
  { value: '1H', label: '1 hour' },
  { value: '2H', label: '2 hours' },
  { value: '4H', label: '4 hours' },
  { value: 'EOD', label: 'Next business day (cutoff hour)' },
  { value: 'TOMORROW', label: 'Tomorrow morning (06:00 IST)' },
  { value: 'CUSTOM', label: 'Custom date & time' },
] as const;

export function resolveAutoTurnOnAt(
  preset: string,
  now = new Date(),
  opts?: { dayCutoffHour?: number; customIso?: string | null },
): string | null {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  switch (preset) {
    case '30M':
      return new Date(now.getTime() + 30 * 60 * 1000).toISOString();
    case '1H':
      return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
    case '2H':
      return new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString();
    case '4H':
      return new Date(now.getTime() + 4 * 60 * 60 * 1000).toISOString();
    case 'EOD': {
      const cutoffHour = Math.max(0, Math.min(12, Math.floor(opts?.dayCutoffHour ?? 4)));
      const istNow = new Date(now.getTime() + istOffsetMs);
      let targetUtc =
        Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), cutoffHour, 0, 0) -
        istOffsetMs;
      if (targetUtc <= now.getTime()) {
        targetUtc =
          Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate() + 1, cutoffHour, 0, 0) -
          istOffsetMs;
      }
      return new Date(targetUtc).toISOString();
    }
    case 'TOMORROW': {
      // 06:00 IST = 00:30 UTC of the next IST calendar day
      const istNow = new Date(now.getTime() + istOffsetMs);
      const nextIstMorningUtc =
        Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate() + 1, 6, 0, 0) -
        istOffsetMs;
      return new Date(nextIstMorningUtc).toISOString();
    }
    case 'CUSTOM': {
      if (!opts?.customIso) return null;
      const d = new Date(opts.customIso);
      if (Number.isNaN(d.getTime()) || d.getTime() <= now.getTime()) return null;
      return d.toISOString();
    }
    default:
      return null;
  }
}

export function formatWindowsSummary(windows: AvailabilityWindow[] | null | undefined): string {
  if (!windows || windows.length === 0) return 'Always available';
  if (windows.length === 1) {
    const w = windows[0]!;
    const daysLabel =
      !w.days || w.days.length === 0 || w.days.length === 7
        ? 'Daily'
        : w.days
            .slice()
            .sort((a, b) => a - b)
            .map((d) => WEEKDAY_LABELS.find((x) => x.day === d)?.short ?? String(d))
            .join(', ');
    return `${daysLabel} · ${w.start}–${w.end}`;
  }
  return `${windows.length} time windows`;
}

export function formatScheduleSummary(schedule: AvailabilitySchedule | null | undefined): string {
  return formatWindowsSummary(schedule?.windows);
}

/** Checks whether a list of IST schedule windows is active right now (supports overnight windows). */
export function isWindowsActiveAt(
  windows: AvailabilityWindow[] | null | undefined,
  now = new Date(),
): boolean {
  if (!windows || windows.length === 0) return true;
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const ist = new Date(now.getTime() + istOffsetMs);
  const jsDay = ist.getUTCDay();
  const todayIso = jsDay === 0 ? 7 : jsDay;
  const prevIso = todayIso === 1 ? 7 : todayIso - 1;
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  const cur = `${hh}:${mm}`;

  return windows.some((w) => {
    const days = w.days && w.days.length > 0 ? w.days : null;
    const matchesDay = (d: number) => !days || days.includes(d);
    if (w.start === w.end) return matchesDay(todayIso);
    if (w.start < w.end) return matchesDay(todayIso) && cur >= w.start && cur < w.end;
    // Overnight window crossing midnight (e.g. 22:00–02:00)
    return (matchesDay(todayIso) && cur >= w.start) || (matchesDay(prevIso) && cur < w.end);
  });
}

export function isNoOpOverride(priceMinor: number | null, isVisible: boolean): boolean {
  return priceMinor === null && isVisible === true;
}

export function roundPriceMinor(rawMinor: number, stepRupees: number): number {
  const roundedMinor = Math.round(rawMinor);
  if (!stepRupees || stepRupees <= 0) return Math.max(0, roundedMinor);
  const stepMinor = stepRupees * 100;
  return Math.max(0, Math.round(roundedMinor / stepMinor) * stepMinor);
}

export function validateCardinality(
  minChoices: number,
  maxChoices: number | null,
): string | null {
  if (!Number.isInteger(minChoices) || minChoices < 0) {
    return 'Minimum choices must be 0 or greater.';
  }
  if (maxChoices !== null) {
    if (!Number.isInteger(maxChoices) || maxChoices < 1) {
      return 'Maximum choices must be at least 1.';
    }
    if (minChoices > maxChoices) {
      return 'Minimum choices cannot exceed maximum choices.';
    }
  }
  return null;
}

interface PgLikeError {
  code?: string;
  constraint?: string;
  cause?: PgLikeError;
}

export function getPgUniqueViolationMessage(err: unknown): string | null {
  const e = err as PgLikeError | null | undefined;
  const code = e?.code ?? e?.cause?.code;
  if (code !== '23505') return null;
  const constraint = (e?.constraint ?? e?.cause?.constraint ?? '').toLowerCase();
  if (constraint.includes('short_code')) {
    return 'This short code is already used by another active dish or variation.';
  }
  if (constraint.includes('barcode')) {
    return 'This barcode is already used by another active dish or variation.';
  }
  if (constraint.includes('addon_groups_outlet_lower_name')) {
    return 'An add-on group with this name already exists.';
  }
  if (constraint.includes('addon_options_group_lower_name')) {
    return 'An option with this name already exists in this group.';
  }
  if (constraint.includes('menu_schedules_outlet_lower_name')) {
    return 'A schedule with this name already exists.';
  }
  if (constraint.includes('variation_templates_outlet_dept_name')) {
    return 'This variation template already exists in that department.';
  }
  return 'A record with the same unique value already exists.';
}
