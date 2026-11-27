-- Cloud copy of saved AI code reviews (review history, finding states, linked work items and follow-up chat), so they
-- sync across devices. Safe to re-run: every statement is idempotent. Run in the Supabase SQL editor after schema.sql
-- (it uses public.set_updated_at, public.is_workspace_member and public.project_workspace from there).
-- Until this runs, the app keeps reviews in each browser and shows a notice.

create table if not exists public.code_reviews (
  -- The review id the browser generated. The key includes the project, so an id can never collide with, or reach,
  -- a review in another workspace.
  id         text not null check (char_length(id) between 1 and 100),
  project_id uuid not null references public.projects (id) on delete cascade,
  -- The full CodeReviewReport. Bounded so one row cannot grow without limit.
  report     jsonb not null check (jsonb_typeof(report) = 'object' and octet_length(report::text) <= 500000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, id)
);

create index if not exists code_reviews_project_created_idx on public.code_reviews (project_id, created_at desc);

drop trigger if exists code_reviews_set_updated_at on public.code_reviews;
create trigger code_reviews_set_updated_at before update on public.code_reviews
  for each row execute function public.set_updated_at();

-- Members of the project's workspace only. Membership comes from auth.uid() inside is_workspace_member, never from
-- anything the client sends; the WITH CHECK clauses stop a row being written into, or moved to, another workspace.
alter table public.code_reviews enable row level security;

drop policy if exists code_reviews_select on public.code_reviews;
create policy code_reviews_select on public.code_reviews for select to authenticated
  using (public.is_workspace_member(public.project_workspace(project_id)));

drop policy if exists code_reviews_insert on public.code_reviews;
create policy code_reviews_insert on public.code_reviews for insert to authenticated
  with check (public.is_workspace_member(public.project_workspace(project_id)));

drop policy if exists code_reviews_update on public.code_reviews;
create policy code_reviews_update on public.code_reviews for update to authenticated
  using (public.is_workspace_member(public.project_workspace(project_id)))
  with check (public.is_workspace_member(public.project_workspace(project_id)));

drop policy if exists code_reviews_delete on public.code_reviews;
create policy code_reviews_delete on public.code_reviews for delete to authenticated
  using (public.is_workspace_member(public.project_workspace(project_id)));

-- Make PostgREST see the new table now (otherwise requests fail with PGRST205 until its schema cache refreshes).
notify pgrst, 'reload schema';
