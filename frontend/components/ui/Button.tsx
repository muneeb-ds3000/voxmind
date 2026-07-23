'use client';

/**
 * Button (brief §11).
 *
 * Hand-built against the tokens rather than pulled from a component library —
 * the whole point of the Companion direction is an identity that isn't a
 * template. Every state the brief requires is here: loading, disabled, icons.
 *
 * A loading button stays the same width and keeps its label, so the layout
 * never jumps and the user can still read what they pressed.
 */

import { Loader2 } from 'lucide-react';
import { forwardRef } from 'react';

import { cn } from '@/lib/utils/cn';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const VARIANTS: Record<Variant, string> = {
  // White on --blue: the fill carries the contrast, so this is text-safe (§2.2).
  primary: 'bg-blue text-white hover:bg-blue-ink disabled:bg-blue/50',
  secondary:
    'bg-card text-ink border-[1.5px] border-line hover:border-blue hover:text-blue-ink',
  ghost: 'bg-transparent text-ink hover:bg-blue-wash hover:text-blue-ink',
  danger: 'bg-coral text-white hover:bg-coral-ink disabled:bg-coral/50',
};

const SIZES: Record<Size, string> = {
  sm: 'h-9 px-3 text-label rounded-sm gap-1.5',
  md: 'h-11 px-5 text-body rounded-md gap-2',
  lg: 'h-13 px-7 text-h3 rounded-md gap-2.5',
};

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  leadingIcon?: React.ReactNode;
  trailingIcon?: React.ReactNode;
  fullWidth?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = 'primary',
      size = 'md',
      loading = false,
      leadingIcon,
      trailingIcon,
      fullWidth = false,
      className,
      children,
      disabled,
      ...props
    },
    ref,
  ) {
    const isDisabled = disabled || loading;

    return (
      <button
        ref={ref}
        disabled={isDisabled}
        // Announces the pending state to screen readers, which otherwise get no
        // signal that pressing did anything at all.
        aria-busy={loading || undefined}
        className={cn(
          'inline-flex items-center justify-center font-display font-bold',
          'transition-all duration-[140ms] ease-[var(--ease-spring)]',
          'active:scale-[0.97] disabled:cursor-not-allowed disabled:active:scale-100',
          VARIANTS[variant],
          SIZES[size],
          fullWidth && 'w-full',
          // A disabled control must still be READABLE — it teaches what exists
          // and why it's unavailable (§9 Decision 9). Never fade it to invisible.
          isDisabled && 'opacity-60',
          className,
        )}
        {...props}
      >
        {loading ? (
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          leadingIcon
        )}
        {children}
        {!loading && trailingIcon}
      </button>
    );
  },
);
