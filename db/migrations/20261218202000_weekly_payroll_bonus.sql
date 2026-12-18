-- One-time bonuses share the weekly settlement ledger, but are not sales SPIFFs.
alter table public.admin_weekly_sales_spiffs
  add column adjustment_kind text not null default 'sales_spiff',
  add constraint weekly_payroll_adjustment_kind_check
    check (adjustment_kind = 'sales_spiff' or
      (adjustment_kind = 'bonus' and first_order_id is null and amount_cents > 0));

create unique index weekly_payroll_one_bonus_per_period
  on public.admin_weekly_sales_spiffs (profile_id, week_start_date, week_end_date)
  where adjustment_kind = 'bonus';

notify pgrst, 'reload schema';
