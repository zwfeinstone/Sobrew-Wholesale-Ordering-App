import { Suspense, use } from 'react';
import { UserWizard } from '@/components/user-wizard';
import { adminCanEdit, requireAdminSectionView } from '@/lib/admin-permissions';
import { createClient } from '@/lib/supabase/server';

const CATALOG_TIMEOUT_MS = 6_000;

async function loadCustomerWizard() {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.from('products')
      .select('id,name,category,sku')
      .eq('active', true)
      .order('name', { ascending: true })
      .abortSignal(AbortSignal.timeout(CATALOG_TIMEOUT_MS));
    if (!error && data) return <UserWizard products={data} />;
    console.warn('[customer-wizard] Could not load product catalog', { code: error?.code });
  } catch {
    console.warn('[customer-wizard] Could not load product catalog');
  }
  return (
    <section className="card space-y-3" role="alert">
      <h2 className="text-xl font-semibold">Could not load the product catalog</h2>
      <p>Reload the setup form or return to Customers.</p>
      <div className="flex flex-wrap gap-3">
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="btn-primary" href="/admin/users/new">Reload setup form</a>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="btn-secondary" href="/admin/users">Back to Customers</a>
      </div>
    </section>
  );
}

function CustomerWizardWithCatalog({ wizard }: { wizard: ReturnType<typeof loadCustomerWizard> }) {
  return use(wizard);
}

export default async function NewUserWizardPage(
  props: {
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
  }
) {
  const searchParams = await props.searchParams;
  const current = await requireAdminSectionView('centers');
  const canEdit = adminCanEdit(current.access, 'centers');
  const wizard = canEdit ? loadCustomerWizard() : null;
  const error = typeof searchParams?.error === 'string' ? searchParams.error : '';

  return (
    <div className="space-y-6">
      <section className="panel">
        <span className="eyebrow">Center Admin</span>
        <h1 className="page-title mt-4">Create center wizard</h1>
        <p className="page-subtitle mt-3">Add the customer’s address, first login, and invoice recipients, choose their order guide, and connect them to QuickBooks.</p>
      </section>
      {!canEdit ? <p className="card text-sm text-red-700" role="alert">You do not have permission to create customers.</p> : null}
      {canEdit && error ? (
        <div className="card text-sm text-red-700">
          {error === 'admin_write_denied'
            ? 'You do not have permission to create customers.'
            : error === 'address_required'
              ? 'A complete US street address, city, state, and valid ZIP code are required. No customer or login was created, and no welcome email was sent.'
            : error === 'address_save_failed'
              ? 'The address could not be saved. No login was created or welcome email sent. Please try again.'
            : error === 'missing'
              ? 'Enter a customer name, valid login email, and temporary password of at least 8 characters.'
            : error === 'catalog_invalid'
              ? 'The selected order guide could not be read. Please review the selected products and try again.'
            : error === 'billing_email_invalid'
              ? 'Enter a valid invoice email address separately from the login email. No customer or login was created, and no welcome email was sent.'
            : error === 'billing_cc_invalid'
              ? 'Enter up to 20 valid invoice CC email addresses, separated by commas, semicolons, or new lines. No customer or login was created, and no welcome email was sent.'
            : 'Could not create the center right now. Check the login email and try again.'}
        </div>
      ) : null}
      {wizard ? (
        <Suspense fallback={<p className="card text-sm text-slate-600" role="status">Loading the product catalog…</p>}>
          <CustomerWizardWithCatalog wizard={wizard} />
        </Suspense>
      ) : null}
    </div>
  );
}
