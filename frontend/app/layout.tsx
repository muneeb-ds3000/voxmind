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
      suppressHydrationWarning
      className={`${display.variable} ${body.variable} h-full`}
    >
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{if(window.voxmindDesktop&&window.voxmindDesktop.isDesktop&&window.voxmindDesktop.platform==='win32'){document.documentElement.dataset.desktopTitlebar='1';}var raw=localStorage.getItem('voxmind.prefs.v1');if(!raw)return;var p=JSON.parse(raw);var t=p&&p.theme;if(t==='system'){t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'paper';}if(t&&['paper','sepia','sage','dark','midnight','nord'].indexOf(t)!==-1){document.documentElement.dataset.theme=t;}var hl=p&&p.readAlongHighlightColor;document.documentElement.dataset.readHighlight=(hl&&['blue','mint','violet','amber','rose'].indexOf(hl)!==-1)?hl:'blue';var sizes={S:'0.9375rem',M:'1.0625rem',L:'1.25rem',XL:'1.5rem'};if(p&&sizes[p.readingSize]){document.documentElement.style.setProperty('--reading-size',sizes[p.readingSize]);}if(p&&p.lineSpacing){document.documentElement.style.setProperty('--reading-leading',p.lineSpacing);}document.documentElement.style.setProperty('--reading-font',p&&p.readingFont==='serif'?"Georgia, Cambria, 'Times New Roman', serif":'var(--font-body)');document.documentElement.style.setProperty('--reading-width',p&&p.readingWidth==='focused'?'72ch':'100%');if(p&&p.readingMode==='dyslexic'){document.documentElement.classList.add('font-dyslexic-active');}}catch(e){}})();`,
          }}
        />
      </head>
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
