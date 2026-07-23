'use client';

/**
 * "Didn't get it? Resend code" with its cooldown countdown (brief §7.4).
 *
 * The initial cooldown comes from the API (`resend_available_in`), never a
 * constant in here — it's backend configuration, and a second copy would drift
 * the moment someone changed the .env.
 *
 * Note the countdown is client-side by necessity on the forgot-password flow:
 * that endpoint deliberately answers 202 even inside its cooldown, so as not to
 * become an account-existence oracle. There is nothing to poll.
 */

import { useEffect, useState } from 'react';

import { formatDuration } from '@/lib/utils/format';

interface ResendTimerProps {
  /**
   * Seconds until resend is allowed, straight from the API.
   *
   * To restart the countdown, the PARENT remounts this with a changed `key`
   * (React's answer to resetting state on a prop change) rather than passing a
   * counter that an effect watches — that pattern costs a render pass per tick
   * of the parent and is what `react-hooks/set-state-in-effect` exists to catch.
   */
  cooldownSeconds: number;
  onResend: () => void;
  sending?: boolean;
}

export function ResendTimer({
  cooldownSeconds,
  onResend,
  sending = false,
}: ResendTimerProps) {
  const [remaining, setRemaining] = useState(cooldownSeconds);

  useEffect(() => {
    if (remaining <= 0) return;
    const id = window.setInterval(() => {
      setRemaining((value) => (value <= 1 ? 0 : value - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [remaining]);

  if (remaining > 0) {
    return (
      <p className="text-caption text-muted" aria-live="off">
        Resend code in <span className="tabular">{formatDuration(remaining)}</span>
      </p>
    );
  }

  return (
    <button
      type="button"
      onClick={onResend}
      disabled={sending}
      className="text-caption font-semibold text-blue-ink underline-offset-2 hover:underline disabled:opacity-60"
    >
      {sending ? 'Sending…' : "Didn't get it? Resend code"}
    </button>
  );
}
