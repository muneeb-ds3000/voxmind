import { NextResponse, type NextRequest } from 'next/server';

import { TOKEN_COOKIE_NAME } from '@/lib/api/client';

/**
 * Route-level redirects (brief §3.2).
 *
 * Named `proxy`, not `middleware`: Next 16 renamed the file and the export to
 * clarify that this is a network-boundary concern.
 *
 * ⚠ This is UX, not security. It reads a NON-httpOnly cookie that merely
 * records "a token exists in localStorage" — it cannot and does not verify one.
 * Its whole job is avoiding a flash of app shell before the client-side guard
 * resolves. Anyone can set that cookie by hand; they will simply reach a screen
 * whose every API call then fails with 401, because the backend is the actual
 * boundary and checks the bearer token on every request.
 *
 * Verification state (`is_verified`) and tier selection are NOT knowable here —
 * both need an authenticated call — so those two guards live in the app-shell
 * layout, which has the user object.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasToken = request.cookies.has(TOKEN_COOKIE_NAME);

  const isAppRoute = pathname === '/app' || pathname.startsWith('/app/');
  const isAuthRoute = AUTH_ROUTES.has(pathname);
  const isLegacyPublicRoute =
    pathname === '/about' || pathname === '/services' || pathname === '/contact';

  if (pathname === '/') {
    const url = request.nextUrl.clone();
    url.pathname = hasToken ? '/app' : '/login';
    url.search = '';
    return NextResponse.redirect(url);
  }

  if (isLegacyPublicRoute) {
    const url = request.nextUrl.clone();
    url.pathname = hasToken ? '/app/system' : '/login';
    url.search = '';
    return NextResponse.redirect(url);
  }

  if (isAppRoute && !hasToken) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    // Preserve where they were headed, so signing in lands them there and not
    // on a generic home screen that discards their intent.
    url.search = `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }

  if (isAuthRoute && hasToken) {
    const url = request.nextUrl.clone();
    url.pathname = '/app';
    url.search = '';
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

/**
 * Signed-in users are bounced away from these.
 *
 * `/verify-email` and `/reset-password` are deliberately ABSENT: both are
 * reachable mid-flow while a token may already exist, and redirecting away from
 * them would strand a user who still has a code to enter.
 */
const AUTH_ROUTES = new Set(['/login', '/signup', '/forgot-password']);

export const config = {
  // Everything except Next internals and static assets.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};
