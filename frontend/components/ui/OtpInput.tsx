'use client';

/**
 * Six-box one-time-code input (brief §7.4).
 *
 * Behaviours that matter and are easy to get wrong:
 *   - Pasting the whole code works on ANY box. People paste; a field that only
 *     accepts typing makes them retype six digits they already have.
 *   - Backspace on an empty box steps back AND clears, so correcting a typo is
 *     one key rather than two.
 *   - Auto-submits when the sixth digit lands — there is nothing left to decide,
 *     so a confirm button would just be an extra press.
 *   - `autoComplete="one-time-code"` lets mobile keyboards offer the code from
 *     the notification.
 *
 * Errors are never colour-only: the coral border always arrives with text, and
 * the shake is suppressed under reduced motion.
 */

import { motion, useReducedMotion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';

import { cn } from '@/lib/utils/cn';

export type OtpState = 'idle' | 'verifying' | 'success' | 'error' | 'disabled';

interface OtpInputProps {
  length?: number;
  state?: OtpState;
  /** Rendered under the boxes and wired via aria-describedby. */
  message?: string;
  onComplete: (code: string) => void;
  label?: string;
}

/**
 * To clear the boxes after a wrong code, the PARENT remounts this component
 * with a changed `key`. That is React's own answer to "reset state when a prop
 * changes" — an effect that calls setState on a counter prop causes a second
 * render pass every time, and the lint rule that flags it is right to.
 */
export function OtpInput({
  length = 6,
  state = 'idle',
  message,
  onComplete,
  label = 'Verification code',
}: OtpInputProps) {
  const [digits, setDigits] = useState<string[]>(() => Array(length).fill(''));
  const inputsRef = useRef<(HTMLInputElement | null)[]>([]);
  const reduceMotion = useReducedMotion();
  const groupId = useId();
  const messageId = `${groupId}-message`;

  const locked = state === 'verifying' || state === 'disabled' || state === 'success';

  // Focus box 1 on mount — which, thanks to the remount-by-key above, is also
  // what returns focus there after a wrong code. Pure DOM, no state write.
  // Safe to steal focus here: entering the code is the screen's only job.
  useEffect(() => {
    inputsRef.current[0]?.focus();
  }, []);

  const commit = useCallback(
    (next: string[]) => {
      setDigits(next);
      const code = next.join('');
      if (code.length === length && !next.includes('')) {
        onComplete(code);
      }
    },
    [length, onComplete],
  );

  const handleChange = (index: number, raw: string) => {
    const digit = raw.replace(/\D/g, '').slice(-1);
    if (!digit) return;

    const next = [...digits];
    next[index] = digit;
    commit(next);

    if (index < length - 1) inputsRef.current[index + 1]?.focus();
  };

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace') {
      event.preventDefault();
      const next = [...digits];
      if (next[index]) {
        next[index] = '';
        setDigits(next);
        return;
      }
      // Empty box: step back and clear that one instead.
      if (index > 0) {
        next[index - 1] = '';
        setDigits(next);
        inputsRef.current[index - 1]?.focus();
      }
      return;
    }

    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      inputsRef.current[index - 1]?.focus();
    }
    if (event.key === 'ArrowRight' && index < length - 1) {
      event.preventDefault();
      inputsRef.current[index + 1]?.focus();
    }
  };

  /** Distribute a pasted code across all boxes, from wherever it was dropped. */
  const handlePaste = (index: number, event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    const pasted = event.clipboardData.getData('text').replace(/\D/g, '');
    if (!pasted) return;

    const next = [...digits];
    for (let i = 0; i < pasted.length && index + i < length; i += 1) {
      next[index + i] = pasted[i];
    }
    commit(next);

    const landed = Math.min(index + pasted.length, length - 1);
    inputsRef.current[landed]?.focus();
  };

  const boxTone = (filled: boolean) => {
    if (state === 'error') return 'border-coral bg-coral-wash/40';
    if (state === 'success') return 'border-mint bg-mint-wash/50';
    if (filled) return 'border-blue bg-blue-wash/40';
    return 'border-line bg-card';
  };

  return (
    <div>
      <fieldset
        // Shake once on a wrong code — suppressed under reduced motion, where
        // the coral border and the message carry it instead.
        aria-describedby={message ? messageId : undefined}
      >
        <legend className="sr-only">{label}</legend>
        <motion.div
          className="flex justify-center gap-2 sm:gap-2.5"
          animate={
            state === 'error' && !reduceMotion ? { x: [0, -8, 8, -5, 5, 0] } : { x: 0 }
          }
          transition={{ duration: 0.2 }}
        >
          {digits.map((digit, index) => (
            <input
              key={index}
              ref={(el) => {
                inputsRef.current[index] = el;
              }}
              type="text"
              inputMode="numeric"
              // Only the first box carries this: repeating it on all six makes
              // some browsers autofill the same digit into every box.
              autoComplete={index === 0 ? 'one-time-code' : 'off'}
              maxLength={1}
              value={digit}
              disabled={locked}
              aria-label={`Digit ${index + 1} of ${length}`}
              aria-invalid={state === 'error' || undefined}
              onChange={(e) => handleChange(index, e.target.value)}
              onKeyDown={(e) => handleKeyDown(index, e)}
              onPaste={(e) => handlePaste(index, e)}
              onFocus={(e) => e.target.select()}
              className={cn(
                'h-15 w-11 rounded-md border-[1.5px] text-center sm:w-13',
                'font-display text-h1 font-bold text-ink tabular',
                'transition-colors duration-[140ms]',
                'disabled:cursor-not-allowed disabled:opacity-70',
                state === 'verifying' && 'animate-pulse',
                boxTone(Boolean(digit)),
              )}
            />
          ))}
        </motion.div>
      </fieldset>

      {message && (
        <p
          id={messageId}
          // Polite, not assertive: the user is mid-task and typing; an
          // assertive region would interrupt them on every attempt.
          aria-live="polite"
          className={cn(
            'mt-3 text-center text-caption font-medium',
            state === 'error' && 'text-coral-ink',
            state === 'success' && 'text-mint-ink',
            (state === 'idle' || state === 'verifying' || state === 'disabled') &&
              'text-muted',
          )}
        >
          {message}
        </p>
      )}
    </div>
  );
}
