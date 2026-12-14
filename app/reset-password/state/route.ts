import { getRecoveryViewState } from '@/lib/password-recovery';

export const dynamic = 'force-dynamic';

const headers = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
};

// Only local development needs to isolate cookie reads from React's debug data.
export async function GET() {
  if (process.env.NODE_ENV !== 'development') return new Response(null, { status: 404, headers });
  return Response.json(await getRecoveryViewState(), { headers });
}
