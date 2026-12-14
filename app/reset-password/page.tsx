import type { Metadata } from 'next';
import { getRecoveryViewState } from '@/lib/password-recovery';
import { DevelopmentRecoveryView } from './development-recovery-view';
import { ResetPasswordView } from './reset-password-view';

export const metadata: Metadata = {
  title: 'Reset your password',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function ResetPasswordPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const errorCode = typeof params.error === 'string' ? params.error : undefined;
  // Empty query values can bypass the Next rewrite. Never show an older
  // pending form in response to a malformed link.
  if (params.token_hash !== undefined || params.code !== undefined) {
    return <ResetPasswordView state={{ status: 'invalid' }} />;
  }
  if (errorCode === 'invalid_link' || errorCode === 'update_unconfirmed') {
    return <ResetPasswordView state={{ status: 'invalid' }} errorCode={errorCode} />;
  }

  if (process.env.NODE_ENV === 'development') {
    // Development Flight traces can include the resolved cookie jar and Auth
    // responses. Keep those reads in a Route Handler, outside the React render.
    // Recheck on same-URL redirects after verification, including retries.
    return <DevelopmentRecoveryView key={crypto.randomUUID()} errorCode={errorCode} />;
  }
  return <ResetPasswordView state={await getRecoveryViewState()} errorCode={errorCode} />;
}
