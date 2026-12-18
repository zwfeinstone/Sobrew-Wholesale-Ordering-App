'use client';

import { ChevronDown, Menu, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { PortalCartLink } from '@/components/portal-cart-link';

const destinations = [
  { href: '/portal', label: 'Restock' },
  { href: '/portal/orders', label: 'Orders' },
  { href: '/portal/recurring-orders', label: 'Recurring' },
];

type PortalMenuProps = {
  centerId?: string;
  accountName: string;
  isAdmin: boolean;
  storageKey: string;
  children: ReactNode;
};

export function PortalMobileNav({ accountName, isAdmin, storageKey, centerId, children }: PortalMenuProps) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const initials = accountName.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();

  useEffect(() => { setOpen(false); }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('keydown', closeOnEscape);
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('focusin', closeOnOutside);
    return () => {
      document.removeEventListener('keydown', closeOnEscape);
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('focusin', closeOnOutside);
    };
  }, [open]);

  const links = destinations.map(({ href, label }) => {
    const active = pathname === href || (href !== '/portal' && pathname.startsWith(`${href}/`));
    return <Link key={href} href={href} aria-current={active ? 'page' : undefined}>{label}</Link>;
  });

  return (
    <>
      <nav aria-label="Wholesale" className="portal-desktop-links">{links}</nav>
      <div className="portal-account">
        <PortalCartLink storageKey={storageKey} centerId={centerId} />
        <div className="portal-menu" ref={menu}>
          <button
            type="button"
            aria-label={`Menu for ${accountName}`}
            aria-expanded={open}
            aria-controls={open ? 'portal-menu-links' : undefined}
            ref={trigger}
            onClick={() => setOpen((value) => !value)}
          >
            <span className="portal-avatar">{initials}</span>
            <span className="portal-account-name">{accountName}</span>
            <ChevronDown size={18} className="portal-chevron" aria-hidden="true" />
            {open ? <X size={26} className="portal-menu-icon" aria-hidden="true" /> : <Menu size={26} className="portal-menu-icon" aria-hidden="true" />}
          </button>
          {open ? (
            <nav
              id="portal-menu-links"
              aria-label="Portal menu"
              onClick={(event) => { if (event.target instanceof Element && event.target.closest('a')) setOpen(false); }}
            >
              <div className="portal-compact-links">
                <strong>{accountName}</strong>
                {links}
                <PortalCartLink storageKey={storageKey} centerId={centerId} />
              </div>
              <Link href="/portal/settings" aria-current={pathname === '/portal/settings' ? 'page' : undefined}>Account settings</Link>
              {isAdmin ? <Link href="/admin">Admin</Link> : null}
              {children}
            </nav>
          ) : null}
        </div>
      </div>
    </>
  );
}
