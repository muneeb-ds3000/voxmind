import type { Metadata } from 'next';
import Link from 'next/link';

import { Companion } from '@/components/companion/Companion';
import { CtaButton } from '@/components/marketing/CtaButton';
import { FeatureCarousel } from '@/components/marketing/FeatureCarousel';
import { HowItWorksStepper } from '@/components/marketing/HowItWorksStepper';
import { MagneticWrap } from '@/components/marketing/MagneticWrap';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Card';
import { KineticHeadline } from '@/components/ui/KineticText';
import {
  FadeInView,
  SpotlightCard,
  StaggerGroup,
  StaggerItem,
} from '@/components/ui/Motion';
import { HeroXRayShowcase } from '@/components/visuals/HeroXRayShowcase';
import { PaperInkBackdrop } from '@/components/visuals/PaperInkBackdrop';

export const metadata: Metadata = {
  // Absolute so the root layout's "%s · VoxMind" template doesn't double-brand.
  title: { absolute: 'VoxMind — your reading buddy' },
  description:
    'Drop in any document or image and VoxMind reads it, summarizes it, or explains it out loud — right here on your computer.',
};

export default function LandingPage() {
  return (
    <>
      {/* Section 1 — Living Paper-Ink Hero + Interactive X-Ray Stage */}
      <section className="relative overflow-x-clip pb-10 pt-12 sm:pt-16">
        <PaperInkBackdrop />
        <div className="mx-auto max-w-public px-6 sm:px-10 lg:px-14">
          <div className="grid items-center gap-10 lg:grid-cols-[1.06fr_0.94fr] lg:gap-12">
            <div className="min-w-0">
              <FadeInView y={10}>
                <span className="inline-flex items-center gap-2 rounded-full border border-blue/20 bg-blue-wash/90 px-3.5 py-1.5 text-caption font-semibold text-blue-ink backdrop-blur-xs">
                  ✦ 100% Local-first · Private on your device
                </span>
              </FadeInView>

              <KineticHeadline
                lines={['Meet VoxMind —', 'your reading buddy.']}
                className="mt-4 font-display text-[2.125rem] font-extrabold leading-[1.05] tracking-[-0.02em] text-ink sm:text-hero"
                delay={0.05}
              />

              <FadeInView delay={0.18} y={14}>
                <p className="mt-4 max-w-[60ch] text-reading text-muted">
                  Drop in any document or image and VoxMind reads it, summarizes it,
                  or explains it out loud — right here on your computer.
                </p>
                <div className="mt-7 flex flex-wrap gap-3">
                  <CtaButton size="lg">Try it out</CtaButton>
                  <MagneticWrap strength={0.24} maxOffset={8}>
                    <Link href="#how-it-works">
                      <Button size="lg" variant="secondary">
                        See how it works
                      </Button>
                    </Link>
                  </MagneticWrap>
                </div>
              </FadeInView>
            </div>

            <FadeInView delay={0.14} y={18} className="min-w-0 w-full">
              <HeroXRayShowcase />
            </FadeInView>
          </div>
        </div>
      </section>

      {/* Section 2 — Feature carousel */}
      <FadeInView className="mx-auto max-w-public px-6 py-16 sm:px-10 lg:px-14">
        <section aria-labelledby="features-heading">
          <h2 id="features-heading" className="sr-only">
            What VoxMind does
          </h2>
          <FeatureCarousel />
        </section>
      </FadeInView>

      {/* Section 3 — How it works (Pinned desktop scroll-storytelling) */}
      <section
        id="how-it-works"
        className="mx-auto max-w-public scroll-mt-20 px-6 py-16 sm:px-10 lg:px-14"
        aria-labelledby="how-heading"
      >
        <FadeInView className="max-w-3xl">
          <KineticHeadline
            as="h2"
            lines={['How it works']}
            scrollTrigger
            className="font-display text-h1 font-bold text-ink"
          />
          <p className="mt-2 text-body text-muted">
            Five steps from a file to spoken audio. Step three only runs when
            there are pictures to describe and your computer can do it.
          </p>
        </FadeInView>
        <div className="mt-8">
          <HowItWorksStepper variant="pinned" />
        </div>
      </section>

      {/* Section 4 — Tier preview with reactive hover telemetry swaps */}
      <section
        className="mx-auto max-w-public px-6 py-16 sm:px-10 lg:px-14"
        aria-labelledby="tiers-heading"
      >
        <FadeInView className="max-w-3xl">
          <KineticHeadline
            as="h2"
            lines={['Fits your computer']}
            scrollTrigger
            className="font-display text-h1 font-bold text-ink"
          />
          <p className="mt-2 text-body text-muted">
            VoxMind picks the right setup for your hardware on first run. Here&rsquo;s
            what each unlocks.
          </p>
        </FadeInView>
        <StaggerGroup className="mt-8 grid gap-4 md:grid-cols-3">
          <StaggerItem>
            <TierPreviewCard
              tier="A"
              name="High-end"
              tone="mint"
              points={['Everything, at full quality', 'Rich image descriptions', 'A premium voice']}
              hoverSwap="CUDA GPU · Full LLM reasoning + VLM image narration + neural TTS"
            />
          </StaggerItem>
          <StaggerItem>
            <TierPreviewCard
              tier="B"
              name="Mid-range"
              tone="blue"
              points={['Summarize and explain', 'Image descriptions', 'A pleasant neural voice']}
              hoverSwap="Balanced CPU/GPU · Fast 3B summarizer + Moondream vision + neural TTS"
              highlight
            />
          </StaggerItem>
          <StaggerItem>
            <TierPreviewCard
              tier="C"
              name="Lightweight"
              tone="amber"
              points={['Reads text aloud and summarizes', 'Reads text inside images (OCR)', 'No explanations or image descriptions']}
              hoverSwap="CPU friendly · Deterministic study cues + RapidOCR + local voice"
            />
          </StaggerItem>
        </StaggerGroup>
        <p className="mt-4 text-caption text-muted">
          Curious about the details?{' '}
          <Link href="/services" className="font-semibold text-blue-ink underline underline-offset-2">
            See the full breakdown on Services
          </Link>
          .
        </p>
      </section>

      {/* Section 5 — Closing CTA */}
      <FadeInView className="mx-auto max-w-public px-6 py-16 sm:px-10 lg:px-14">
        <SpotlightCard
          tone="mint"
          className="flex flex-col items-center justify-between gap-8 bg-paper-alt px-6 py-12 text-center sm:px-10 lg:flex-row lg:px-14 lg:text-left"
        >
          <div className="flex flex-col items-center gap-6 lg:flex-row">
            <Companion mood="idle" size="lg" />
            <div>
              <h2 className="font-display text-h1 font-bold text-ink">Ready when you are</h2>
              <p className="mt-2 max-w-[54ch] text-body text-muted">
                Create an account and turn your first document into audio. It all
                happens on your own computer.
              </p>
              <p className="mt-3 text-caption font-semibold text-mint-ink">
                ✦ Your documents stay on this device
              </p>
            </div>
          </div>
          <div className="shrink-0">
            <CtaButton size="lg">Get started</CtaButton>
          </div>
        </SpotlightCard>
      </FadeInView>
    </>
  );
}

