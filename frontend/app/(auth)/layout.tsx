import Link from 'next/link';

/**
 * Shared shell for all six auth screens (brief §6).
 *
 * Note what is absent: the companion orb. These screens need to feel
 * trustworthy and sober, and a cartoon face during a password reset undercuts
 * that. Spending the boldness everywhere would spend it nowhere — this is
 * deliberate restraint (Decision 6), not an omission.
 *
 * One decorative touch only: a soft blue-wash radial behind the card.
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center px-5 py-12">
      {/* Decorative wash. aria-hidden and pointer-events-none — it must never
          intercept a click meant for the card. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="absolute left-1/2 top-1/3 size-[620px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue-wash blur-3xl opacity-60" />
      </div>

      <Link
        href="/"
        className="relative mb-7 inline-flex items-center gap-2 rounded-sm"
      >
        <span className="size-2.5 rounded-full bg-coral" aria-hidden="true" />
        <span className="font-display text-h2 font-extrabold tracking-tight text-ink">
          VoxMind
        </span>
      </Link>

      <main id="main" className="relative w-full max-w-[440px]">
        {children}
      </main>

      <p className="relative mt-7 text-caption text-muted">
        ✦ Your documents are processed on this computer
      </p>
    </div>
  );
}
