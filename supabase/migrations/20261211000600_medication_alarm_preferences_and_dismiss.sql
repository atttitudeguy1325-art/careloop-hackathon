alter table public.medication_reminder_deliveries
  drop constraint if exists medication_reminder_deliveries_delivery_status_check;

alter table public.medication_reminder_deliveries
  add constraint medication_reminder_deliveries_delivery_status_check
  check (delivery_status in ('pending', 'sending', 'sent', 'snoozed', 'taken', 'dismissed'));
