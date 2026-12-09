import type { ComponentProps } from 'react';
import { ChevronIcon } from './icons';
import { inputClass, type ControlSize } from './Input';
import { cn } from './util';

export interface SelectProps extends Omit<ComponentProps<'select'>, 'size'> {
  size?: ControlSize | undefined;
  /** In place of `<option>` children. */
  options?: readonly { value: string; label: string; disabled?: boolean | undefined }[] | undefined;
}

/** A native select with our face: the platform's own list (a wheel on a phone), `name` and `required` as in any form. For long lists use Listbox. */
export function Select({ className, size, options, children, ...props }: SelectProps) {
  return (
    <span className={cn('relative block min-w-0', className)}>
      <select className={cn(inputClass(size), 'cursor-pointer appearance-none truncate pr-9')} {...props}>
        {options?.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
        {children}
      </select>
      <ChevronIcon className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-subtle" />
    </span>
  );
}
