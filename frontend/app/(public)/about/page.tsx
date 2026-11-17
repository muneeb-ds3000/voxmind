import type { Metadata } from 'next';

import { CtaButton } from '@/components/marketing/CtaButton';
import { KineticHeadline } from '@/components/ui/KineticText';
import {
  FadeInView,
  SpotlightCard,
  StaggerGroup,
  StaggerItem,
} from '@/components/ui/Motion';

export const metadata: Metadata = {
  title: 'About',
  description:
    'VoxMind turns documents and images into audio, entirely on your own computer.',
};

const MODULES = [
  ['Document input', 'Reads text straight out of PDFs, Word, PowerPoint, EPUB, and more.'],
  ['Image understanding', 'OCR for text in images, and descriptions of the pictures themselves.'],
  ['Text understanding', 'Summarizes the key points, or rewrites content in plain language.'],
  ['Audio generation', 'Turns the result into natural spoken audio you can play or download.'],
  ['History', 'Keeps a private record of everything you’ve processed, per account.'],
];

export default function AboutPage() {
  return (
    <div className="mx-auto max-w-public px-6 py-14 sm:px-10 lg:px-14">
      <header className="grid items-start gap-8 lg:grid-cols-[1.2fr_0.8fr] lg:gap-12">
        <FadeInView>
          <KineticHeadline
            lines={['A reading buddy that', 'stays on your computer.']}
            className="font-display text-hero font-extrabold leading-[1.05] tracking-[-0.02em] text-ink"
          />
          <p className="mt-4 max-w-[62ch] text-reading text-muted">
            VoxMind takes the documents and images you already have and turns them
            into something you can listen to — a full read-aloud, a short summary,
            or a plain-language explanation. All of the understanding happens
            locally, on your own machine.
          </p>
        </FadeInView>

        <FadeInView delay={0.1}>
          <SpotlightCard tone="blue" className="bg-paper-alt p-6 sm:p-7">
            <p className="text-label font-semibold text-blue-ink">At a glance</p>
            <ul className="mt-3 space-y-2.5 text-body text-muted">
              <li className="flex gap-2.5">
                <span aria-hidden="true" className="font-bold text-mint-ink">✦</span>
                <span>100% local document &amp; audio processing on your device</span>
              </li>
              <li className="flex gap-2.5">
                <span aria-hidden="true" className="font-bold text-blue-ink">✦</span>
                <span>Three output modes: Full text, Summarize, and Explain</span>
              </li>
              <li className="flex gap-2.5">
                <span aria-hidden="true" className="font-bold text-amber-ink">✦</span>
                <span>Hardware-adaptive across Tier A, Tier B, and Tier C setups</span>
              </li>
            </ul>
          </SpotlightCard>
        </FadeInView>
      </header>

      {/* The problem */}
      <StaggerGroup className="mt-14 grid gap-8 lg:grid-cols-2" aria-labelledby="problem-heading">
        <StaggerItem>
          <SpotlightCard tone="blue" className="h-full p-6 sm:p-8">
            <h2 id="problem-heading" className="font-display text-h1 font-bold text-ink">
              The problem it addresses
            </h2>
            <p className="mt-3 text-body text-muted">
              Information arrives as PDFs, scans, screenshots, and slides. Reading
              all of it is slow, and it&rsquo;s harder still for people who learn
              better by listening or who have accessibility needs. Most tools solve
              only one piece — OCR, or summarizing, or text-to-speech — so you end
              up stitching several together.
            </p>
          </SpotlightCard>
        </StaggerItem>
        <StaggerItem>
          <SpotlightCard tone="mint" className="h-full p-6 sm:p-8">
            <h2 className="font-display text-h1 font-bold text-ink">Why local-first</h2>
            <p className="mt-3 text-body text-muted">
              VoxMind runs the AI on your computer instead of sending your files to
              a cloud service. Your documents stay private, it keeps working without
              an internet connection, and there&rsquo;s no per-use cost. The one
              exception is verifying your account email — the single feature that
              uses the network, and we say so plainly.
            </p>
          </SpotlightCard>
        </StaggerItem>
      </StaggerGroup>

      {/* How it was built */}
      <section className="mt-16" aria-labelledby="build-heading">
        <FadeInView>
          <h2 id="build-heading" className="font-display text-h1 font-bold text-ink">
            How it&rsquo;s built
          </h2>
          <p className="mt-2 text-body text-muted">
            Five modules, each handling one part of the journey from a file to audio.
          </p>
        </FadeInView>
        <StaggerGroup className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {MODULES.map(([title, desc], idx) => (
            <StaggerItem key={title}>
              <SpotlightCard tone="blue" className="flex h-full flex-col gap-2 p-6">
                <div className="flex items-center gap-2.5">
                  <span className="flex size-7 items-center justify-center rounded-full bg-blue-wash text-caption font-bold text-blue-ink tabular">
                    {idx + 1}
                  </span>
                  <p className="font-display text-h3 font-bold text-ink">
                    {title}
                  </p>
                </div>
                <p className="text-body text-muted">{desc}</p>
              </SpotlightCard>
            </StaggerItem>
          ))}
        </StaggerGroup>
      </section>

      <FadeInView className="mt-16">
        <SpotlightCard
          tone="mint"
          className="flex flex-col items-center justify-between gap-6 rounded-xl bg-paper-alt px-6 py-10 text-center sm:px-10 lg:flex-row lg:px-14 lg:text-left"
        >
          <div>
            <h2 className="font-display text-h1 font-bold text-ink">Try it for yourself</h2>
            <p className="mt-2 max-w-[52ch] text-body text-muted">
              Create an account and process your first document — it stays on your
              computer.
            </p>
          </div>
          <div className="shrink-0">
            <CtaButton size="lg">Get started</CtaButton>
          </div>
        </SpotlightCard>
      </FadeInView>
    </div>
  );
}
