import { cn } from '@/lib/utils';
import { Label } from '@/components/ui/label';

/** A labelled control with its validation messages beneath, as text. */
export function Field({ label, htmlFor, errors = [], hint, className, children }: {
  label: string;
  htmlFor?: string;
  errors?: string[];
  hint?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('grid gap-1.5', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {errors.map((m, i) => <p key={i} className="text-xs text-destructive">{m}</p>)}
    </div>
  );
}
