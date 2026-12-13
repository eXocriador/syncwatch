import type { ComponentProps } from 'react';
import { CheckIcon, DashIcon } from './icons';
import { cn } from './util';

export interface CheckboxProps extends Omit<ComponentProps<'input'>, 'type'> {
  /** Some, not all, of a group is checked. A DOM property, not an attribute, hence the ref. */
  indeterminate?: boolean | undefined;
}

/** The label is the children; without them pass `aria-label`. */
export function Checkbox({ className, children, indeterminate = false, ...props }: CheckboxProps) {
  return (
    <label className={cn('inline-flex min-h-10 cursor-pointer items-center gap-2.5 text-sm text-fg has-disabled:cursor-not-allowed has-disabled:opacity-45', className)}>
      <span className="relative grid size-5 shrink-0 place-items-center">
        <input
          type="checkbox"
          ref={(el) => {
            if (el) el.indeterminate = indeterminate;
          }}
          className={cn(
            'peer size-5 cursor-[inherit] appearance-none rounded-[0.375rem] border border-border-control bg-panel transition-colors duration-150',
            'checked:border-accent checked:bg-accent indeterminate:border-accent indeterminate:bg-accent',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-bg aria-invalid:border-danger',
          )}
          {...props}
        />
        <CheckIcon strokeWidth="2" className="pointer-events-none absolute text-white opacity-0 peer-checked:opacity-100 peer-indeterminate:opacity-0" />
        <DashIcon strokeWidth="2" className="pointer-events-none absolute text-white opacity-0 peer-indeterminate:opacity-100" />
      </span>
      {children}
    </label>
  );
}
