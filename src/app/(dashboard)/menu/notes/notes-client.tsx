'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { HugeiconsIcon } from '@hugeicons/react';
import { Add01Icon, Cancel01Icon } from '@hugeicons/core-free-icons';
import { createNotePresetAction, deleteNotePresetAction } from '@/app/actions/menu-management-actions';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function NotesPresetsClient({
  outletId,
  presets,
}: {
  outletId: string;
  presets: Array<{ id: string; label: string }>;
}) {
  const router = useRouter();
  const [label, setLabel] = useState('');
  const [pendingDelete, setPendingDelete] = useState<{ id: string; label: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!label.trim()) return;
    startTransition(async () => {
      const res = await createNotePresetAction({ outletId, label: label.trim() });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setLabel('');
      toast.success(res.message ?? 'Suggestion added.');
      router.refresh();
    });
  }

  function handleRemove(presetId: string) {
    startTransition(async () => {
      const res = await deleteNotePresetAction(outletId, presetId);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? 'Suggestion removed.');
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <form onSubmit={handleAdd} className="flex w-full max-w-lg items-center gap-2">
        <Input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Add a suggestion (e.g. Less spicy, No onion, Extra crispy)"
          maxLength={120}
        />
        <Button type="submit" disabled={isPending || !label.trim()}>
          <HugeiconsIcon icon={Add01Icon} />
          Add
        </Button>
      </form>

      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {presets.length} active {presets.length === 1 ? 'suggestion' : 'suggestions'}
        </p>

        {presets.length === 0 ? (
          <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">
            No suggestions yet. Add common kitchen notes to help staff autofill orders quickly.
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {presets.map((p) => (
              <Badge
                key={p.id}
                variant="secondary"
                className="max-w-full gap-1.5 py-1 pr-1 pl-3 text-sm font-normal"
              >
                <span className="truncate" title={p.label}>
                  {p.label}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-5 shrink-0 rounded-full"
                  disabled={isPending}
                  onClick={() => setPendingDelete(p)}
                  aria-label={`Remove ${p.label}`}
                >
                  <HugeiconsIcon icon={Cancel01Icon} className="size-3" />
                </Button>
              </Badge>
            ))}
          </div>
        )}
      </div>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove suggestion?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove{' '}
              <span className="font-medium text-foreground">{pendingDelete?.label}</span> from POS
              quick suggestions.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isPending}
              onClick={() => {
                if (!pendingDelete) return;
                const target = pendingDelete;
                setPendingDelete(null);
                handleRemove(target.id);
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
