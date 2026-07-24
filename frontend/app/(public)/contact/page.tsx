import type { Metadata } from 'next';
import { Clock, Mail, MapPin } from 'lucide-react';

import { ContactForm } from '@/components/marketing/ContactForm';
import { Card } from '@/components/ui/Card';

export const metadata: Metadata = {
  title: 'Contact',
  description: 'Get in touch with the VoxMind team.',
};

export default function ContactPage() {
  return (
    <div className="mx-auto max-w-public px-5 py-14 sm:px-8">
      <header className="max-w-2xl">
        <h1 className="font-display text-hero font-extrabold leading-[1.05] tracking-[-0.02em] text-ink">
          Get in touch
        </h1>
        <p className="mt-4 text-reading text-muted">
          Questions about VoxMind, the project, or how it works? Send us a note.
        </p>
      </header>

      <div className="mt-12 grid gap-10 lg:grid-cols-[3fr_2fr]">
        {/* Form — 60% */}
        <div>
          <ContactForm />
        </div>

        {/* Context — 40% */}
        <aside className="space-y-4">
          <Card className="p-6">
            <h2 className="font-display text-h3 font-bold text-ink">The project</h2>
            <p className="mt-2 text-body text-muted">
              VoxMind is a final-year project by BSSE students at The University
              of Lahore — an AI-based multimodal content understanding and audio
              generation system.
            </p>
            <p className="mt-2 text-caption text-muted">Project FYP-F25-04</p>
          </Card>

          <Card className="space-y-4 p-6">
            <ContactRow icon={<MapPin className="size-4" />} label="University">
              The University of Lahore, Lahore, Pakistan
            </ContactRow>
            <ContactRow icon={<Mail className="size-4" />} label="Supervisor">
              Mr. Muhammad Rizwan Amin
            </ContactRow>
            <ContactRow icon={<Clock className="size-4" />} label="Response">
              We usually reply within a few days.
            </ContactRow>
          </Card>

          <Card className="bg-paper-alt p-6">
            <p className="text-caption text-muted">
              Your message is stored on the project&rsquo;s own server. Like the
              rest of VoxMind, it isn&rsquo;t sent to a third-party service.
            </p>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function ContactRow({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 text-blue-ink">{icon}</span>
      <div>
        <p className="text-label font-semibold text-ink">{label}</p>
        <p className="text-body text-muted">{children}</p>
      </div>
    </div>
  );
}
