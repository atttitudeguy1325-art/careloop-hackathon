alter table public.medication_reminder_deliveries
  add column if not exists delivery_status text not null default 'sent'
    check (delivery_status in ('pending', 'sending', 'sent', 'snoozed', 'taken')),
  add column if not exists snoozed_until timestamptz,
  add column if not exists sent_at timestamptz,
  add column if not exists acknowledged_at timestamptz,
  add column if not exists action_token_id uuid,
  add column if not exists lease_token uuid,
  add column if not exists lease_until timestamptz;

create index if not exists medication_reminder_deliveries_snoozed_idx
  on public.medication_reminder_deliveries (snoozed_until)
  where delivery_status = 'snoozed';

create index if not exists medication_reminder_deliveries_occurrence_idx
  on public.medication_reminder_deliveries (
    patient_id,
    medication_id,
    local_date,
    reminder_time,
    timezone
  );
