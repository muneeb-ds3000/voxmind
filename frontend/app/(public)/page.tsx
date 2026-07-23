import { Companion } from '@/components/companion/Companion';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Card';

/** Placeholder landing page — replaced by the full §5.1 build. */
export default function LandingPage() {
  return (
    <main id="main" className="mx-auto max-w-public px-6 py-24">
      <div className="flex flex-col items-start gap-8">
        <Companion mood="happy" size="xl" />
        <h1 className="font-display text-hero font-extrabold text-ink">
          Meet VoxMind — your reading buddy.
        </h1>
        <p className="max-w-[52ch] text-body text-muted">
          Drop in any document or image and VoxMind reads it, summarizes it, or
          explains it out loud — right here on your computer.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button size="lg">Try it out</Button>
          <Button size="lg" variant="secondary">
            See how it works
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Chip tone="blue">Reads PDFs, docs &amp; images</Chip>
          <Chip tone="mint">Nothing leaves your device</Chip>
          <Chip tone="amber">Natural spoken audio</Chip>
        </div>
      </div>
    </main>
  );
}
