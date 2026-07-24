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
      <section className="mx-auto max-w-public px-5 pb-8 pt-14 sm:px-8 sm:pt-20">
        <div className="grid items-center gap-10 lg:grid-cols-[1.1fr_0.9fr]">
          <div>
            <h1 className="font-display text-[2.125rem] font-extrabold leading-[1.05] tracking-[-0.02em] text-ink sm:text-hero">
              Meet VoxMind — your reading buddy.
            </h1>
            <p className="mt-4 max-w-[52ch] text-reading text-muted">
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
            <div className="mt-6 flex flex-wrap gap-2">
              <Chip tone="blue">📄 Reads PDFs, docs &amp; images</Chip>
              <Chip tone="mint">🔒 Nothing leaves your device</Chip>
              <Chip tone="amber">🔊 Natural spoken audio</Chip>
            </div>
          </div>

          <div className="flex justify-center lg:justify-end">
            <Companion mood="happy" size="xl" />
          </div>
        </div>
      </section>

      {/* Section 2 — Feature carousel */}
      <section className="mx-auto max-w-public px-5 py-16 sm:px-8" aria-labelledby="features-heading">
        <h2 id="features-heading" className="sr-only">
          What VoxMind does
        </h2>
        <FeatureCarousel />
      </section>

      {/* Section 3 — How it works */}
      <section
        id="how-it-works"
        className="mx-auto max-w-public scroll-mt-20 px-5 py-16 sm:px-8"
        aria-labelledby="how-heading"
      >
        <div className="max-w-2xl">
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
      <section className="mx-auto max-w-public px-5 py-16 sm:px-8" aria-labelledby="tiers-heading">
        <div className="max-w-2xl">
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
      <section className="mx-auto max-w-public px-5 py-16 sm:px-8">
        <Card className="flex flex-col items-center gap-5 bg-paper-alt px-6 py-14 text-center">
          <Companion mood="idle" size="lg" />
          <h2 className="font-display text-h1 font-bold text-ink">Ready when you are</h2>
          <p className="max-w-[46ch] text-body text-muted">
            Create an account and turn your first document into audio. It all
            happens on your own computer.
          </p>
          <CtaButton size="lg">Get started</CtaButton>
          <p className="text-caption font-semibold text-mint-ink">
            ✦ Your documents stay on this device
          </p>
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
