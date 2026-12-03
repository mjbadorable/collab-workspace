-- Security hardening migration for Collab Workspace (2026-12-03).
-- Safe to re-run (idempotent). Run in the Supabase SQL Editor after schema.sql and projects.sql.

-- 1. Pin search_path on set_updated_at() trigger function.
create or replace function public.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- 2. Prevent cross-tenant UUID oracle on public.project_workspace(uuid):
-- returns NULL unless the caller is a member of that project's workspace.
create or replace function public.project_workspace(p uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select workspace_id
  from public.projects
  where id = p and public.is_workspace_member(workspace_id);
$$;

revoke all on function public.project_workspace(uuid) from public, anon;
grant execute on function public.project_workspace(uuid) to authenticated;

-- 3. Enforce admin-only project soft-deletion (matching the UI Admin gate).
-- Regular members can still edit project metadata, but cannot set or clear deleted_at directly via PostgREST.
create or replace function public.enforce_project_delete_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.deleted_at is distinct from old.deleted_at then
    if not public.is_workspace_admin(old.workspace_id) then
      raise exception 'not_authorized';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists projects_enforce_delete_admin on public.projects;
create trigger projects_enforce_delete_admin before update on public.projects
  for each row execute function public.enforce_project_delete_admin();

-- 4. Enforce http(s) schemes on cloud-synced project URLs (blocks javascript:/data: stored via PostgREST).
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'projects_github_url_scheme_chk'
  ) then
    alter table public.projects
      add constraint projects_github_url_scheme_chk
      check (github_url is null or github_url = '' or github_url ~* '^https?://') not valid;
    alter table public.projects validate constraint projects_github_url_scheme_chk;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'projects_live_url_scheme_chk'
  ) then
    alter table public.projects
      add constraint projects_live_url_scheme_chk
      check (live_url is null or live_url = '' or live_url ~* '^https?://') not valid;
    alter table public.projects validate constraint projects_live_url_scheme_chk;
  end if;
end $$;

notify pgrst, 'reload schema';
