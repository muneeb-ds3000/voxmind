import { BookOpen, Lock, Sparkles, Volume2 } from 'lucide-react';
import Link from 'next/link';

import { AuthBackLink } from '@/components/auth/AuthBackLink';
import { LogoMark } from '@/components/layout/Logo';
import { FadeInView, SpotlightCard } from '@/components/ui/Motion';

const HIGHLIGHTS = [
  {
    icon: BookOpen,
    tone: 'bg-blue-wash text-blue-ink',
    title: 'Reads what you give it',
    desc: 'PDF, DOCX, PPTX, EPUB, Markdown, and OCR for scanned documents.',
  },
  {
    icon: Sparkles,
    tone: 'bg-mint-wash text-mint-ink',
    title: 'Adapts to your computer',
    desc: 'Automatically picks Tier A, Tier B, or Tier C models for your hardware.',
  },
  {
    icon: Volume2,
    tone: 'bg-sunny-wash text-amber-ink',
    title: 'Natural spoken audio',
    desc: 'Listen to full text, summaries, or explanations with per-line mute control.',
  },
];

/**
 * Shared shell for all auth screens (brief §6).
 *
 * Uses a balanced two-column desktop showcase layout spanning --w-public so wide
 * viewports feel grounded and purposeful rather than leaving the form card
 * isolated in empty whitespace. Consistent with Decision 6, the showcase panel
 * stays sober and architectural (no cartoon companion face on password reset or
 * login screens).
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="relative flex min-h-dvh flex-col justify-between overflow-hidden">
      {/* Decorative ambient wash — aria-hidden and pointer-events-none. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="absolute right-1/4 top-1/3 size-[680px] -translate-y-1/2 translate-x-1/2 rounded-full bg-blue-wash blur-3xl opacity-60" />
        <div className="absolute bottom-0 left-1/4 size-[520px] -translate-x-1/2 translate-y-1/3 rounded-full bg-mint-wash blur-3xl opacity-45" />
      </div>

      {/* Top navigation bar across the full public container width */}
      <header className="relative mx-auto flex w-full max-w-public items-center justify-between px-6 pt-6 sm:px-10 lg:px-14">
        <Link
          href="/"
          className="inline-flex items-center gap-2 rounded-sm"
        >
          <LogoMark className="h-7 w-auto shrink-0" />
          <span className="font-display text-h2 font-extrabold tracking-tight text-ink">
            VoxMind
          </span>
        </Link>

        <AuthBackLink />
      </header>

      {/* Main two-column split: editorial showcase on desktop + auth form card */}
      <div className="relative mx-auto grid w-full max-w-public flex-1 items-center gap-8 px-6 py-8 sm:px-10 lg:grid-cols-[1.08fr_0.92fr] lg:gap-12 lg:px-14 xl:grid-cols-[1.12fr_0.88fr]">
        <aside
          aria-label="About VoxMind"
          className="hidden flex-col justify-between rounded-xl border-[1.5px] border-line bg-paper-alt/90 p-10 lg:flex xl:p-12"
        >
          <div>
            <span className="inline-flex items-center gap-2 rounded-full bg-blue-wash px-3.5 py-1.5 text-caption font-semibold text-blue-ink">
              ✦ Private, local-first reading buddy
            </span>
            <h2 className="mt-5 font-display text-[2.25rem] font-extrabold leading-[1.08] tracking-[-0.02em] text-ink xl:text-hero">
              Read, summarize, and listen — right on your computer.
            </h2>
            <p className="mt-4 max-w-[58ch] text-reading text-muted">
              Drop in PDFs, Word documents, presentations, or scanned pages.
              VoxMind extracts clean structure, summarizes or explains in plain
              language, and narrates out loud with zero cloud uploads.
            </p>

            <div className="mt-8 grid gap-3.5">
              {HIGHLIGHTS.map((item) => {
                const Icon = item.icon;
                return (
                  <SpotlightCard
                    key={item.title}
                    tone="blue"
                    className="p-4"
                  >
                    <div className="flex items-start gap-4">
                      <span
                        className={`flex size-10 shrink-0 items-center justify-center rounded-md ${item.tone}`}
                      >
                        <Icon className="size-5" aria-hidden="true" />
                      </span>
                      <div>
                        <p className="font-display text-h3 font-bold text-ink">
                          {item.title}
                        </p>
                        <p className="mt-0.5 text-body text-muted">{item.desc}</p>
                      </div>
                    </div>
                  </SpotlightCard>
                );
              })}
            </div>
          </div>

          <div className="mt-8 flex items-center gap-3 border-t-[1.5px] border-line pt-6 text-caption text-muted">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-mint-wash text-mint-ink">
              <Lock className="size-3.5" aria-hidden="true" />
            </span>
            <span>
              Your documents are processed locally on this device. Account email
              verification is the single feature that uses the network.
            </span>
          </div>
        </aside>

        <main id="main" className="mx-auto w-full max-w-[560px] lg:max-w-none">
          <FadeInView y={14}>
            {children}
          </FadeInView>
          <p className="mt-5 text-center text-caption text-muted lg:hidden">
            ✦ Your documents are processed on this computer
          </p>
        </main>
      </div>

      <footer className="relative mx-auto hidden w-full max-w-public items-center justify-between px-6 pb-6 text-caption text-muted sm:px-10 lg:flex lg:px-14">
        <span>© {new Date().getFullYear()} VoxMind</span>
        <span className="font-semibold text-mint-ink">
          ✦ Your documents are processed on this computer
        </span>
      </footer>
    </div>
  );
}
