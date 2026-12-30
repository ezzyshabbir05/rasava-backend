'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  createSectionAction,
  createTableAction,
  toggleTableActiveAction,
} from '@/app/actions/floorplan-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export interface FloorSectionView {
  id: string;
  name: string;
  isActive: boolean;
}

export interface DiningTableView {
  id: string;
  sectionId: string | null;
  tableCode: string;
  seatCapacity: number | null;
  isActive: boolean;
}

export function FloorplanClient({
  outletId,
  sections,
  tables,
}: {
  outletId: string;
  sections: FloorSectionView[];
  tables: DiningTableView[];
}) {
  const router = useRouter();
  const [sectionName, setSectionName] = useState('');
  const [tableCode, setTableCode] = useState('');
  const [seats, setSeats] = useState('4');
  const [sectionId, setSectionId] = useState<string>(sections[0]?.id ?? 'none');

  async function onAddSection(e: React.FormEvent) {
    e.preventDefault();
    const res = await createSectionAction({ outletId, name: sectionName });
    if (!res.ok) return void toast.error(res.error);
    toast.success('Section added & synced to POS.');
    setSectionName('');
    router.refresh();
  }

  async function onAddTable(e: React.FormEvent) {
    e.preventDefault();
    const res = await createTableAction({
      outletId,
      sectionId: sectionId === 'none' ? null : sectionId,
      tableCode,
      seatCapacity: Number(seats) || 4,
    });
    if (!res.ok) return void toast.error(res.error);
    toast.success(res.message ?? 'Table added.');
    setTableCode('');
    router.refresh();
  }

  async function onToggle(t: DiningTableView) {
    const res = await toggleTableActiveAction(outletId, t.id, !t.isActive);
    if (!res.ok) return void toast.error(res.error);
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Add Section</CardTitle>
            <CardDescription>e.g. Main Hall, Rooftop, AC Lounge</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={onAddSection} className="flex gap-2">
              <Input
                value={sectionName}
                onChange={(e) => setSectionName(e.target.value)}
                placeholder="Section name"
                required
              />
              <Button type="submit">Add</Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Add Table</CardTitle>
            <CardDescription>Codes normalize to uppercase (e.g. T1, A2).</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={onAddTable} className="grid gap-2 sm:grid-cols-[1fr_1fr_80px_auto]">
              <Input
                value={tableCode}
                onChange={(e) => setTableCode(e.target.value)}
                placeholder="T1"
                maxLength={16}
                required
              />
              <Select value={sectionId} onValueChange={setSectionId}>
                <SelectTrigger>
                  <SelectValue placeholder="Section" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Unassigned</SelectItem>
                  {sections.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                type="number"
                min={1}
                max={50}
                value={seats}
                onChange={(e) => setSeats(e.target.value)}
                aria-label="Seats"
              />
              <Button type="submit">Add</Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {[...sections, { id: 'none', name: 'Unassigned', isActive: true }].map((sec) => {
          const secTables = tables.filter((t) => (t.sectionId ?? 'none') === sec.id);
          if (sec.id === 'none' && secTables.length === 0) return null;
          return (
            <Card key={sec.id}>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">{sec.name}</CardTitle>
                  <Badge variant="secondary">{secTables.length} table(s)</Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                {secTables.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No tables in this section yet.</p>
                ) : (
                  secTables.map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"
                    >
                      <div>
                        <span className="font-mono font-medium">{t.tableCode}</span>
                        <span className="ml-2 text-xs text-muted-foreground">
                          {t.seatCapacity ?? 0} seats
                        </span>
                      </div>
                      <Label className="flex items-center gap-2 text-xs font-normal">
                        <Switch checked={t.isActive} onCheckedChange={() => void onToggle(t)} />
                      </Label>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
