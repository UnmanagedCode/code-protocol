import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { setStep, type Draft } from '@/lib/draft';
import type { CommandDef } from '@/lib/types';
import type { GroupedErrors } from '@/lib/validationErrors';
import { Field } from '@/components/Field';

export function CommandFields({ draft, pi, si, errors, onChange }: { draft: Draft; pi: number; si: number; errors: GroupedErrors; onChange: (d: Draft) => void }) {
  const id = useId();
  const cmd = draft.phases[pi]!.steps[si]!.command!;
  const set = (patch: Partial<CommandDef>) => onChange(setStep(draft, pi, si, { command: { ...cmd, ...patch } }));
  return (
    <div className="grid gap-3">
      <Field label="Shell command" htmlFor={`${id}-shell`} errors={errors.forField(pi, si, 'command')}>
        <Textarea id={`${id}-shell`} className="font-mono text-xs" value={cmd.shell} onChange={(e) => set({ shell: e.target.value })} />
      </Field>
      <Field label="Project (optional)" htmlFor={`${id}-project`}>
        <Input id={`${id}-project`} value={cmd.project ?? ''} onChange={(e) => set({ project: e.target.value || null })} />
      </Field>
      <Field label="Worktree (optional)" htmlFor={`${id}-worktree`}>
        <Input id={`${id}-worktree`} value={cmd.worktree ?? ''} onChange={(e) => set({ worktree: e.target.value || null })} />
      </Field>
      <Field label="Timeout (seconds, optional)" htmlFor={`${id}-timeout`}>
        <Input
          id={`${id}-timeout`}
          type="number"
          min={1}
          value={cmd.timeoutMs === null ? '' : cmd.timeoutMs / 1000}
          onChange={(e) => set({ timeoutMs: e.target.value === '' ? null : Math.round(Number(e.target.value) * 1000) })}
        />
      </Field>
    </div>
  );
}
