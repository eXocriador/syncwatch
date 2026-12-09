import type { ComponentProps } from 'react';

type IconProps = Omit<ComponentProps<'svg'>, 'children' | 'd'>;

function Icon({ d, ...props }: IconProps & { d: string }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d={d} />
    </svg>
  );
}

export const ChevronIcon = (props: IconProps) => <Icon d="M4 6l4 4 4-4" {...props} />;
export const CheckIcon = (props: IconProps) => <Icon d="M3.5 8.5l3 3 6-7" {...props} />;
export const DashIcon = (props: IconProps) => <Icon d="M4 8h8" {...props} />;
export const CloseIcon = (props: IconProps) => <Icon d="M4 4l8 8M12 4l-8 8" {...props} />;
export const SearchIcon = (props: IconProps) => <Icon d="M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zm3.5-1.5L14 14" {...props} />;
export const GlobeIcon = (props: IconProps) => (
  <Icon d="M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM2 8h12M8 2c1.7 1.7 2.5 3.7 2.5 6S9.7 12.3 8 14c-1.7-1.7-2.5-3.7-2.5-6S6.3 3.7 8 2z" {...props} />
);

export function ThemeIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" {...props}>
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 1.75a6.25 6.25 0 0 1 0 12.5Z" fill="currentColor" />
    </svg>
  );
}
