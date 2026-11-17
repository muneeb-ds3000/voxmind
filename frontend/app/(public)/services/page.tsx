import type { Metadata } from 'next';
import { Check, Minus } from 'lucide-react';

import { CtaButton } from '@/components/marketing/CtaButton';
import { HowItWorksStepper } from '@/components/marketing/HowItWorksStepper';
import { Card, Chip } from '@/components/ui/Card';
import { KineticHeadline } from '@/components/ui/KineticText';
import {
  FadeInView,
  SpotlightCard,
  StaggerGroup,
  StaggerItem,
} from '@/components/ui/Motion';

export const metadata: Metadata = {
  title: 'Services',
  description:
    'What VoxMind accepts, what it produces, and how it adapts to your computer — stated honestly, including what each tier can and cannot do.',
};

const DOC_FORMATS = ['PDF', 'DOCX', 'TXT', 'EPUB', 'PPTX', 'DOC / PPT (legacy)', 'RTF', 'Markdown'];
const IMAGE_FORMATS = ['JPG / JPEG', 'PNG', 'TIFF', 'HEIC / HEIF', 'WebP'];

/** Feature × tier availability (Impl. Ref. §8). The honest Tier C row lives here. */
const TIER_TABLE: { label: string; a: boolean; b: boolean; c: boolean }[] = [
  { label: 'Summarize', a: true, b: true, c: true },
  { label: 'Explain (plain language)', a: true, b: true, c: false },
  { label: 'Describe images', a: true, b: true, c: false },
  { label: 'Read text in images (OCR)', a: true, b: true, c: true },
  { label: 'Spoken audio', a: true, b: true, c: true },
];

