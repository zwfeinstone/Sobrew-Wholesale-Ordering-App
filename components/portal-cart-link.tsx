'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ShoppingBag } from 'lucide-react';
import { useCart } from '@/components/cart-client';
import { useLocationCartCount } from '@/components/location-cart';

export function PortalCartLink({ storageKey, centerId }: { storageKey: string; centerId?: string }) {
  const { itemCount: singleCount } = useCart(storageKey);
  const itemCount = useLocationCartCount(storageKey, centerId) || singleCount;
  const pathname = usePathname();
  const active = pathname === '/portal/cart' || pathname === '/portal/checkout';

  return (
    <Link href="/portal/cart" className="portal-cart" aria-current={active ? 'page' : undefined}>
      <ShoppingBag size={22} aria-hidden="true" /> Cart <span>{itemCount}</span>
    </Link>
  );
}
