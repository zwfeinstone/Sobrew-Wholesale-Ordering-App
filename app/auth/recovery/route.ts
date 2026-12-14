import { NextRequest, NextResponse } from 'next/server';
import { isRecoveryToken, pendingRecoveryCode, RECOVERY_COOKIE, RECOVERY_COOKIE_PATH, RECOVERY_SESSION_COOKIE } from '@/lib/password-recovery';

export const dynamic = 'force-dynamic';

function recoveryResponse(invalid = false) {
  // Preserve the host that owns the cookie, even when Next normalizes a
  // loopback address to localhost. Never redirect to a caller-provided URL.
  const response = new NextResponse(null, {
    status: 303,
    headers: { Location: invalid ? '/reset-password?error=invalid_link' : '/reset-password' },
  });
  response.headers.set('Cache-Control', 'private, no-store, max-age=0');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
}

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('token_hash');
  const code = request.nextUrl.searchParams.get('code');
  const type = request.nextUrl.searchParams.get('type');
  const params = request.nextUrl.searchParams;
  const invalid = params.has('error') || (type !== null && type !== 'recovery')
    || params.getAll('type').length > 1 || params.getAll('token_hash').length + params.getAll('code').length !== 1;
  const pending = !invalid && isRecoveryToken(token) ? token
    : !invalid && !request.nextUrl.searchParams.has('token_hash') && code ? pendingRecoveryCode(code) : null;

  if (pending) {
    // Remove the bearer token from the visible URL before rendering any page.
    // Do not consume it on GET: email security scanners can open links first.
    const response = recoveryResponse();
    response.cookies.set(RECOVERY_COOKIE, pending, {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
      path: RECOVERY_COOKIE_PATH, maxAge: 60 * 60,
    });
    response.cookies.set(RECOVERY_SESSION_COOKIE, '', { path: RECOVERY_COOKIE_PATH, maxAge: 0 });
    return response;
  }

  const failure = recoveryResponse(true);
  failure.cookies.set(RECOVERY_COOKIE, '', { path: RECOVERY_COOKIE_PATH, maxAge: 0 });
  failure.cookies.set(RECOVERY_SESSION_COOKIE, '', { path: RECOVERY_COOKIE_PATH, maxAge: 0 });
  return failure;
}
