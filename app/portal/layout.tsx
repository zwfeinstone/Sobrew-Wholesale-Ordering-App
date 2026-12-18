import Image from 'next/image';
import Link from 'next/link';
import { Suspense } from 'react';
import { LogoutButton } from '@/components/logout-button';
import { PageLoading } from '@/components/page-loading';
import { PortalMobileNav } from '@/components/portal-mobile-nav';
import { requireUser } from '@/lib/auth';
import { cartStorageKeyForUser } from '@/lib/cart';
import '../portal-design.css';

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const { user, profile } = await requireUser();
  const accountName = profile.is_admin ? 'Admin' : profile.center?.name?.trim() || 'Account';

  return (
    <div className="portal-shell">
      <header className="portal-header">
        <div className="portal-header-inner">
          <Link href="/portal" className="portal-wordmark" aria-label="Sobrew Ordering · Restock">
            <Image src="/sobrew-logo.png" alt="" width={64} height={64} sizes="(max-width: 640px) 44px, 56px" priority />
            <span>Sobrew<small>Wholesale</small></span>
          </Link>
          <PortalMobileNav
            centerId={profile.center_id ?? user.id}
            storageKey={cartStorageKeyForUser(user.id)}
            accountName={accountName}
            isAdmin={Boolean(profile.is_admin)}
          >
            <LogoutButton className="portal-logout" />
          </PortalMobileNav>
        </div>
      </header>
      <main className="portal-main">
        <Suspense fallback={<PageLoading label="Loading your portal…" />}>{children}</Suspense>
      </main>
    </div>
  );
}
