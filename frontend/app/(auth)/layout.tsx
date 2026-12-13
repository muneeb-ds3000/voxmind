import { LogoMark } from '@/components/layout/Logo';
import { PaperInkBackdrop } from '@/components/visuals/PaperInkBackdrop';

/**
 * Clean Desktop Entry Shell for onboarding slides and sign-in/signup cards.
 *
 * Keeps only the brand mark over the live cursor-reactive Paper-Ink backdrop
 * with floating supported-format icons — zero repetitive footer or badge copy.
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="relative flex min-h-[calc(100dvh-var(--desktop-tb-h,0px))] flex-col overflow-x-clip">
      <PaperInkBackdrop showFloatingFormats />

      {/* Minimal top window header: brand mark only */}
      <header className="relative mx-auto flex w-full max-w-public items-center px-6 pt-4 sm:px-10 sm:pt-5 lg:px-14">
        <div className="inline-flex items-center gap-2.5">
          <LogoMark className="h-7 w-auto shrink-0" />
          <span className="font-display text-h2 font-extrabold tracking-tight text-ink">
            VoxMind
          </span>
        </div>
      </header>

      <main
        id="main"
        className="relative mx-auto flex w-full max-w-public flex-1 items-center justify-center px-6 py-4 sm:px-10 lg:px-14"
      >
        {children}
      </main>
    </div>
  );
}
