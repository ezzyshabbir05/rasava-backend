import { NextResponse, type NextRequest } from 'next/server';

const PUBLIC_PATHS = ['/login', '/api/auth', '/api/health', '/api/v1', '/healthz', '/readyz'];

/**
 * Next.js 16 lightweight optimistic redirect.
 * IMPORTANT: Never treat this as the security boundary — every Server Component,
 * Server Action, and Route Handler verifies DB sessions + permissions directly.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon') ||
    pathname.endsWith('.svg') ||
    pathname.endsWith('.png') ||
    PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))
  ) {
    return NextResponse.next();
  }

  const hasSessionCookie =
    request.cookies.has('rasava.session_token') ||
    request.cookies.has('__Secure-rasava.session_token');

  if (!hasSessionCookie) {
    const loginUrl = new URL('/login', request.url);
    if (pathname !== '/') {
      loginUrl.searchParams.set('next', `${pathname}${request.nextUrl.search}`);
    }
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
