drop index if exists public.patients_patient_username_lower_key;

create unique index if not exists patients_owner_patient_username_lower_key
  on public.patients (owner_id, lower(patient_username));
