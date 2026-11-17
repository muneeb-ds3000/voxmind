import { PublicCursor } from '@/components/marketing/PublicCursor';
import { PublicFooter } from '@/components/marketing/PublicFooter';
import { PublicHeader } from '@/components/marketing/PublicHeader';
import { SmoothScrollProvider } from '@/components/marketing/SmoothScrollProvider';
import { ScrollProgressBar } from '@/components/ui/KineticText';

/** Public marketing shell: sticky header + footer around the page (brief §4.1). */
export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <SmoothScrollProvider>
      <ScrollProgressBar />
      <PublicCursor />
      <div className="flex min-h-dvh flex-col">
        <PublicHeader />
        <main id="main" className="flex-1">
          {children}
        </main>
        <PublicFooter />
      </div>
    </SmoothScrollProvider>
  );
}
