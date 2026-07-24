import type { Metadata } from 'next';

import { Avatar } from '@/components/layout/Avatar';
import { CtaButton } from '@/components/marketing/CtaButton';
import { Card } from '@/components/ui/Card';

export const metadata: Metadata = {
  title: 'About',
  description:
    'VoxMind is a final-year project that turns documents and images into audio, entirely on your own computer.',
};

const TEAM = [
  { name: 'Muneeb Ahmad', sap: '70143280', id: 1 },
  { name: 'Khushbakht Khalid', sap: '70141514', id: 2 },
];

const MODULES = [
  ['Document input', 'Reads text straight out of PDFs, Word, PowerPoint, EPUB, and more.'],
  ['Image understanding', 'OCR for text in images, and descriptions of the pictures themselves.'],
  ['Text understanding', 'Summarizes the key points, or rewrites content in plain language.'],
  ['Audio generation', 'Turns the result into natural spoken audio you can play or download.'],
  ['History', 'Keeps a private record of everything you’ve processed, per account.'],
];

export default function AboutPage() {
  return (
    <div className="mx-auto max-w-public px-5 py-14 sm:px-8">
      <header className="max-w-2xl">
        <h1 className="font-display text-hero font-extrabold leading-[1.05] tracking-[-0.02em] text-ink">
          A reading buddy that stays on your computer.
        </h1>
        <p className="mt-4 text-reading text-muted">
          VoxMind takes the documents and images you already have and turns them
          into something you can listen to — a full read-aloud, a short summary,
          or a plain-language explanation. All of the understanding happens
          locally, on your own machine.
        </p>
      </header>

      {/* The problem */}
      <section className="mt-14 grid gap-8 lg:grid-cols-2" aria-labelledby="problem-heading">
        <div>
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
        </div>
        <div>
          <h2 className="font-display text-h1 font-bold text-ink">Why local-first</h2>
          <p className="mt-3 text-body text-muted">
            VoxMind runs the AI on your computer instead of sending your files to
            a cloud service. Your documents stay private, it keeps working without
            an internet connection, and there&rsquo;s no per-use cost. The one
            exception is verifying your account email — the single feature that
            uses the network, and we say so plainly.
          </p>
        </div>
      </section>

      {/* Team */}
      <section className="mt-16" aria-labelledby="team-heading">
        <h2 id="team-heading" className="font-display text-h1 font-bold text-ink">
          The team
        </h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {TEAM.map((member) => (
            <Card key={member.sap} className="flex items-center gap-4 p-5">
              <Avatar name={member.name} userId={member.id} size="lg" />
              <div>
                <p className="font-display text-h3 font-bold text-ink">{member.name}</p>
                <p className="text-caption text-muted tabular">SAP {member.sap}</p>
              </div>
            </Card>
          ))}
        </div>
        <p className="mt-4 text-body text-muted">
          Supervised by <span className="font-semibold text-ink">Mr. Muhammad Rizwan Amin</span>,
          Department of Software Engineering, The University of Lahore.
        </p>
        <p className="mt-1 text-caption text-muted">
          Project FYP-F25-04 · BSSE, Spring 2023–2027.
        </p>
      </section>

      {/* How it was built */}
      <section className="mt-16" aria-labelledby="build-heading">
        <h2 id="build-heading" className="font-display text-h1 font-bold text-ink">
          How it&rsquo;s built
        </h2>
        <p className="mt-2 text-body text-muted">
          Five modules, each handling one part of the journey from a file to audio.
        </p>
        <div className="mt-6 space-y-3">
          {MODULES.map(([title, desc]) => (
            <Card key={title} className="flex flex-col gap-1 p-5 sm:flex-row sm:gap-6">
              <p className="w-48 shrink-0 font-display text-h3 font-bold text-ink">
                {title}
              </p>
              <p className="text-body text-muted">{desc}</p>
            </Card>
          ))}
        </div>
      </section>

      <section className="mt-16 rounded-xl bg-paper-alt px-6 py-12 text-center">
        <h2 className="font-display text-h1 font-bold text-ink">Try it for yourself</h2>
        <p className="mx-auto mt-2 max-w-[44ch] text-body text-muted">
          Create an account and process your first document — it stays on your
          computer.
        </p>
        <div className="mt-6 flex justify-center">
          <CtaButton size="lg">Get started</CtaButton>
        </div>
      </section>
    </div>
  );
}
