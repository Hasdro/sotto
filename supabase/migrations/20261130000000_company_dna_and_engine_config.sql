-- Zero-Nonsense Intelligence (Wave 0 / Slice 1; D-138, D-140):
--   * Normalized tenant-scoped `public.company_dna` replacing raw `companies.settings['context']`
--   * Non-destructive idempotent backfill from `companies.settings->>'context'`
--   * Playbook enrichment columns (`details`, `follow_up`, `kind`) idempotent verification
--   * Granular `public.platform_engine_config` and sparse `public.company_engine_overrides`
--   * Structured `audit_log` diff columns (`setting_key`, `previous_value`, `new_value`)

alter table public.playbook_entries
  add column if not exists details text not null default '',
  add column if not exists follow_up text not null default '',
  add column if not exists kind text not null default 'faq';

alter table public.audit_log
  add column if not exists setting_key text,
  add column if not exists previous_value jsonb,
  add column if not exists new_value jsonb;

create table public.company_dna (
  company_id uuid primary key references public.companies (id) on delete cascade,
  product_offer text not null default '',
  target_buyer_icp text not null default '',
  differentiators_proof text not null default '',
  pricing_terms_bounds text not null default '',
  never_promise_rules text not null default '',
  default_call_goal text not null default '',
  legacy_migrated_context text not null default '',
  updated_at timestamptz not null default now()
);

create table public.platform_engine_config (
  key text primary key,
  value_json jsonb not null,
  updated_at timestamptz not null default now()
);

create table public.company_engine_overrides (
  company_id uuid not null references public.companies (id) on delete cascade,
  key text not null,
  value_json jsonb not null,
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
  btrim(c.settings ->> 'context'),
  coalesce(btrim(c.settings ->> 'call_goal'), ''),
  btrim(c.settings ->> 'context'),
  now()
from public.companies c
where coalesce(btrim(c.settings ->> 'context'), '') <> ''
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
  using (app.is_member(company_id) or company_id = app.worker_company());
create policy dna_admin on public.company_dna for all to authenticated
  using (app.has_role(company_id, array['company_admin']::app.member_role[]) or app.is_platform_owner())
  with check (app.has_role(company_id, array['company_admin']::app.member_role[]) or app.is_platform_owner());

create policy ceo_read on public.company_engine_overrides for select to authenticated
  using (app.is_member(company_id) or company_id = app.worker_company() or app.is_platform_owner());
create policy ceo_write on public.company_engine_overrides for all to authenticated
  using (app.is_platform_owner() or app.has_role(company_id, array['company_admin']::app.member_role[]))
  with check (app.is_platform_owner() or app.has_role(company_id, array['company_admin']::app.member_role[]));

-- ── audit triggers ──

create trigger audit_company_dna after insert or update or delete on public.company_dna
  for each row execute function app.audit();
create trigger audit_company_engine_overrides after insert or update or delete on public.company_engine_overrides
  for each row execute function app.audit();

-- ── grants ──

revoke all on public.company_dna, public.platform_engine_config, public.company_engine_overrides from anon;
grant select, insert, update, delete on public.company_dna, public.platform_engine_config, public.company_engine_overrides to authenticated;
revoke truncate, references, trigger on public.company_dna, public.platform_engine_config, public.company_engine_overrides from authenticated;
