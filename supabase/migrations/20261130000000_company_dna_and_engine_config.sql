-- Zero-Nonsense Intelligence (Wave 0 / Slice 1; D-138, D-140):
--   * Normalized tenant-scoped `public.company_dna` replacing raw `companies.settings['context']`
--   * Non-destructive idempotent backfill from `companies.settings->>'context'`
--   * Playbook enrichment columns (`details`, `follow_up`, `kind`) idempotent verification
--   * Granular `public.platform_engine_config` and sparse `public.company_engine_overrides`
--   * Structured `audit_log` diff columns (`setting_key`, `previous_value`, `new_value`) + trigger

alter table public.playbook_entries
  add column if not exists details text not null default '',
  add column if not exists follow_up text not null default '',
  add column if not exists kind text not null default 'faq';

alter table public.audit_log
  add column if not exists setting_key text,
  add column if not exists previous_value jsonb,
  add column if not exists new_value jsonb;

create table public.company_dna (
  id uuid not null unique default gen_random_uuid(),
  company_id uuid primary key references public.companies (id) on delete cascade,
  product_offer text not null default '',
  target_buyer_icp text not null default '',
  differentiators_proof text not null default '',
  pricing_terms_bounds text not null default '',
  never_promise_rules text not null default '',
  default_call_goal text not null default '',
  legacy_migrated_context text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.platform_engine_config (
  key text primary key,
  value_json jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.company_engine_overrides (
  id uuid not null unique default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  key text not null,
  value_json jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id),
  primary key (company_id, key)
);

-- Non-destructive migration of legacy `companies.settings->>'context'` rows (D-138).
insert into public.company_dna (
  company_id,
  differentiators_proof,
  default_call_goal,
  legacy_migrated_context,
  updated_at
)
select
  c.id,
  btrim(c.settings ->> 'context', E' \t\r\n'),
  coalesce(btrim(c.settings ->> 'call_goal', E' \t\r\n'), ''),
  btrim(c.settings ->> 'context', E' \t\r\n'),
  now()
from public.companies c
where coalesce(btrim(c.settings ->> 'context', E' \t\r\n'), '') <> ''
  and not exists (
    select 1 from public.company_dna d where d.company_id = c.id
  );

-- ── RLS ──

alter table public.company_dna enable row level security;
alter table public.platform_engine_config enable row level security;
alter table public.company_engine_overrides enable row level security;

create policy pec_read on public.platform_engine_config for select to authenticated using (true);
create policy pec_owner on public.platform_engine_config for all to authenticated
  using (app.is_platform_owner()) with check (app.is_platform_owner());

create policy dna_read on public.company_dna for select to authenticated
  using (app.is_member(company_id) or company_id = app.worker_company() or app.is_platform_owner());
create policy dna_admin on public.company_dna for all to authenticated
  using (app.has_role(company_id, array['company_admin']::app.member_role[]) or app.is_platform_owner())
  with check (app.has_role(company_id, array['company_admin']::app.member_role[]) or app.is_platform_owner());

create policy ceo_read on public.company_engine_overrides for select to authenticated
  using (app.is_member(company_id) or company_id = app.worker_company() or app.is_platform_owner());
create policy ceo_write on public.company_engine_overrides for all to authenticated
  using (app.is_platform_owner() or app.has_role(company_id, array['company_admin']::app.member_role[]))
  with check (app.is_platform_owner() or app.has_role(company_id, array['company_admin']::app.member_role[]));

-- ── structured audit trigger (populates before/after plus setting_key/previous_value/new_value) ──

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

create trigger audit_company_dna after insert or update or delete on public.company_dna
  for each row execute function app.audit();
create trigger audit_company_engine_overrides after insert or update or delete on public.company_engine_overrides
  for each row execute function app.audit();

-- ── grants ──

revoke all on public.company_dna, public.platform_engine_config, public.company_engine_overrides from anon;
grant select, insert, update, delete on public.company_dna, public.platform_engine_config, public.company_engine_overrides to authenticated;
revoke truncate, references, trigger on public.company_dna, public.platform_engine_config, public.company_engine_overrides from authenticated;
