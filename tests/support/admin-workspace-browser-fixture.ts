import { resolve } from 'node:path';
import { build, type Plugin } from 'vite';

/** Exercise the actual page, shell and queue without sign-in, subscriptions, writes, or a dev server. */
export async function buildAdminWorkspaceBrowserFixture() {
  const root = process.cwd();
  const data = resolve(root, 'tests/fixtures/admin-workspace-data.ts');
  const stubs = new Map([
    ['next/link', `import {createElement} from 'react';
      export default function Link({prefetch, replace, scroll, onNavigate, onClick, ...props}) {
        return createElement('a', {...props, onClick(event) {
          onClick?.(event);
          if (!event.defaultPrevented && !event.metaKey && !event.ctrlKey) onNavigate?.(event);
        }});
      }`],
    ['next/navigation', `const router={push(href){location.assign(href)},replace(href){location.replace(href)},refresh(){location.reload()}};
      export function useRouter(){return router}
      export function usePathname(){
        // Simulate an old read-only workspace effect still observing during a customer navigation.
        return new URLSearchParams(location.search).has('staleFromOrders') ? '/admin/orders' : location.pathname;
      }
      export function useSearchParams(){return new URLSearchParams(location.search)}
      export function redirect(){throw Error('Unexpected redirect')}
      export function notFound(){throw Error('Unknown fixture order')}`],
    ['@/lib/analytics', 'export function trackProductEvent(){}'],
    ['next/image', `import {createElement} from 'react'; export default function Image({fill, priority, ...props}){return createElement('img',props)}`],
    ['@/components/admin-realtime-sync', 'export function AdminRealtimeSync(){return null}'],
    ['@/components/logout-button', `import {createElement} from 'react'; export function LogoutButton(props){return createElement('button',{...props,type:'button'},'Log out')}`],
    ['@/app/admin/orders/actions', `export async function archiveSelectedOrders(){throw Error('Unexpected archive action')}
      export async function moveOrderToTrash(){throw Error('Unexpected trash action')}`],
  ]);
  const prefix = '\0staff-fixture:';
  const browserStubs: Plugin = {
    name: 'staff-fixture-stubs',
    enforce: 'pre',
    resolveId(id) {
      const key = id.startsWith(root + '/') ? '@' + id.slice(root.length) : id;
      if ([
        '@/lib/supabase/server', '@/lib/supabase/admin', '@/lib/admin-permissions', '@/lib/admin-center-scope',
        '@/lib/admin-order-status', '@/lib/payroll-status', '@/lib/admin-write-access', '@/lib/center-logins',
        '@/lib/commissions', '@/lib/email', '@/lib/order-cogs', '@/lib/quickbooks', '@/lib/shopify',
      ].includes(key)) return data;
      return stubs.has(key) ? prefix + key : null;
    },
    load(id) { return id.startsWith(prefix) ? stubs.get(id.slice(prefix.length)) : null; },
  };
  const result = await build({
    configFile: false, root, logLevel: 'warn', plugins: [browserStubs],
    resolve: { alias: { '@': root } },
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.PORTAL_PERFORMANCE_TIMINGS': '"0"' },
    oxc: { jsx: { runtime: 'automatic', development: false } },
    build: { write: false, minify: false, lib: { entry: resolve(root, 'tests/fixtures/admin-workspace.fixture.tsx'), formats: ['iife'], name: 'AdminWorkspaceFixture' } },
  });
  const outputs = (Array.isArray(result) ? result : [result]) as unknown as { output: { type: string; code?: string; fileName: string; source?: string | Uint8Array }[] }[];
  const files = outputs.flatMap(item => item.output);
  const javascript = files.filter(item => item.type === 'chunk').map(item => item.code || '').join('\n');
  const css = files.filter(item => item.fileName.endsWith('.css')).map(item => String(item.source || '')).join('\n');
  if (!javascript || !css || javascript.includes('SUPABASE_SERVICE_ROLE_KEY')) throw new Error('Admin fixture must use isolated data and application styles.');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sobrew staff · isolated QA fixture</title><style>${css}</style></head><body><div id="fixture-root"></div><script>${javascript.replaceAll('</script', '<\\/script')}</script></body></html>`;
}
