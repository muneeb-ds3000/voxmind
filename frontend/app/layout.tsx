import type { Metadata, Viewport } from 'next';

import { body, display } from '@/app/fonts';
import { Providers } from '@/app/providers';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'VoxMind — your reading buddy',
    template: '%s · VoxMind',
  },
  description:
    'Drop in any document or image and VoxMind reads it, summarizes it, or explains it out loud — right here on your computer.',
  applicationName: 'VoxMind',
};

export const viewport: Viewport = {
  themeColor: '#FFFDF7',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // `data-scroll-behavior` is what asks Next to suspend the smooth scrolling
    // this app sets globally, for the length of a route change. Up to Next 15 it
    // did that unasked; 16 leaves the page's own setting alone unless told, and
    // without it every navigation animates its way to the top of the new page
    // instead of arriving there — most visible leaving a document you had
    // scrolled halfway down.
    <html
      lang="en"
      data-scroll-behavior="smooth"
      className={`${display.variable} ${body.variable} h-full`}
    >
      <body className="flex min-h-full flex-col bg-paper text-ink">
        {/* Skip link (§14). First in the tab order, invisible until focused. */}
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-blue focus:px-4 focus:py-2 focus:font-semibold focus:text-white"
        >
          Skip to content
        </a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
