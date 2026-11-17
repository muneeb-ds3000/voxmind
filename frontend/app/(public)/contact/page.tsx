import type { Metadata } from 'next';
import { Clock, Shield } from 'lucide-react';

import { ContactForm } from '@/components/marketing/ContactForm';
import { KineticHeadline } from '@/components/ui/KineticText';
import { FadeInView, SpotlightCard } from '@/components/ui/Motion';

export const metadata: Metadata = {
  title: 'Contact',
  description: 'Get in touch with the VoxMind team.',
};

export default function ContactPage() {
  return (
    <div className="mx-auto max-w-public px-6 py-14 sm:px-10 lg:px-14">
      <FadeInView className="max-w-3xl">
        <KineticHeadline
          lines={['Get in touch']}
          className="font-display text-hero font-extrabold leading-[1.05] tracking-[-0.02em] text-ink"
        />
        <p className="mt-4 text-reading text-muted">
          Questions about VoxMind, the project, or how it works? Send us a note.
        </p>
      </FadeInView>

      <div className="mt-12 grid gap-10 lg:grid-cols-[1.35fr_0.95fr]">
        {/* Form — 60% */}
        <FadeInView delay={0.05}>
          <ContactForm />
        </FadeInView>

        {/* Context — 40% */}
        <FadeInView delay={0.12} className="space-y-4">
          <SpotlightCard tone="blue" className="p-6">
            <h2 className="font-display text-h3 font-bold text-ink">About VoxMind</h2>
            <p className="mt-2 text-body text-muted">
              VoxMind turns documents and images into audio — a full read-aloud, a
              short summary, or a plain-language explanation — with all of the
              processing happening on your own computer.
            </p>
          </SpotlightCard>

          <SpotlightCard tone="mint" className="space-y-4 p-6">
            <ContactRow icon={<Shield className="size-4" />} label="Privacy">
              Your message is stored locally. Documents never leave your device.
            </ContactRow>
            <ContactRow icon={<Clock className="size-4" />} label="Response">
              We usually reply within a few days.
            </ContactRow>
          </SpotlightCard>

          <SpotlightCard tone="neutral" className="bg-paper-alt p-6">
            <p className="text-caption text-muted">
              Your message is stored on the project&rsquo;s own server. Like the
              rest of VoxMind, it isn&rsquo;t sent to a third-party service.
            </p>
          </SpotlightCard>
        </FadeInView>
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
