import type { Metadata } from 'next';
import Link from 'next/link';

import { Companion } from '@/components/companion/Companion';
import { CtaButton } from '@/components/marketing/CtaButton';
import { FeatureCarousel } from '@/components/marketing/FeatureCarousel';
import { HowItWorksStepper } from '@/components/marketing/HowItWorksStepper';
import { Button } from '@/components/ui/Button';
import { Card, Chip } from '@/components/ui/Card';

export const metadata: Metadata = {
  // Absolute so the root layout's "%s · VoxMind" template doesn't double-brand.
  title: { absolute: 'VoxMind — your reading buddy' },
  description:
    'Drop in any document or image and VoxMind reads it, summarizes it, or explains it out loud — right here on your computer.',
};

export default function LandingPage() {
  return (
    <>
      {/* Section 1 — Hero */}
      <section className="mx-auto max-w-public px-6 pb-8 pt-12 sm:px-10 sm:pt-16 lg:px-14">
        <div className="grid items-center gap-10 lg:grid-cols-[1.15fr_0.85fr] lg:gap-12">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full bg-blue-wash px-3.5 py-1.5 text-caption font-semibold text-blue-ink">
              ✦ 100% Local-first · Private on your device
            </span>
            <h1 className="mt-4 font-display text-[2.125rem] font-extrabold leading-[1.05] tracking-[-0.02em] text-ink sm:text-hero">
              Meet VoxMind — your reading buddy.
            </h1>
            <p className="mt-4 max-w-[60ch] text-reading text-muted">
              Drop in any document or image and VoxMind reads it, summarizes it,
              or explains it out loud — right here on your computer.
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              <CtaButton size="lg">Try it out</CtaButton>
              <Link href="#how-it-works">
                <Button size="lg" variant="secondary">
                  See how it works
                </Button>
              </Link>
            </div>
          </div>

          <Card className="flex flex-col items-center justify-center gap-6 bg-paper-alt p-8 text-center sm:p-10">
            <Companion mood="happy" size="xl" />
            <div className="space-y-1.5">
              <p className="font-display text-h3 font-bold text-ink">
                Read, summarize, explain, and listen
              </p>
              <p className="max-w-[42ch] text-caption text-muted">
                Processes PDFs, Word docs, slides, and scanned pages locally with
                hardware-adaptive AI.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <Chip tone="blue">PDF · DOCX · PPTX · OCR</Chip>
              <Chip tone="mint">Runs offline</Chip>
              <Chip tone="amber">Natural spoken audio</Chip>
            </div>
          </Card>
        </div>
      </section>

      {/* Section 2 — Feature carousel */}
      <section className="mx-auto max-w-public px-6 py-16 sm:px-10 lg:px-14" aria-labelledby="features-heading">
        <h2 id="features-heading" className="sr-only">
          What VoxMind does
        </h2>
        <FeatureCarousel />
      </section>

      {/* Section 3 — How it works */}
      <section
        id="how-it-works"
        className="mx-auto max-w-public scroll-mt-20 px-6 py-16 sm:px-10 lg:px-14"
        aria-labelledby="how-heading"
      >
        <div className="max-w-3xl">
          <h2 id="how-heading" className="font-display text-h1 font-bold text-ink">
            How it works
          </h2>
          <p className="mt-2 text-body text-muted">
            Five steps from a file to spoken audio. Step three only runs when
            there are pictures to describe and your computer can do it.
          </p>
        </div>
        <div className="mt-8">
          <HowItWorksStepper />
        </div>
      </section>

      {/* Section 4 — Tier preview */}
      <section className="mx-auto max-w-public px-6 py-16 sm:px-10 lg:px-14" aria-labelledby="tiers-heading">
        <div className="max-w-3xl">
          <h2 id="tiers-heading" className="font-display text-h1 font-bold text-ink">
            Fits your computer
          </h2>
          <p className="mt-2 text-body text-muted">
            VoxMind picks the right setup for your hardware on first run. Here&rsquo;s
            what each unlocks.
          </p>
        </div>
        <div className="mt-8 grid gap-4 md:grid-cols-3">
          <TierPreviewCard
            tier="A"
            name="High-end"
            tone="mint"
            points={['Everything, at full quality', 'Rich image descriptions', 'A premium voice']}
          />
          <TierPreviewCard
            tier="B"
            name="Mid-range"
            tone="blue"
            points={['Summarize and explain', 'Image descriptions', 'A pleasant neural voice']}
            highlight
          />
          <TierPreviewCard
            tier="C"
            name="Lightweight"
            tone="amber"
            points={['Reads text aloud and summarizes', 'Reads text inside images (OCR)', 'No explanations or image descriptions']}
          />
        </div>
        <p className="mt-4 text-caption text-muted">
          Curious about the details?{' '}
          <Link href="/services" className="font-semibold text-blue-ink underline underline-offset-2">
            See the full breakdown on Services
          </Link>
          .
        </p>
      </section>

      {/* Section 5 — Closing CTA */}
      <section className="mx-auto max-w-public px-6 py-16 sm:px-10 lg:px-14">
        <Card className="flex flex-col items-center justify-between gap-8 bg-paper-alt px-6 py-12 text-center sm:px-10 lg:flex-row lg:px-14 lg:text-left">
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
        </Card>
      </section>
    </>
  );
}

function TierPreviewCard({
  tier,
  name,
  tone,
  points,
  highlight,
}: {
  tier: string;
  name: string;
  tone: 'mint' | 'blue' | 'amber';
  points: string[];
  highlight?: boolean;
}) {
  const badge: Record<'mint' | 'blue' | 'amber', string> = {
    mint: 'bg-mint text-white',
    blue: 'bg-blue text-white',
    amber: 'bg-sunny text-ink',
  };
  return (
    <Card className={highlight ? 'border-blue p-6' : 'p-6'}>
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
      <ul className="mt-4 space-y-2">
        {points.map((point) => (
          <li key={point} className="flex gap-2 text-body text-muted">
            <span aria-hidden="true" className="text-blue-ink">
              •
            </span>
            {point}
          </li>
        ))}
      </ul>
    </Card>
  );
}
