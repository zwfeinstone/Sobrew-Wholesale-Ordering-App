export function PageLoading({ label }: { label: string }) {
  return (
    <section role="status" aria-live="polite" data-save-scroll-pending className="space-y-4">
      <p className="text-sm font-medium text-slate-600">{label}</p>
      <div aria-hidden="true" className="space-y-4 motion-safe:animate-pulse">
        <div className="h-14 rounded-xl bg-slate-100" />
        <div className="h-64 rounded-xl bg-slate-100" />
      </div>
    </section>
  );
}
