import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Button } from './Button';
import { CloseIcon } from './icons';
import { cn } from './util';
import { Tooltip } from './tooltip';

export const Dialog = DialogPrimitive.Root;

export interface DialogContentProps extends ComponentProps<typeof DialogPrimitive.Content> {
  /** Names the close button; without it there is none and the dialog must offer its own way out. */
  closeLabel?: string | undefined;
}

function RememberOpener({ remember }: { remember(element: Element | null): void }) {
  useState(() => {
    if (typeof document !== 'undefined') remember(document.activeElement);
  });
  return null;
}

export function DialogContent({ className, children, closeLabel, onCloseAutoFocus, ...props }: DialogContentProps) {
  // Radix returns focus only to a `DialogTrigger`; a part opened by any other control would drop it to <body>.
  // The portal's children render only while open, in the pass that opens it, before any `autoFocus` or Radix moves focus.
  const openerRef = useRef<Element | null>(null);
  return (
    <DialogPrimitive.Portal>
      <RememberOpener remember={(element) => (openerRef.current = element)} />
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 animate-fade bg-scrim data-[state=closed]:animate-fade-out motion-reduce:animate-none" />
      <DialogPrimitive.Content
        className={cn(
          'fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto sm:max-w-md',
          'animate-rise rounded-xl border border-border-strong bg-panel p-5 text-fg shadow-float focus-visible:outline-none data-[state=closed]:animate-sink motion-reduce:animate-none',
          className,
        )}
        {...props}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          // After Radix's own handler (a trigger gets focus there): restore only when nothing has it.
          queueMicrotask(() => {
            const active = document.activeElement;
            if ((!active || active === document.body) && openerRef.current instanceof HTMLElement && openerRef.current.isConnected) openerRef.current.focus();
          });
        }}
      >
        {children}
        {closeLabel && (
          <Tooltip text={closeLabel}>
            <DialogPrimitive.Close
              aria-label={closeLabel}
              className="absolute top-2 right-2 grid size-10 cursor-pointer place-items-center rounded-lg text-subtle transition-colors hover:bg-elevated hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
            >
              <CloseIcon />
            </DialogPrimitive.Close>
          </Tooltip>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('grid gap-1.5', className)} {...props} />;
}

export function DialogFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex flex-wrap justify-end gap-2', className)} {...props} />;
}

/** `pr-8` keeps a long title clear of the close button. */
export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title className={cn('pr-8 text-lg font-semibold text-balance', className)} {...props} />;
}

export function DialogDescription({ className, ...props }: ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description className={cn('text-sm text-pretty text-muted', className)} {...props} />;
}

export interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  text?: ReactNode;
  /** The action's own verb: "Delete project", not "OK". */
  confirmLabel: ReactNode;
  cancelLabel?: ReactNode;
  danger?: boolean | undefined;
  busy?: boolean | undefined;
  onConfirm(): void;
  onCancel(): void;
}

export function ConfirmDialog({ open, title, text, confirmLabel, cancelLabel = 'Cancel', danger = false, busy = false, onConfirm, onCancel }: ConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent {...(text ? {} : { 'aria-describedby': undefined })}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {text && <DialogDescription>{text}</DialogDescription>}
        </DialogHeader>
        <DialogFooter>
          <Button variant="secondary" onClick={onCancel}>{cancelLabel}</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            disabled={busy}
            onClick={onConfirm}
            // A confirm dialog opens on its action (ARIA APG alertdialog).
            // oxlint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Question = Omit<ConfirmDialogProps, 'open' | 'busy' | 'onConfirm' | 'onCancel'>;
let ask: ((question: Question) => Promise<boolean>) | null = null;

/** In place of `window.confirm`, from any handler: `if (await confirm({ title: 'Delete the project?', confirmLabel: 'Delete project', danger: true })) …`. */
export function confirm(question: Question): Promise<boolean> {
  if (!ask) throw new Error('confirm() needs <Confirmer /> mounted once at the root');
  return ask(question);
}

/** Mounted once, at the root; draws what `confirm()` asks. */
export function Confirmer() {
  const [pending, setPending] = useState<(Question & { settle(yes: boolean): void }) | null>(null);
  useEffect(() => {
    ask = (question) => new Promise((settle) => setPending({ ...question, settle }));
    return () => {
      ask = null;
    };
  }, []);
  if (!pending) return null;
  const answer = (yes: boolean) => {
    pending.settle(yes);
    setPending(null);
  };
  return <ConfirmDialog open {...pending} onConfirm={() => answer(true)} onCancel={() => answer(false)} />;
}
