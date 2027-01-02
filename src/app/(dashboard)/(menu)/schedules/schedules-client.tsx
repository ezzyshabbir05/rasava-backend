'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { HugeiconsIcon } from '@hugeicons/react';
import { Add01Icon, Delete02Icon, Edit02Icon } from '@hugeicons/core-free-icons';
import {
  createMenuScheduleAction,
  deleteMenuScheduleAction,
  updateMenuScheduleAction,
} from '@/app/actions/menu-actions';
import {
  formatWindowsSummary,
  isWindowsActiveAt,
  type AvailabilitySchedule,
  type AvailabilityWindow,
} from '@/lib/menu-validation';
import { ScheduleEditor } from '@/components/menu/schedule-editor';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface ScheduleRow {
  id: string;
  name: string;
  windows: AvailabilityWindow[];
  categoryCount: number;
  dishCount: number;
  variationCount: number;
}

function formatUsage(s: ScheduleRow): string | null {
  const parts: string[] = [];
  if (s.categoryCount > 0) {
    parts.push(`${s.categoryCount} ${s.categoryCount === 1 ? 'category' : 'categories'}`);
  }
  if (s.dishCount > 0) {
    parts.push(`${s.dishCount} ${s.dishCount === 1 ? 'dish' : 'dishes'}`);
  }
  if (s.variationCount > 0) {
    parts.push(`${s.variationCount} ${s.variationCount === 1 ? 'variation' : 'variations'}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function SchedulesClient({
  outletId,
  schedules,
}: {
  outletId: string;
  schedules: ScheduleRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [schedOpen, setSchedOpen] = useState(false);
  const [editingSched, setEditingSched] = useState<ScheduleRow | null>(null);
  const [schedName, setSchedName] = useState('');
  const [schedValue, setSchedValue] = useState<AvailabilitySchedule | null>({
    windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: '09:00', end: '22:00' }],
  });

  function openCreateSchedule() {
    setEditingSched(null);
    setSchedName('');
    setSchedValue({
      windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: '09:00', end: '22:00' }],
    });
    setSchedOpen(true);
  }

  function openEditSchedule(s: ScheduleRow) {
    setEditingSched(s);
    setSchedName(s.name);
    setSchedValue({ windows: s.windows });
    setSchedOpen(true);
  }

  function handleSaveSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!schedName.trim() || !schedValue || schedValue.windows.length === 0) {
      toast.error('Enter a schedule name and at least one time window.');
      return;
    }
    startTransition(async () => {
      const res = editingSched
        ? await updateMenuScheduleAction({
            outletId,
            scheduleId: editingSched.id,
            name: schedName.trim(),
            windows: schedValue.windows,
          })
        : await createMenuScheduleAction({
            outletId,
            name: schedName.trim(),
            windows: schedValue.windows,
          });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setSchedOpen(false);
      toast.success(res.message ?? 'Schedule saved.');
      router.refresh();
    });
  }

  function handleDeleteSchedule(scheduleId: string) {
    startTransition(async () => {
      const res = await deleteMenuScheduleAction(outletId, scheduleId);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? 'Schedule removed.');
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Define reusable dayparts once (e.g. Breakfast, Dinner, Weekend Brunch) and assign them to
          categories, dishes, or variations.
        </p>
        <Button onClick={openCreateSchedule}>
          <HugeiconsIcon icon={Add01Icon} />
          New schedule
        </Button>
      </div>

      {schedules.length === 0 ? (
        <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">
          No timing schedules yet. All menu items are currently available 24×7.
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {schedules.map((s) => {
            const activeNow = isWindowsActiveAt(s.windows);
            const usage = formatUsage(s);
            return (
              <Card key={s.id}>
                <CardHeader>
                  <CardTitle>{s.name}</CardTitle>
                  <CardDescription>{formatWindowsSummary(s.windows)}</CardDescription>
                  <CardAction className="flex items-center gap-0.5">
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      disabled={isPending}
                      onClick={() => openEditSchedule(s)}
                      aria-label={`Edit ${s.name}`}
                    >
                      <HugeiconsIcon icon={Edit02Icon} className="text-muted-foreground" />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      disabled={isPending}
                      onClick={() => handleDeleteSchedule(s.id)}
                      aria-label={`Remove ${s.name}`}
                    >
                      <HugeiconsIcon icon={Delete02Icon} className="text-muted-foreground" />
                    </Button>
                  </CardAction>
                </CardHeader>
                <CardContent className="flex flex-wrap items-center gap-2">
                  <Badge variant={activeNow ? 'success' : 'secondary'}>
                    {activeNow ? 'Active now' : 'Outside hours'}
                  </Badge>
                  {usage ? (
                    <span className="text-xs text-muted-foreground">{usage}</span>
                  ) : (
                    <span className="text-xs text-muted-foreground">Not assigned yet</span>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={schedOpen} onOpenChange={setSchedOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingSched ? 'Edit schedule' : 'Create schedule'}</DialogTitle>
            <DialogDescription>
              Updates apply immediately to every category, dish, and variation linked to this
              schedule.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveSchedule} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="sched-name">Schedule name</Label>
              <Input
                id="sched-name"
                value={schedName}
                onChange={(e) => setSchedName(e.target.value)}
                placeholder="Breakfast, Lunch, Weekend Brunch"
                required
              />
            </div>
            <ScheduleEditor
              value={schedValue}
              onChange={setSchedValue}
              label="Time windows (IST)"
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSchedOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isPending || !schedName.trim() || !schedValue?.windows.length}
              >
                {editingSched ? 'Save schedule' : 'Create schedule'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
