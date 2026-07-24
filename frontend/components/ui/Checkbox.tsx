'use client';

import { Check, Minus } from 'lucide-react';

import { cn } from '@/lib/utils/cn';

/**
 * Checkbox (brief §11). A styled control over a real, visually-hidden
 * `<input type="checkbox">`, so it stays keyboard-operable and announces its
 * state without any ARIA gymnastics.
 *
 * `indeterminate` drives the "some selected" header checkbox in the library.
 */
export function Checkbox({
  checked,
  indeterminate = false,
  onChange,
  label,
  className,
  ...props
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  className?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'checked'>) {
  return (
    <label className={cn('inline-flex cursor-pointer items-center gap-2', className)}>
      <span className="relative inline-flex">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="peer sr-only"
          {...props}
        />
        <span
          aria-hidden="true"
          className={cn(
            'flex size-5 items-center justify-center rounded-[6px] border-[1.5px] transition-colors duration-[140ms]',
            'peer-focus-visible:outline peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-2 peer-focus-visible:outline-blue',
            checked || indeterminate
              ? 'border-blue bg-blue text-white'
              : 'border-line bg-card',
          )}
        >
          {indeterminate ? (
            <Minus className="size-3.5" />
          ) : checked ? (
            <Check className="size-3.5" />
          ) : null}
        </span>
      </span>
      {label && <span className="text-body text-ink">{label}</span>}
    </label>
  );
}
