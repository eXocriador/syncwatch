import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from './util';

export type ControlSize = 'sm' | 'md';

/** The field face shared by Input and Select. */
export function inputClass(size: ControlSize = 'md') {
  return cn(
    'w-full rounded-lg px-3.5 text-sm text-fg',
    'bg-panel border border-border-control',
    'transition-colors duration-150 placeholder:text-subtle',
    'hover:border-subtle',
    'focus:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
    size === 'sm' ? 'h-9' : 'h-10',
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => <input ref={ref} className={cn(inputClass(), className)} {...props} />,
);
Input.displayName = 'Input';

export function Field({
  label,
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="block space-y-1.5">
      <span className="block pl-0.5 text-xs font-medium text-muted">{label}</span>
      <Input className={className} {...props} />
    </label>
  );
}
