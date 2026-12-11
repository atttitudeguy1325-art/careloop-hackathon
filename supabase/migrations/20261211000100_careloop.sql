create extension if not exists pgcrypto with schema extensions;

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9._-]{3,30}$'),
  role text not null default 'patient' check (role in ('guide', 'patient')),
  created_at timestamptz not null default now()
);

create table if not exists public.patients (
  id text primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  patient_user_id uuid unique references auth.users (id) on delete set null,
  patient_username text not null,
  invite_password_hash text,
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now()
);

create unique index if not exists patients_patient_username_lower_key
  on public.patients (lower(patient_username));

create or replace function public.handle_new_careloop_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_username text;
begin
  new_username := lower(trim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  if new_username !~ '^[a-z0-9._-]{3,30}$' then
    raise exception 'A valid CareLoop username is required.';
  end if;

  insert into public.profiles (id, username) values (new.id, new_username)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_careloop on auth.users;
create trigger on_auth_user_created_careloop
  after insert on auth.users
  for each row execute function public.handle_new_careloop_user();

insert into public.profiles (id, username)
select id, lower(coalesce(
  nullif(raw_user_meta_data ->> 'username', ''),
  'user_' || replace(id::text, '-', '')
))
from auth.users
on conflict (id) do nothing;

create or replace function public.is_careloop_guide()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'guide'
  );
$$;

create or replace function public.create_careloop_patient(
  p_patient_id text,
  p_patient_username text,
  p_invite_password text,
  p_data jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not public.is_careloop_guide() then
    raise exception 'Only Patient Guides can create patient profiles.';
  end if;

  if p_patient_username !~ '^[a-z0-9._-]{3,30}$'
    or p_invite_password is null
    or length(p_invite_password) < 6
    or coalesce(jsonb_typeof(p_data) <> 'object', true)
    or coalesce(p_data ->> 'id' <> p_patient_id, true)
    or coalesce(p_data ->> 'username' <> p_patient_username, true) then
    raise exception 'Patient profile details are invalid.';
  end if;

  insert into public.patients (
    id,
    owner_id,
    patient_username,
    invite_password_hash,
    data
  )
  values (
    p_patient_id,
    (select auth.uid()),
    p_patient_username,
    extensions.crypt(p_invite_password, extensions.gen_salt('bf')),
    p_data
  );
end;
$$;

create or replace function public.claim_careloop_patient(p_invite_password text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_username text;
  claimed_patient_id text;
  existing_patient_user_id uuid;
  stored_password_hash text;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication is required.';
  end if;

  if not exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'patient'
  ) then
    raise exception 'Only patient accounts can claim patient profiles.';
  end if;

  select username
  into current_username
  from public.profiles
  where id = (select auth.uid());

  select id, patient_user_id, invite_password_hash
  into claimed_patient_id, existing_patient_user_id, stored_password_hash
  from public.patients
  where lower(patient_username) = current_username
    and (patient_user_id is null or patient_user_id = (select auth.uid()))
  for update;

  if claimed_patient_id is null then
    raise exception 'No unlinked patient profile matches this username.';
  end if;

  if existing_patient_user_id = (select auth.uid()) then
    return claimed_patient_id;
  end if;

  if stored_password_hash is null
    or extensions.crypt(coalesce(p_invite_password, ''), stored_password_hash) is distinct from stored_password_hash then
    raise exception 'The username or password does not match the patient invitation.';
  end if;

  update public.patients
  set patient_user_id = (select auth.uid()),
      invite_password_hash = null
  where id = claimed_patient_id;

  return claimed_patient_id;
end;
$$;

create or replace function public.save_patient_data(p_patient_id text, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(jsonb_typeof(p_data) <> 'object', true)
    or coalesce(p_data ->> 'id' <> p_patient_id, true) then
    raise exception 'Patient data is invalid.';
  end if;

  update public.patients
  set data = p_data
  where id = p_patient_id
    and (
      (owner_id = (select auth.uid()) and public.is_careloop_guide())
      or patient_user_id = (select auth.uid())
    );

  if not found then
    raise exception 'You do not have permission to update this patient profile.';
  end if;
end;
$$;

alter table public.profiles enable row level security;
alter table public.patients enable row level security;

revoke all on public.profiles from anon, authenticated;
revoke all on public.patients from anon, authenticated;
grant select on public.profiles to authenticated;
grant select (id, owner_id, patient_user_id, patient_username, data, created_at)
  on public.patients to authenticated;
revoke all on function public.handle_new_careloop_user() from public, anon, authenticated;
revoke all on function public.is_careloop_guide() from public, anon, authenticated;
revoke all on function public.create_careloop_patient(text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.claim_careloop_patient(text) from public, anon, authenticated;
grant execute on function public.is_careloop_guide() to authenticated;
grant execute on function public.create_careloop_patient(text, text, text, jsonb) to authenticated;
grant execute on function public.claim_careloop_patient(text) to authenticated;
revoke all on function public.save_patient_data(text, jsonb) from public, anon, authenticated;
grant execute on function public.save_patient_data(text, jsonb) to authenticated;

drop policy if exists "Users read their own profile" on public.profiles;
create policy "Users read their own profile"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()));

drop policy if exists "Guides and assigned patients read patient records" on public.patients;
create policy "Guides and assigned patients read patient records"
  on public.patients for select
  to authenticated
  using (
    (owner_id = (select auth.uid()) and public.is_careloop_guide())
    or patient_user_id = (select auth.uid())
  );

drop policy if exists "Guides and assigned patients update patient data" on public.patients;
create policy "Guides and assigned patients update patient data"
  on public.patients for update
  to authenticated
  using (
    (owner_id = (select auth.uid()) and public.is_careloop_guide())
    or patient_user_id = (select auth.uid())
  )
  with check (
    (owner_id = (select auth.uid()) and public.is_careloop_guide())
    or patient_user_id = (select auth.uid())
  );
