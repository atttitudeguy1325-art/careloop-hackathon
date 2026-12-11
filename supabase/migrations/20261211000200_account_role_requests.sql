alter table public.profiles
  add column if not exists requested_role text not null default 'patient';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'profiles_requested_role_check'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_requested_role_check
      check (requested_role in ('guide', 'patient'));
  end if;
end;
$$;

create or replace function public.handle_new_careloop_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_username text;
  new_requested_role text;
begin
  new_username := lower(trim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  new_requested_role := lower(trim(coalesce(new.raw_user_meta_data ->> 'requested_role', 'patient')));

  if new_username !~ '^[a-z0-9._-]{3,30}$' then
    raise exception 'A valid CareLoop username is required.';
  end if;
  if new_requested_role not in ('guide', 'patient') then
    raise exception 'A valid CareLoop account type is required.';
  end if;

  insert into public.profiles (id, username, requested_role)
  values (new.id, new_username, new_requested_role)
  on conflict (id) do nothing;
  return new;
end;
$$;
