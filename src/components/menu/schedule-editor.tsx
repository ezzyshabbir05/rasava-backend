'use client';

import { HugeiconsIcon } from '@hugeicons/react';
import { Add01Icon, Delete02Icon } from '@hugeicons/core-free-icons';
import {
  WEEKDAY_LABELS,
  type AvailabilitySchedule,
  type AvailabilityWindow,
} from '@/lib/menu-validation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function ScheduleEditor({
  value,
  onChange,
  label = 'Availability schedule',
}: {
  value: AvailabilitySchedule | null;
  onChange: (next: AvailabilitySchedule | null) => void;
  label?: string;
}) {
  const windows = value?.windows ?? [];

  function addWindow() {
    onChange({
      windows: [...windows, { days: [1, 2, 3, 4, 5, 6, 7], start: '09:00', end: '22:00' }],
    });
  }

  function updateWindow(idx: number, patch: Partial<AvailabilityWindow>) {
    const next = windows.map((w, i) => (i === idx ? { ...w, ...patch } : w));
    onChange({ windows: next });
  }

  function toggleDay(idx: number, day: number) {
    const w = windows[idx];
    if (!w) return;
    const cur = w.days && w.days.length > 0 ? w.days : [1, 2, 3, 4, 5, 6, 7];
    const next = cur.includes(day) ? cur.filter((d) => d !== day) : [...cur, day].sort((a, b) => a - b);
    updateWindow(idx, { days: next.length === 0 ? [day] : next });
  }

  function removeWindow(idx: number) {
    const next = windows.filter((_, i) => i !== idx);
    onChange(next.length === 0 ? null : { windows: next });
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="space-y-0.5">
          <Label>{label}</Label>
          <p className="text-xs text-muted-foreground">
            {windows.length === 0
              ? 'Always available (24×7).'
              : 'Times are evaluated in IST. Overnight windows (e.g. 22:00–02:00) are supported.'}
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={addWindow}>
          <HugeiconsIcon icon={Add01Icon} />
          Add window
        </Button>
      </div>

      {windows.map((w, idx) => {
        const activeDays = w.days && w.days.length > 0 ? w.days : [1, 2, 3, 4, 5, 6, 7];
        return (
          <div key={idx} className="space-y-2.5 rounded-lg border p-3">
            <div className="flex items-center gap-2">
              <Input
                type="time"
                value={w.start}
                aria-label="Start time"
                onChange={(e) => updateWindow(idx, { start: e.target.value })}
              />
              <span className="text-xs text-muted-foreground">to</span>
              <Input
                type="time"
                value={w.end}
                aria-label="End time"
                onChange={(e) => updateWindow(idx, { end: e.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Remove time window"
                onClick={() => removeWindow(idx)}
              >
                <HugeiconsIcon icon={Delete02Icon} />
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAY_LABELS.map((d) => {
                const selected = activeDays.includes(d.day);
                return (
                  <Button
                    key={d.day}
                    type="button"
                    size="xs"
                    variant={selected ? 'default' : 'outline'}
                    onClick={() => toggleDay(idx, d.day)}
                  >
                    {d.short}
                  </Button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
