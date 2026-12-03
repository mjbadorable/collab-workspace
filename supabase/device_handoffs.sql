-- Short-lived cloud locker for cross-device workspace handoffs.
-- Safe to re-run: idempotent DDL + strict owner-only RLS (revokes all access from anon).
-- Run in the Supabase SQL Editor after schema.sql.

create table if not exists public.device_handoffs (
  code          text primary key check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  snapshot      jsonb not null check (jsonb_typeof(snapshot) = 'object' and octet_length(snapshot::text) <= 2000000),
  memo          text check (memo is null or char_length(memo) <= 500),
  source_device text check (source_device is null or char_length(source_device) <= 40),
  expires_at    timestamptz not null,
  created_at    timestamptz not null default now()
);

-- Upgrade path if device_handoffs was created earlier without user_id: purge legacy unowned rows, then add column.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'device_handoffs' and column_name = 'user_id'
  ) then
    delete from public.device_handoffs;
    alter table public.device_handoffs
      add column user_id uuid not null default auth.uid() references auth.users (id) on delete cascade;
  end if;
end $$;

create index if not exists device_handoffs_user_expires_idx on public.device_handoffs (user_id, expires_at);

alter table public.device_handoffs enable row level security;

revoke all on table public.device_handoffs from public, anon;
grant select, insert, delete on table public.device_handoffs to authenticated;

drop policy if exists device_handoffs_select on public.device_handoffs;
create policy device_handoffs_select on public.device_handoffs for select to authenticated
  using (user_id = auth.uid() and expires_at > now());

drop policy if exists device_handoffs_insert on public.device_handoffs;
create policy device_handoffs_insert on public.device_handoffs for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists device_handoffs_delete on public.device_handoffs;
create policy device_handoffs_delete on public.device_handoffs for delete to authenticated
  using (user_id = auth.uid());

notify pgrst, 'reload schema';
