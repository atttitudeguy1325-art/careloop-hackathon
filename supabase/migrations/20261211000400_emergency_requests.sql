create table if not exists public.emergency_requests (
  id text primary key,
  patient_id text not null references public.patients (id) on delete cascade,
  owner_id uuid references auth.users (id) on delete set null,
  status text not null check (
    status in (
      'EMERGENCY_REQUESTED',
      'AMBULANCE_BOOKING_PENDING',
      'AMBULANCE_BOOKED',
      'AMBULANCE_BOOKING_FAILED',
      'COMPLETED',
      'CANCELLED'
    )
  ),
  preferred_language text not null default 'en',
  location jsonb,
  ambulance_booking_ref text,
  ambulance_provider text,
  caretaker_call_status text,
  caretaker_call_id text,
  language_used text,
  idempotency_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists emergency_requests_patient_id_idx
  on public.emergency_requests (patient_id, created_at desc);

create table if not exists public.emergency_call_logs (
  id bigserial primary key,
  emergency_id text not null references public.emergency_requests (id) on delete cascade,
  caretaker_phone text,
  language_used text not null,
  fallback_language_used boolean not null default false,
  provider text not null,
  is_mock boolean not null default true,
  status text not null,
  error_message text,
  created_at timestamptz not null default now()
);

alter table public.emergency_requests enable row level security;
alter table public.emergency_call_logs enable row level security;
