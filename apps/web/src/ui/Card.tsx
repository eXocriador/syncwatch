import type { HTMLAttributes } from 'react';
import { cn } from './util';

export function Card({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('rounded-xl border border-border bg-panel', className)}
      {...props}
    />
  );
}
