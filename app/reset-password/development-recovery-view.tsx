'use client';

import { useEffect, useState } from 'react';
import PasswordRecoveryShell from '@/components/password-recovery-shell';
import type { RecoveryViewState } from '@/lib/password-recovery';
import { ResetPasswordView } from './reset-password-view';

export function DevelopmentRecoveryView({ errorCode }: { errorCode?: string }) {
  const [state, setState] = useState<RecoveryViewState | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/reset-password/state', {
          cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: controller.signal,
        });
        if (!response.ok) throw new Error('Recovery state unavailable');
        const view = await response.json();
        if (!controller.signal.aborted) setState(view);
      } catch {
        if (!controller.signal.aborted) setState({ status: 'unavailable' });
      }
    }
    function refreshRestoredPage(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener('pageshow', refreshRestoredPage);
    void load();
    return () => {
      controller.abort();
      window.removeEventListener('pageshow', refreshRestoredPage);
    };
  }, []);

  if (state) return <ResetPasswordView state={state} errorCode={errorCode} />;
  return (
    <PasswordRecoveryShell title="Reset your password" description="Checking your reset link…">
      <noscript>Enable JavaScript to continue on the local development server.</noscript>
    </PasswordRecoveryShell>
  );
}
