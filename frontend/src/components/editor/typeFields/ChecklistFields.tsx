import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { addItem, moveItem, removeItem, setItem, type Draft } from '@/lib/draft';
import type { GroupedErrors } from '@/lib/validationErrors';
import { Field } from '@/components/Field';

export function ChecklistFields({ draft, pi, si, errors, onChange }: { draft: Draft; pi: number; si: number; errors: GroupedErrors; onChange: (d: Draft) => void }) {
  const items = draft.phases[pi]!.steps[si]!.items ?? [];
  return (
    <Field label="Checklist items" errors={errors.forField(pi, si, 'items')}>
      <ul className="grid gap-2">
        {items.map((it, ii) => (
          <li key={ii} className="grid gap-1 rounded-md border p-2">
            <Input aria-label={`Item ${ii + 1} text`} value={it.text} onChange={(e) => onChange(setItem(draft, pi, si, ii, { text: e.target.value }))} />
            <div className="flex items-center gap-1">
              <Input aria-label={`Item ${ii + 1} id`} className="h-8 font-mono text-xs" value={it.id} onChange={(e) => onChange(setItem(draft, pi, si, ii, { id: e.target.value }))} />
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move item ${ii + 1} up`} disabled={ii === 0} onClick={() => onChange(moveItem(draft, pi, si, ii, -1))}><ArrowUpIcon /></Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move item ${ii + 1} down`} disabled={ii === items.length - 1} onClick={() => onChange(moveItem(draft, pi, si, ii, 1))}><ArrowDownIcon /></Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove item ${ii + 1}`} disabled={items.length === 1} onClick={() => onChange(removeItem(draft, pi, si, ii))}><Trash2Icon /></Button>
            </div>
          </li>
        ))}
      </ul>
      <Button type="button" variant="outline" size="sm" onClick={() => onChange(addItem(draft, pi, si))}><PlusIcon />Add item</Button>
    </Field>
  );
}
