'use client';

import { ArrowLeft, ArrowUpRight, ChevronRight, Search, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { AdminNavigationLink } from '@/components/admin-navigation';

type Destination = { href: string; name: string; group: string };

export function AdminTopbar({ destinations }: { destinations: Destination[] }) {
  const pathname = usePathname();
  const [query, setQuery] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const matches = destinations.filter(({ href }) =>
    href === pathname || (href !== '/admin' && pathname.startsWith(href + '/'))
  );
  const current = matches.sort((a, b) => b.href.length - a.href.length)[0];
  const showBack = current?.href === '/admin/orders' && pathname !== current.href;
  const results = destinations.filter(({ name, group, href }) =>
    [name, group, href === '/admin/users' ? 'Centers' : ''].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  );

  function open() {
    dialog.current?.showModal();
    search.current?.focus();
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
          !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      open();
    };
    const close = () => dialog.current?.close();
    window.addEventListener('keydown', onKey);
    window.addEventListener('admin:navigation-start', close);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('admin:navigation-start', close);
    };
  }, []);
  useEffect(() => { dialog.current?.close(); }, [pathname]);

  return <>
    <div className={showBack ? 'admin-topbar has-order-back' : 'admin-topbar'}>
      {showBack ? (
        <AdminNavigationLink href="/admin/orders" label="Orders"><ArrowLeft aria-hidden="true" />Back to orders</AdminNavigationLink>
      ) : (
        <span className="staff-path">
          {current?.group && <>{current.group}<ChevronRight aria-hidden="true" size={14} /></>}
          <strong>{current?.name ?? 'Workspace'}</strong>
        </span>
      )}
      <button type="button" aria-haspopup="dialog" className="staff-jump" onClick={open} aria-keyshortcuts="Meta+k Control+k">
        <Search size={15} aria-hidden="true" />Find a page
      </button>
      <Link className="staff-customer-link" href="/portal" prefetch={false}>Customer portal <ArrowUpRight aria-hidden="true" /></Link>
    </div>
    <dialog ref={dialog} className="staff-finder" aria-label="Find a page"
      onClose={() => setQuery('')} onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div>
        <div className="staff-finder-bar">
          <Search aria-hidden="true" size={20} />
          <input ref={search} type="search" aria-label="Search pages" placeholder="Search pages" autoComplete="off"
            value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              const first = dialog.current?.querySelector('a');
              if (event.key === 'Enter') first?.click();
              if (event.key === 'ArrowDown' && first) { event.preventDefault(); first.focus(); }
            }} />
          <button type="button" aria-label="Close search" className="icon-button" onClick={() => dialog.current?.close()}><X aria-hidden="true" /></button>
        </div>
        <nav aria-label="Matching pages" onClick={event => {
          if ((event.target as Element).closest('a')) dialog.current?.close();
        }}>
          {!results.length && <p role="status">No matching pages. Try another search.</p>}
          {results.map(({ name, href, group }) => (
            <AdminNavigationLink key={href} href={href} label={name} aria-current={href === pathname ? 'page' : undefined}>
              <strong>{name}</strong><span>{group}</span><ChevronRight aria-hidden="true" size={15} />
            </AdminNavigationLink>
          ))}
        </nav>
      </div>
    </dialog>
  </>;
}
