import { PlusIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { addParam, removeParam, setParam, type Draft } from '@/lib/draft';
import type { GroupedErrors } from '@/lib/validationErrors';

/** An input with its field's errors beneath it, as text. */
function FieldSlot({ errors, className, children }: { errors: string[]; className: string; children: React.ReactNode }) {
  return (
    <div className={`grid gap-1 ${className}`}>
      {children}
      {errors.map((m, k) => <p key={k} className="text-xs text-destructive">{m}</p>)}
    </div>
  );
}

/** The protocol's run parameters: id, label and the pattern a supplied value must match in full. */
export function ParamsFields({ draft, errors, onChange }: { draft: Draft; errors: GroupedErrors; onChange: (d: Draft) => void }) {
  return (
    <section aria-label="Parameters" className="grid shrink-0 gap-2">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium">Parameters</h3>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange(addParam(draft))}><PlusIcon /> Add parameter</Button>
        {draft.params.length === 0 && <span className="text-xs text-muted-foreground">Values are supplied when a run starts; use {'{{id}}'} in step text and $CP_PARAM_ID in commands.</span>}
      </div>
      {draft.params.map((p, i) => (
        <div key={i} className="grid gap-1">
          <div className="flex items-start gap-2">
            <FieldSlot errors={errors.forParam(i, 'id')} className="w-40">
              <Input aria-label={`Parameter ${i + 1} id`} className="h-8 font-mono text-xs" value={p.id} onChange={(e) => onChange(setParam(draft, i, { id: e.target.value }))} />
            </FieldSlot>
            <FieldSlot errors={errors.forParam(i, 'label')} className="min-w-32 flex-1">
              <Input aria-label={`Parameter ${i + 1} label`} className="h-8" value={p.label} onChange={(e) => onChange(setParam(draft, i, { label: e.target.value }))} />
            </FieldSlot>
            <FieldSlot errors={errors.forParam(i, 'pattern')} className="min-w-32 flex-1">
              <Input aria-label={`Parameter ${i + 1} pattern`} className="h-8 font-mono text-xs" value={p.pattern} onChange={(e) => onChange(setParam(draft, i, { pattern: e.target.value }))} />
            </FieldSlot>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove parameter ${i + 1}`} onClick={() => onChange(removeParam(draft, i))}><Trash2Icon /></Button>
          </div>
          {errors.forParam(i, undefined).filter((m) => !(['id', 'label', 'pattern'] as const).some((f) => errors.forParam(i, f).includes(m))).map((m, k) => <p key={k} className="text-xs text-destructive" data-param-row-error>{m}</p>)}
        </div>
      ))}
    </section>
  );
}