export default function ServicesPage() {
  return (
    <div className="mx-auto max-w-public px-6 py-14 sm:px-10 lg:px-14">
      <header className="grid items-start gap-8 lg:grid-cols-[1.2fr_0.8fr] lg:gap-12">
        <FadeInView>
          <KineticHeadline
            lines={['What VoxMind does —', 'and what it doesn\u2019t.']}
            className="font-display text-hero font-extrabold leading-[1.05] tracking-[-0.02em] text-ink"
          />
          <p className="mt-4 max-w-[62ch] text-reading text-muted">
            Everything here runs on your own computer. This page is deliberately
            honest about the limits, because the right expectations matter more
            than a longer feature list.
          </p>
        </FadeInView>

        <FadeInView delay={0.1}>
          <SpotlightCard tone="blue" className="bg-paper-alt p-6 sm:p-7">
            <p className="text-label font-semibold text-blue-ink">Supported pipeline</p>
            <p className="mt-2 text-body text-muted">
              Accepts documents and images up to 50 MB, extracts clean structured
              Markdown, optionally summarizes or explains, and synthesizes natural
              spoken audio.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Chip tone="blue">8 document formats</Chip>
              <Chip tone="mint">5 image formats + OCR</Chip>
              <Chip tone="amber">3 hardware tiers</Chip>
            </div>
          </SpotlightCard>
        </FadeInView>
      </header>

      {/* 1 — What you can put in */}
      <section className="mt-14" aria-labelledby="input-heading">
        <FadeInView>
          <h2 id="input-heading" className="font-display text-h1 font-bold text-ink">
            What you can put in
          </h2>
        </FadeInView>
        <StaggerGroup className="mt-6 grid gap-4 sm:grid-cols-2">
          <StaggerItem>
            <SpotlightCard tone="blue" className="h-full p-6">
              <h3 className="font-display text-h3 font-bold text-ink">Documents</h3>
              <div className="mt-3 flex flex-wrap gap-2">
                {DOC_FORMATS.map((f) => (
                  <Chip key={f} tone="blue">
                    {f}
                  </Chip>
                ))}
              </div>
            </SpotlightCard>
          </StaggerItem>
          <StaggerItem>
            <SpotlightCard tone="mint" className="h-full p-6">
              <h3 className="font-display text-h3 font-bold text-ink">Images</h3>
              <div className="mt-3 flex flex-wrap gap-2">
                {IMAGE_FORMATS.map((f) => (
                  <Chip key={f} tone="mint">
                    {f}
                  </Chip>
                ))}
              </div>
            </SpotlightCard>
          </StaggerItem>
        </StaggerGroup>
        <p className="mt-3 text-caption text-muted">Up to 50 MB per file.</p>
      </section>

      {/* 2 — What comes out */}
      <section className="mt-16" aria-labelledby="output-heading">
        <FadeInView>
          <h2 id="output-heading" className="font-display text-h1 font-bold text-ink">
            What comes out
          </h2>
          <p className="mt-2 max-w-3xl text-body text-muted">
            Three output modes, each shown as text and playable as audio. Summarize
            and Explain are genuinely different features, not two names for one.
          </p>
        </FadeInView>
        <StaggerGroup className="mt-6 grid gap-4 md:grid-cols-3">
          <StaggerItem>
            <OutputCard
              title="Full text"
              desc="Every word, read aloud exactly as written."
            />
          </StaggerItem>
          <StaggerItem>
            <OutputCard
              title="Summarize"
              desc="The key points, condensed. Available on every tier."
            />
          </StaggerItem>
          <StaggerItem>
            <OutputCard
              title="Explain"
              desc="The content rewritten in simple, plain language."
              note="Needs Tier A or B."
            />
          </StaggerItem>
        </StaggerGroup>
      </section>

      {/* 3 — Tier table */}
      <section className="mt-16" aria-labelledby="tier-heading">
        <h2 id="tier-heading" className="font-display text-h1 font-bold text-ink">
          How it adapts to your computer
        </h2>
        <p className="mt-2 max-w-3xl text-body text-muted">
          On first run, VoxMind detects your hardware and picks a tier. Reading
          text inside images works on every tier; plain-language explanations and
          descriptions of pictures need a bit more power.
        </p>
        <Card className="mt-6 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b-[1.5px] border-line">
                  <th className="px-4 py-3 text-label font-semibold text-muted">Feature</th>
                  <th className="px-4 py-3 text-center text-label font-semibold text-muted">Tier A</th>
                  <th className="px-4 py-3 text-center text-label font-semibold text-muted">Tier B</th>
                  <th className="px-4 py-3 text-center text-label font-semibold text-muted">Tier C</th>
                </tr>
              </thead>
              <tbody>
                {TIER_TABLE.map((row) => (
                  <tr key={row.label} className="border-b-[1.5px] border-line last:border-0">
                    <td className="px-4 py-3 text-body text-ink">{row.label}</td>
                    <Cell on={row.a} />
                    <Cell on={row.b} />
                    <Cell on={row.c} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <p className="mt-3 text-caption text-muted">
          Tier C is a genuinely useful, stripped-down experience for older or
          budget machines — not a broken one.
        </p>
      </section>

      {/* 4 — Pipeline */}
      <section className="mt-16" aria-labelledby="pipeline-heading">
        <h2 id="pipeline-heading" className="font-display text-h1 font-bold text-ink">
          The pipeline
        </h2>
        <div className="mt-8">
          <HowItWorksStepper />
        </div>
      </section>

      {/* 5 — Privacy */}
      <section className="mt-16" aria-labelledby="privacy-heading">
        <Card className="grid gap-8 bg-paper-alt p-6 sm:p-8 lg:grid-cols-2">
          <div>
            <h2 id="privacy-heading" className="font-display text-h1 font-bold text-ink">
              What &ldquo;offline&rdquo; really means
            </h2>
            <p className="mt-3 text-body text-muted">
              VoxMind processes your documents entirely offline. OCR, summarizing,
              explaining, image understanding, and speech all run on your computer,
              and no document content ever leaves it.
            </p>
          </div>
          <div className="space-y-4">
            <p className="text-body text-muted">
              <span className="font-semibold text-ink">The one exception:</span>{' '}
              verifying your account email sends a short code over the internet.
              That&rsquo;s the only feature that uses the network — nothing else does.
            </p>
            <p className="text-caption text-muted">
              Honest boundary: the login separates people who share one computer;
              it is not encryption at rest. The real privacy guarantee comes from
              processing staying on your device.
            </p>
          </div>
        </Card>
      </section>

      <section className="mt-16 text-center">
        <div className="flex justify-center">
          <CtaButton size="lg">Try it out</CtaButton>
        </div>
      </section>
    </div>
  );
}

function OutputCard({ title, desc, note }: { title: string; desc: string; note?: string }) {
  return (
    <SpotlightCard tone={note ? 'amber' : 'blue'} className="h-full p-6">
      <h3 className="font-display text-h3 font-bold text-ink">{title}</h3>
      <p className="mt-2 text-body text-muted">{desc}</p>
      {note && (
        <Chip tone="amber" className="mt-3">
          {note}
        </Chip>
      )}
    </SpotlightCard>
  );
}

function Cell({ on }: { on: boolean }) {
  return (
    <td className="px-4 py-3 text-center">
      {on ? (
        <Check className="mx-auto size-4 text-mint-ink" aria-label="Available" />
      ) : (
        <Minus className="mx-auto size-4 text-muted" aria-label="Not available" />
      )}
    </td>
  );
}
