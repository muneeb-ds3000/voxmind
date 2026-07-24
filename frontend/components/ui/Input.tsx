'use client';

/**
 * Text input and password field (brief §11, §14).
 *
 * Errors are wired through `aria-describedby` and never conveyed by colour
 * alone — the message is always present as text, because a red border tells a
 * colour-blind user nothing and a screen-reader user less than that.
 */

import { Eye, EyeOff } from 'lucide-react';
import { forwardRef, useId, useState } from 'react';

import { cn } from '@/lib/utils/cn';

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string | null;
  hint?: string;
}

const FIELD_BASE =
  'w-full rounded-md border-[1.5px] bg-card px-3.5 py-2.5 text-body text-ink ' +
  'placeholder:text-muted transition-colors duration-[140ms] ' +
  'disabled:cursor-not-allowed disabled:opacity-60';

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, error, hint, className, id, ...props },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;

  return (
    <div className="w-full">
      {label && (
        <label
          htmlFor={inputId}
          className="mb-1.5 block text-label font-semibold text-ink"
        >
          {label}
        </label>
      )}
      <input
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') ||
          undefined
        }
        className={cn(
          FIELD_BASE,
          error ? 'border-coral' : 'border-line focus:border-blue',
          className,
        )}
        {...props}
      />
      {hint && !error && (
        <p id={hintId} className="mt-1.5 text-caption text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="mt-1.5 text-caption font-medium text-coral-ink">
          {error}
        </p>
      )}
    </div>
  );
});

export interface TextareaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string | null;
  hint?: string;
}

/** Multi-line input — same error/label wiring as Input (used by the contact form). */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  function Textarea({ label, error, hint, className, id, ...props }, ref) {
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const errorId = `${inputId}-error`;
    const hintId = `${inputId}-hint`;

    return (
      <div className="w-full">
        {label && (
          <label
            htmlFor={inputId}
            className="mb-1.5 block text-label font-semibold text-ink"
          >
            {label}
          </label>
        )}
        <textarea
          ref={ref}
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={
            [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') ||
            undefined
          }
          className={cn(
            'w-full resize-y rounded-md border-[1.5px] bg-card px-3.5 py-2.5 text-body text-ink',
            'placeholder:text-muted transition-colors duration-[140ms]',
            'disabled:cursor-not-allowed disabled:opacity-60',
            error ? 'border-coral' : 'border-line focus:border-blue',
            className,
          )}
          {...props}
        />
        {hint && !error && (
          <p id={hintId} className="mt-1.5 text-caption text-muted">
            {hint}
          </p>
        )}
        {error && (
          <p id={errorId} className="mt-1.5 text-caption font-medium text-coral-ink">
            {error}
          </p>
        )}
      </div>
    );
  },
);

/**
 * Password field with a show/hide toggle.
 *
 * The toggle is a real button with a label, not an icon-only div — it is the
 * one control on the login screen most likely to be needed by someone who
 * can't see what they typed.
 */
export const PasswordField = forwardRef<HTMLInputElement, InputProps>(
  function PasswordField({ label, error, hint, className, id, ...props }, ref) {
    const [visible, setVisible] = useState(false);
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const errorId = `${inputId}-error`;
    const hintId = `${inputId}-hint`;

    return (
      <div className="w-full">
        {label && (
          <label
            htmlFor={inputId}
            className="mb-1.5 block text-label font-semibold text-ink"
          >
            {label}
          </label>
        )}
        <div className="relative">
          <input
            ref={ref}
            id={inputId}
            type={visible ? 'text' : 'password'}
            aria-invalid={error ? true : undefined}
            aria-describedby={
              [error ? errorId : null, hint ? hintId : null]
                .filter(Boolean)
                .join(' ') || undefined
            }
            className={cn(
              FIELD_BASE,
              'pr-11',
              error ? 'border-coral' : 'border-line focus:border-blue',
              className,
            )}
            {...props}
          />
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? 'Hide password' : 'Show password'}
            className="absolute right-1 top-1/2 -translate-y-1/2 rounded-sm p-2 text-muted transition-colors hover:text-ink"
          >
            {visible ? (
              <EyeOff className="size-4" aria-hidden="true" />
            ) : (
              <Eye className="size-4" aria-hidden="true" />
            )}
          </button>
        </div>
        {hint && !error && (
          <p id={hintId} className="mt-1.5 text-caption text-muted">
            {hint}
          </p>
        )}
        {error && (
          <p id={errorId} className="mt-1.5 text-caption font-medium text-coral-ink">
            {error}
          </p>
        )}
      </div>
    );
  },
);
