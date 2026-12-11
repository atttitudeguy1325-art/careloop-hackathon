create table if not exists public.medication_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  endpoint text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  timezone text not null,
  subscription jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists medication_push_subscriptions_user_id_idx
  on public.medication_push_subscriptions (user_id);

create table if not exists public.medication_reminder_deliveries (
  subscription_id uuid not null references public.medication_push_subscriptions (id) on delete cascade,
  patient_id text not null references public.patients (id) on delete cascade,
  medication_id text not null,
  local_date date not null,
  reminder_time time not null,
  timezone text not null,
  created_at timestamptz not null default now(),
  primary key (subscription_id, patient_id, medication_id, local_date, reminder_time, timezone)
);

alter table public.medication_push_subscriptions enable row level security;
alter table public.medication_reminder_deliveries enable row level security;

revoke all on public.medication_push_subscriptions from public, anon, authenticated;
revoke all on public.medication_reminder_deliveries from public, anon, authenticated;
grant all on public.medication_push_subscriptions to service_role;
grant all on public.medication_reminder_deliveries to service_role;
