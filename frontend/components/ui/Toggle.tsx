'use client';

import { cn } from '@/lib/utils/cn';

/**
 * Toggle switch (brief §11). A real checkbox under a sliding knob, so it is
 * keyboard-operable and announces on/off without ARIA patching. The knob
 * springs; under reduced motion the global CSS rule collapses that to an
 * instant state change.
 */
export function Toggle({
  checked,
  onChange,
  label,
  description,
  id,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  id?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <span className="min-w-0">
        <span className="block text-body font-medium text-ink">{label}</span>
        {description && (
          <span className="mt-0.5 block text-caption text-muted">{description}</span>
        )}
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input
          type="checkbox"
          id={id}
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="peer sr-only"
        />
        <span
          aria-hidden="true"
          className={cn(
            'h-6 w-11 rounded-full transition-colors duration-[200ms]',
            'peer-focus-visible:outline peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-2 peer-focus-visible:outline-blue',
            checked ? 'bg-blue' : 'bg-line',
          )}
        />
        <span
          aria-hidden="true"
          className={cn(
            'absolute left-0.5 top-0.5 size-5 rounded-full bg-card shadow-sm transition-transform duration-[200ms] ease-[var(--ease-spring)]',
            checked && 'translate-x-5',
          )}
        />
      </span>
    </label>
  );
}
