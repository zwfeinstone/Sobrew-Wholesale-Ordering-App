'use client';

export function DashboardFilter({ label, name, value, options, keep }: {
  label: string; name: string; value: string;
  options: readonly { value: string; label: string }[]; keep: Record<string, string>;
}) {
  return <form method="get" className="sb-dashboard-filter">
    {Object.entries(keep).map(([key, filter]) => <input key={key} type="hidden" name={key} value={filter} />)}
    <select key={value} className="input" name={name} aria-label={label} defaultValue={value} onChange={event => event.currentTarget.form?.requestSubmit()}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
    <noscript><button type="submit" className="btn-secondary">Apply</button></noscript>
  </form>;
}
