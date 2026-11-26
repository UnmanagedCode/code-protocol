import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * A modal on the native <dialog>: showModal/close, Escape and focus handling come from the platform,
 * so no library has to inject a stylesheet. Content mounts only while open.
 */
export function Dialog({ open, onClose, title, children, className }: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  React.useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className={cn('m-auto w-full max-w-lg rounded-xl border bg-background p-6 text-foreground shadow-xl backdrop:bg-foreground/40', className)}
    >
      {open && (
        <div className="grid gap-4">
          <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  );
}
