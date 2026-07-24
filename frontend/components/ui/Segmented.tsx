'use client';

import { cn } from '@/lib/utils/cn';

/**
 * Segmented control (brief §11 — used for reading size, line spacing, output
 * mode in Settings). A radiogroup of buttons; the active one fills blue.
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-md border-[1.5px] border-line bg-card p-0.5"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'rounded-[10px] px-3.5 py-1.5 text-label font-semibold transition-colors duration-[140ms]',
              active ? 'bg-blue text-white' : 'text-muted hover:text-ink',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
