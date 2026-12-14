import './globals.css';
import './workspace.css';
import './brand.css';
import type { Metadata } from 'next';
import { Suspense, type ReactNode } from 'react';
import AppTelemetry from '@/components/app-telemetry';
import { ButtonPressLock } from '@/components/button-press-lock';
import { NumberInputScrollGuard } from '@/components/number-input-scroll-guard';
import { PageLoading } from '@/components/page-loading';
import { SaveScrollRestoration } from '@/components/save-scroll-restoration';

const appUrl = 'https://app.sobrew.com';
const title = 'Sobrew Coffee Wholesale Ordering Portal';
const description =
  'Online ordering portal for Sobrew specialty coffee customers, including wholesale coffee programs for recovery centers, offices, churches, restaurants, and organizations.';

export const metadata: Metadata = {
  metadataBase: new URL(appUrl),
  applicationName: 'Sobrew Coffee Wholesale',
  category: 'Food and Drink',
  title: {
    default: title,
    template: '%s | Sobrew Coffee Wholesale',
  },
  description,
  keywords: [
    'Sobrew coffee',
    'specialty coffee',
    'wholesale coffee',
    'coffee ordering portal',
    'recovery center coffee',
    'office coffee',
    'restaurant coffee',
    'coffee service',
  ],
  alternates: {
    canonical: '/',
  },
  openGraph: {
    title,
    description,
    url: appUrl,
    siteName: 'Sobrew Coffee Wholesale',
    images: [
      {
        url: '/sobrew-logo.png',
        width: 512,
        height: 512,
        alt: 'Sobrew coffee logo',
      },
    ],
    type: 'website',
  },
  twitter: {
    card: 'summary',
    title,
    description,
    images: ['/sobrew-logo.png'],
  },
  icons: {
    icon: '/favicon.ico',
    shortcut: '/favicon.ico',
    apple: '/sobrew-logo.png',
  },
  manifest: '/manifest.webmanifest',
  other: {
    'business:industry': 'Specialty coffee wholesale',
    'product:category': 'Coffee',
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <ButtonPressLock />
        <NumberInputScrollGuard />
        <SaveScrollRestoration />
        <Suspense fallback={<main className="mx-auto max-w-3xl px-5 py-12"><PageLoading label="Opening Sobrew…" /></main>}>
          {children}
        </Suspense>
        <AppTelemetry />
      </body>
    </html>
  );
}