function TierPreviewCard({
  tier,
  name,
  tone,
  points,
  hoverSwap,
  highlight,
}: {
  tier: string;
  name: string;
  tone: 'mint' | 'blue' | 'amber';
  points: string[];
  hoverSwap: string;
  highlight?: boolean;
}) {
  const badge: Record<'mint' | 'blue' | 'amber', string> = {
    mint: 'bg-mint text-white',
    blue: 'bg-blue text-white',
    amber: 'bg-sunny text-ink',
  };
  return (
    <SpotlightCard tone={tone} className={highlight ? 'h-full border-blue p-6' : 'h-full p-6'}>
      <div className="flex items-center gap-3">
        <span
          className={`flex size-11 items-center justify-center rounded-full font-display text-h2 font-extrabold ${badge[tone]}`}
        >
          {tier}
        </span>
        <div>
          <p className="font-display text-h3 font-bold text-ink">Tier {tier}</p>
          <p className="text-caption text-muted">{name}</p>
        </div>
        {highlight && <Chip tone="blue" className="ml-auto">Most common</Chip>}
      </div>
      <div className="relative mt-4 min-h-[6.25rem]">
        <ul className="space-y-2 transition-all duration-300 ease-[var(--ease-out)] group-hover:opacity-0 group-hover:-translate-y-1.5">
          {points.map((point) => (
            <li key={point} className="flex gap-2 text-body text-muted">
              <span aria-hidden="true" className="text-blue-ink">
                •
              </span>
              {point}
            </li>
          ))}
        </ul>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center opacity-0 translate-y-2 transition-all duration-300 ease-[var(--ease-out)] group-hover:opacity-100 group-hover:translate-y-0"
        >
          <div className="w-full rounded-lg border border-line bg-paper-alt p-3.5">
            <p className="font-mono text-[11px] font-bold uppercase tracking-wide text-blue-ink">
              Runtime profile
            </p>
            <p className="mt-1 text-body font-medium text-ink">{hoverSwap}</p>
          </div>
        </div>
      </div>
    </SpotlightCard>
  );
}
