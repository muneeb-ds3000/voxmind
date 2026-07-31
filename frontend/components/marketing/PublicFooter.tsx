import Link from 'next/link';

import { LogoMark } from '@/components/layout/Logo';

/**
 * Public site footer (brief §4.1).
 *
 * Four columns on desktop, stacked on mobile, with the persistent offline
 * marker — the thesis, stated calmly, on every public page. The privacy line
 * is the reworded claim (§7.0 Q15): offline processing, with email verification
 * named as the one exception.
 */
export function PublicFooter() {
  return (
    <footer className="mt-24 border-t-[1.5px] border-line bg-paper">
      <div className="mx-auto max-w-public px-5 py-12 sm:px-8">
        <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <div className="flex items-center gap-2">
              <LogoMark className="h-6 w-auto shrink-0" />
              <span className="font-display text-h3 font-extrabold text-ink">
                VoxMind
              </span>
            </div>
            <p className="mt-3 max-w-[32ch] text-caption text-muted">
              Processes your documents entirely on your computer. Account email
              verification is the one feature that uses the internet.
            </p>
          </div>

          <FooterColumn
            title="Product"
            links={[
              { href: '/services', label: 'Services' },
              { href: '/signup', label: 'Get started' },
              { href: '/login', label: 'Log in' },
            ]}
          />
          <FooterColumn
            title="More"
            links={[
              { href: '/about', label: 'About' },
              { href: '/contact', label: 'Contact' },
            ]}
          />
          <div>
            <p className="text-label font-semibold text-ink">Private by design</p>
            <p className="mt-2 text-caption text-muted">
              Your documents are processed on your own device and never uploaded.
            </p>
            <p className="mt-1 text-caption text-muted">
              Built by Muneeb Ahmad &amp; Khushbakht Khalid
            </p>
          </div>
        </div>

        <div className="mt-10 flex flex-col items-start justify-between gap-2 border-t-[1.5px] border-line pt-6 sm:flex-row sm:items-center">
          <p className="text-caption text-muted">
            © {new Date().getFullYear()} VoxMind
          </p>
          <p className="text-caption font-semibold text-mint-ink">✦ Runs offline</p>
        </div>
      </div>
    </footer>
  );
}

function FooterColumn({
  title,
  links,
}: {
  title: string;
  links: { href: string; label: string }[];
}) {
  return (
    <div>
      <p className="text-label font-semibold text-ink">{title}</p>
      <ul className="mt-2 space-y-1.5">
        {links.map((link) => (
          <li key={link.href}>
            <Link
              href={link.href}
              className="rounded-sm text-caption text-muted underline-offset-2 hover:text-ink hover:underline"
            >
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
