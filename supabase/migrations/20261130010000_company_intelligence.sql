-- Forward-only migration (D-141, Slice 7): Company Intelligence observations & clusters + RLS + audit().
-- Stores strictly PII-scrubbed topical signals & cross-call aggregated clusters; never per-rep rankings.

create table public.intelligence_observations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  call_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('objection', 'recurring_question', 'playbook_gap', 'missed_opportunity')),
  topic_key text not null,
  title text not null,
  scrubbed_text text not null default '',
  confidence double precision not null default 0.7 check (confidence >= 0.0 and confidence <= 1.0),
  confirmed boolean not null default false,
  source text not null default '',
  at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (company_id, call_id, kind, topic_key)
);
create index intelligence_obs_lookup_idx
  on public.intelligence_observations (company_id, kind, topic_key, at desc);
create index intelligence_obs_window_idx
  on public.intelligence_observations (company_id, at desc);

create table public.intelligence_clusters (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  kind text not null check (kind in ('objection', 'recurring_question', 'playbook_gap', 'missed_opportunity')),
  topic_key text not null,
  canonical_title text not null,
  sample_phrases_json jsonb not null default '[]'::jsonb,
  calls_count integer not null default 0,
  distinct_agents_count integer not null default 0,
  confidence_avg double precision not null default 0.0,
  confidence_max double precision not null default 0.0,
  confirmed_count integer not null default 0,
  linked_playbook_id uuid references public.playbook_entries (id) on delete set null,
  suggestion_id text,
  status text not null default 'open' check (status in ('open', 'added', 'dismissed')),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (company_id, kind, topic_key)
);
create index intelligence_clusters_lookup_idx
  on public.intelligence_clusters (company_id, kind, status, last_seen_at desc);

-- ── RLS ──

alter table public.intelligence_observations enable row level security;
alter table public.intelligence_clusters enable row level security;

create policy intel_obs_read on public.intelligence_observations for select to authenticated
  using (
    app.has_role(company_id, array['company_admin']::app.member_role[])
    or (app.has_role(company_id, array['sales_manager']::app.member_role[]) and app.manages(company_id, user_id))
  );
create policy intel_obs_insert on public.intelligence_observations for insert to authenticated
  with check (
    (
      app.is_member(company_id)
      and user_id = auth.uid()
      and exists (
        select 1 from public.calls c
        where c.id::text = call_id
          and c.company_id = intelligence_observations.company_id
          and c.agent_user_id = auth.uid()
      )
    )
    or (
      company_id = app.worker_company()
      and app.jwt_role() = 'worker'
      and call_id = app.worker_call()::text
      and exists (
        select 1 from public.calls c
        where c.id = app.worker_call()
          and c.company_id = intelligence_observations.company_id
          and c.agent_user_id = intelligence_observations.user_id
      )
    )
    or (
      app.has_role(company_id, array['company_admin']::app.member_role[])
      and exists (
        select 1 from public.calls c
        where c.id::text = call_id
          and c.company_id = intelligence_observations.company_id
          and c.agent_user_id = intelligence_observations.user_id
      )
    )
  );
create policy intel_obs_admin_mut on public.intelligence_observations for update to authenticated
  using (app.has_role(company_id, array['company_admin']::app.member_role[]))
  with check (app.has_role(company_id, array['company_admin']::app.member_role[]));
create policy intel_obs_admin_del on public.intelligence_observations for delete to authenticated
  using (app.has_role(company_id, array['company_admin']::app.member_role[]));

create policy intel_clusters_select on public.intelligence_clusters for select to authenticated
  using (
    app.has_role(company_id, array['company_admin']::app.member_role[])
    or (
      app.has_role(company_id, array['sales_manager']::app.member_role[])
      and exists (
        select 1 from public.intelligence_observations o
        where o.company_id = intelligence_clusters.company_id
          and o.kind = intelligence_clusters.kind
          and o.topic_key = intelligence_clusters.topic_key
          and app.manages(o.company_id, o.user_id)
      )
    )
    or (company_id = app.worker_company() and app.jwt_role() = 'worker')
  );
