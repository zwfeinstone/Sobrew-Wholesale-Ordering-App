import { env } from '@/lib/env';
import { deliverCheckoutEmails } from '@/lib/portal-checkout-emails';

export const maxDuration = 300;

// Matches the claim limit in public.claim_portal_checkout_email_jobs.
const PAGE_SIZE = 110;
const MAX_PAGES = 20;

export async function GET(request: Request) {
  if (!env.cronSecret || request.headers.get('authorization') !== `Bearer ${env.cronSecret}`) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  // Drain backlogs before older retries fall outside the provider's dedupe
  // window. Never claim more if another page is unlikely to finish in time.
  const deadline = performance.now() + (maxDuration - 30) * 1000;
  let longestPage = 0;
  const totals = { sent: 0, failed: 0 };
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const started = performance.now();
    const result = await deliverCheckoutEmails(null);
    if (!result) return Response.json({ ...totals, error: 'Email queue unavailable' }, { status: 500 });
    totals.sent += result.sent;
    totals.failed += result.failed;
    if (result.failed) {
      console.warn('[checkout] email retries failed, review before the 23-hour cutoff', { page, failed: result.failed });
    }
    if (result.sent + result.failed < PAGE_SIZE) {
      return Response.json(totals, { status: totals.failed ? 207 : 200 });
    }
    const now = performance.now();
    longestPage = Math.max(longestPage, now - started);
    if (now + longestPage >= deadline) break;
  }

  console.warn('[checkout] retry budget reached with a full page, check for remaining email jobs', totals);
  return Response.json({ ...totals, incomplete: true }, { status: 207 });
}
