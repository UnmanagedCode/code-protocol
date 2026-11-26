import { who, when } from '@/lib/format';
import type { StepView } from '@/lib/types';

export function QuorumView({ step }: { step: StepView }) {
  const q = step.quorum;
  if (!q) return null;
  return (
    <section aria-label="Quorum" className="grid gap-2 rounded-md border p-3 text-sm">
      <h4 className="font-semibold">Quorum</h4>
      <p>{q.approvals}/{q.required} approvals of {q.of} · {q.objections} {q.objections === 1 ? 'objection' : 'objections'}</p>
      {(step.attestations ?? []).length > 0 && (
        <ul className="grid gap-1 text-xs">
          {step.attestations!.map((a, i) => (
            <li key={i} className="break-words">
              {who(a.actor)} · {a.verdict}{a.note ? ` — ${a.note}` : ''} · {when(a.at)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