create policy intel_clusters_insert on public.intelligence_clusters for insert to authenticated
  with check (
    app.has_role(company_id, array['company_admin']::app.member_role[])
    or (
      app.has_role(company_id, array['sales_manager']::app.member_role[])
      and exists (
        select 1 from public.intelligence_observations o
        where o.company_id = intelligence_clusters.company_id
          and o.kind = intelligence_clusters.kind
          and o.topic_key = intelligence_clusters.topic_key
          and app.manages(o.company_id, o.user_id)
      )
    )
    or (company_id = app.worker_company() and app.jwt_role() = 'worker')
  );
create policy intel_clusters_update on public.intelligence_clusters for update to authenticated
  using (
    app.has_role(company_id, array['company_admin']::app.member_role[])
    or (
      app.has_role(company_id, array['sales_manager']::app.member_role[])
      and exists (
        select 1 from public.intelligence_observations o
        where o.company_id = intelligence_clusters.company_id
          and o.kind = intelligence_clusters.kind
          and o.topic_key = intelligence_clusters.topic_key
          and app.manages(o.company_id, o.user_id)
      )
    )
    or (company_id = app.worker_company() and app.jwt_role() = 'worker')
  )
  with check (
    app.has_role(company_id, array['company_admin']::app.member_role[])
    or (
      app.has_role(company_id, array['sales_manager']::app.member_role[])
      and exists (
        select 1 from public.intelligence_observations o
        where o.company_id = intelligence_clusters.company_id
          and o.kind = intelligence_clusters.kind
          and o.topic_key = intelligence_clusters.topic_key
          and app.manages(o.company_id, o.user_id)
      )
    )
    or (company_id = app.worker_company() and app.jwt_role() = 'worker')
  );
create policy intel_clusters_delete on public.intelligence_clusters for delete to authenticated
  using (app.has_role(company_id, array['company_admin']::app.member_role[]));

-- ── structured audit trigger extension ──

create or replace function app.audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  row_before jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  row_after jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  row_company uuid := coalesce((row_after ->> 'company_id')::uuid, (row_before ->> 'company_id')::uuid);
  s_key text;
  p_val jsonb;
  n_val jsonb;
begin
  if tg_table_name = 'company_engine_overrides' then
    s_key := coalesce(row_after ->> 'key', row_before ->> 'key');
    p_val := row_before -> 'value_json';
    n_val := row_after -> 'value_json';
  elsif tg_table_name = 'company_dna' then
    s_key := 'company_dna';
    p_val := row_before;
    n_val := row_after;
  elsif tg_table_name = 'feature_flags' then
    s_key := coalesce(row_after ->> 'flag', row_before ->> 'flag');
    p_val := row_before -> 'enabled';
    n_val := row_after -> 'enabled';
  elsif tg_table_name = 'model_routes' then
    s_key := 'route.' || coalesce(row_after ->> 'stage', row_before ->> 'stage');
    p_val := row_before;
    n_val := row_after;
  elsif tg_table_name = 'prompt_versions' then
    s_key := 'prompt.' || coalesce(row_after ->> 'key', row_before ->> 'key');
    p_val := row_before;
    n_val := row_after;
  elsif tg_table_name = 'intelligence_clusters' then
    s_key := 'intelligence.cluster.' || coalesce(row_after ->> 'id', row_before ->> 'id');
    p_val := row_before -> 'status';
    n_val := row_after -> 'status';
  else
    s_key := coalesce(row_after ->> 'key', row_before ->> 'key');
    p_val := row_before;
    n_val := row_after;
  end if;

  insert into public.audit_log (
    company_id, actor_user_id, action, target_table, target_id,
    before, after, setting_key, previous_value, new_value
  )
  values (
    row_company,
    auth.uid(),
    lower(tg_op),
    tg_table_name,
    coalesce((row_after ->> 'id')::uuid, (row_before ->> 'id')::uuid),
    row_before,
    row_after,
    s_key,
    p_val,
    n_val
  );
  return coalesce(new, old);
end
$$;

create trigger audit_intelligence_clusters after insert or update or delete on public.intelligence_clusters
  for each row execute function app.audit();

-- ── grants ──

revoke all on public.intelligence_observations, public.intelligence_clusters from anon;
grant select, insert, update, delete on public.intelligence_observations, public.intelligence_clusters to authenticated;
revoke truncate, references, trigger on public.intelligence_observations, public.intelligence_clusters from authenticated;
