'use client';

import { ArrowLeft } from 'lucide-react';
import { useRouter } from 'next/navigation';

/**
 * "Back" control for the auth shell.
 *
 * Mirrors the browser's own back button, which these screens otherwise leave as
 * the only way out — the auth layout deliberately carries no site header.
 *
 * Pops history only when the previous entry is known to be ours, and goes to
 * the landing page otherwise. `history.length` looked like the obvious test and
 * is the wrong one: it counts entries without saying where they point, so it
 * reads > 1 for a tab whose only other entry is about:blank or an external
 * referrer — and "Back" would then leave VoxMind, or strand the tab on a blank
 * page.
 *
 * A same-origin `document.referrer` is the signal that actually answers the
 * question. It stays empty for client-side navigation, so an in-app hop like
 * /signup -> /login falls through to the landing page rather than popping. That
 * is the right bias here: for an auth screen, "back" almost always means the
 * landing page, and both screens already cross-link to each other directly.
 *
 * Read inside the handler, not in state: a click is always client-side, so
 * there is no SSR mismatch to design around and nothing renders differently.
 */
export function AuthBackLink() {
  const router = useRouter();

  return (
    <button
      type="button"
      onClick={() => {
        const from = document.referrer;
        const cameFromThisSite =
          from !== '' && new URL(from).origin === window.location.origin;
        if (cameFromThisSite) router.back();
        else router.push('/login');
      }}
      className="inline-flex items-center gap-1.5 rounded-md border-[1.5px] border-line bg-card px-3.5 py-2 text-body font-medium text-muted transition-colors hover:bg-paper-alt hover:text-ink"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      Back
    </button>
  );
}
