-- R3 acceptance: for every tenant table, a user (and the per-call worker, D-012) of company A
-- cannot select, insert, update or delete company B rows. Runs with `pnpm test:db`
-- (local Postgres or `supabase test db`).
begin;
select plan(384);

-- ── fixtures (as the test superuser) ──
create schema tests;
grant usage on schema tests to authenticated;

insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000001', 'admin@a.test'),
  ('a0000000-0000-4000-8000-000000000002', 'manager@a.test'),
  ('a0000000-0000-4000-8000-000000000003', 'agent@a.test'),
  ('a0000000-0000-4000-8000-000000000004', 'agent2@a.test'),
  ('a0000000-0000-4000-8000-000000000005', 'agent3@a.test'),
  ('b0000000-0000-4000-8000-000000000001', 'admin@b.test'),
  ('b0000000-0000-4000-8000-000000000003', 'agent@b.test'),
  ('c0000000-0000-4000-8000-000000000001', 'owner@sotto.test');

insert into public.companies (id, name) values
  ('aaaaaaaa-0000-4000-8000-000000000000', 'Company A'),
  ('bbbbbbbb-0000-4000-8000-000000000000', 'Company B');
insert into public.teams (id, company_id, name) values
  ('aaaaaaaa-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-000000000000', 'North'),
  ('aaaaaaaa-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-000000000000', 'South'),
  ('bbbbbbbb-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-000000000000', 'B team');
insert into public.memberships (company_id, user_id, role, team_id) values
  ('aaaaaaaa-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'company_admin', null),
  ('aaaaaaaa-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000002', 'sales_manager', 'aaaaaaaa-0000-4000-8000-0000000000a1'),
  ('aaaaaaaa-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000003', 'agent', 'aaaaaaaa-0000-4000-8000-0000000000a1'),
  ('aaaaaaaa-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000004', 'agent', 'aaaaaaaa-0000-4000-8000-0000000000a1'),
  ('aaaaaaaa-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000005', 'agent', 'aaaaaaaa-0000-4000-8000-0000000000a2'),
  ('bbbbbbbb-0000-4000-8000-000000000000', 'b0000000-0000-4000-8000-000000000001', 'company_admin', null),
  ('bbbbbbbb-0000-4000-8000-000000000000', 'b0000000-0000-4000-8000-000000000003', 'agent', 'bbbbbbbb-0000-4000-8000-0000000000b1');

-- One call per agent; children for the A agent's call and the B call.
insert into public.calls (id, company_id, agent_user_id) values
  ('aaaaaaaa-0000-4000-8000-0000000000c1', 'aaaaaaaa-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000003'),
  ('aaaaaaaa-0000-4000-8000-0000000000c2', 'aaaaaaaa-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000004'),
  ('aaaaaaaa-0000-4000-8000-0000000000c3', 'aaaaaaaa-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000005'),
  ('bbbbbbbb-0000-4000-8000-0000000000c1', 'bbbbbbbb-0000-4000-8000-000000000000', 'b0000000-0000-4000-8000-000000000003');

create function tests.seed_children(company uuid, call uuid, tag text) returns void
language plpgsql as $$
begin
  insert into public.devices (company_id, user_id, label)
    select company, c.agent_user_id, tag from public.calls c where c.id = call;
  insert into public.transcript_segments (company_id, call_id, speaker, text, start_ms, end_ms)
    values (company, call, 'customer', tag || ' question?', 0, 1000);
  insert into public.cards (id, company_id, call_id, type, source, text)
    values (gen_random_uuid(), company, call, 'answer', 'playbook', tag);
  insert into public.card_timings (company_id, call_id, card_id, turn_kind, source, stt_final_ms, lookup_ms, first_delta_ms, total_ms)
    values (company, call, gen_random_uuid(), 'question', 'playbook', 100, 5, 120, 300);
  insert into public.playbook_entries (company_id, kind, question, short_answer)
    values (company, 'faq', tag || ' parking?', 'Yes.');
  insert into public.escalations (company_id, call_id, question, question_hash)
    values (company, call, tag || ' school?', md5(tag));
  insert into public.prompt_versions (company_id, key, version, scope, stage, body)
    values (company, 'suggest', 1, 'company', 'suggest', tag);
  insert into public.model_routes (company_id, stage, provider, model)
    values (company, 'suggest', 'fake', tag);
  insert into public.feature_flags (company_id, flag, enabled) values (company, 'crm', true);
  insert into public.company_dna (company_id, product_offer, differentiators_proof, never_promise_rules)
    values (company, tag || ' offer', tag || ' proof', 'Never discount ' || tag);
  insert into public.company_engine_overrides (company_id, key, value_json)
    values (company, 'verdicts.warning', 'false'::jsonb);
  insert into public.intelligence_observations (company_id, call_id, user_id, kind, topic_key, title, scrubbed_text, confidence, confirmed)
    select company, call::text, c.agent_user_id, 'playbook_gap', lower(tag) || '_topic', tag || ' gap?', tag || ' gap?', 0.9, true
    from public.calls c where c.id = call;
  insert into public.intelligence_clusters (company_id, kind, topic_key, canonical_title, calls_count, distinct_agents_count, confidence_avg, confidence_max, confirmed_count)
    values (company, 'playbook_gap', lower(tag) || '_topic', tag || ' gap?', 1, 1, 0.9, 0.9, 1);
end
$$;
select tests.seed_children('aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c1', 'A');
select tests.seed_children('bbbbbbbb-0000-4000-8000-000000000000', 'bbbbbbbb-0000-4000-8000-0000000000c1', 'B');
-- Seed South-team observation + cluster (c3 belongs to agent3 in team South) for intra-company manager scoping.
insert into public.intelligence_observations (company_id, call_id, user_id, kind, topic_key, title, scrubbed_text, confidence, confirmed)
  values ('aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c3', 'a0000000-0000-4000-8000-000000000005', 'playbook_gap', 'south_topic', 'South gap?', 'South gap?', 0.9, true);
insert into public.intelligence_clusters (company_id, kind, topic_key, canonical_title, calls_count, distinct_agents_count, confidence_avg, confidence_max, confirmed_count)
  values ('aaaaaaaa-0000-4000-8000-000000000000', 'playbook_gap', 'south_topic', 'South gap?', 1, 1, 0.9, 0.9, 1);

-- Act as a user (and optionally a JWT app_metadata) for the rest of the transaction.
create function tests.act_as(uid uuid, app_meta jsonb default '{}'::jsonb) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', uid, 'role', 'authenticated', 'app_metadata', app_meta)::text, true);
  execute 'set local role authenticated';
end
$$;

-- Four checks per table: no select, no insert, no update, no delete of the victim company's rows.
create function tests.isolated(tbl text, victim uuid, insert_sql text, who text, upd text) returns setof text
language plpgsql as $$
begin
  return next is_empty(format('select 1 from public.%I where company_id = %L', tbl, victim),
                       who || ' cannot select ' || tbl);
  return next throws_ok(insert_sql, '42501', null, who || ' cannot insert into ' || tbl);
  return next is_empty(format('update public.%I set %I = %I where company_id = %L returning 1', tbl, upd, upd, victim),
                       who || ' cannot update ' || tbl);
  return next is_empty(format('delete from public.%I where company_id = %L returning 1', tbl, victim),
                       who || ' cannot delete ' || tbl);
end
$$;
grant execute on all functions in schema tests to authenticated;

-- Inserts that try to write into company B.
create table tests.attacks (tbl text primary key, sql text not null, upd text not null default 'created_at');
grant select on tests.attacks to authenticated;
-- Probe updates use a column the role may update at all, so a denial is RLS, not a column grant.
insert into tests.attacks values
  ('teams',               $$insert into public.teams (company_id, name) values ('bbbbbbbb-0000-4000-8000-000000000000', 'x')$$),
  ('memberships',         $$insert into public.memberships (company_id, user_id, role) values ('bbbbbbbb-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'company_admin')$$),
  ('devices',             $$insert into public.devices (company_id, user_id) values ('bbbbbbbb-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000001')$$),
  ('calls',               $$insert into public.calls (company_id, agent_user_id) values ('bbbbbbbb-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000001')$$),
  ('transcript_segments', $$insert into public.transcript_segments (company_id, call_id, speaker, text, start_ms, end_ms) values ('bbbbbbbb-0000-4000-8000-000000000000', 'bbbbbbbb-0000-4000-8000-0000000000c1', 'customer', 'x', 0, 1)$$),
  ('cards',               $$insert into public.cards (id, company_id, call_id, type, source, text) values (gen_random_uuid(), 'bbbbbbbb-0000-4000-8000-000000000000', 'bbbbbbbb-0000-4000-8000-0000000000c1', 'answer', 'ai', 'x')$$),
  ('card_timings',        $$insert into public.card_timings (company_id, call_id, card_id, turn_kind, source, stt_final_ms, lookup_ms, first_delta_ms, total_ms) values ('bbbbbbbb-0000-4000-8000-000000000000', 'bbbbbbbb-0000-4000-8000-0000000000c1', gen_random_uuid(), 'question', 'ai', 1, 1, 1, 1)$$),
  ('playbook_entries',    $$insert into public.playbook_entries (company_id, kind, question, short_answer) values ('bbbbbbbb-0000-4000-8000-000000000000', 'faq', 'x', 'y')$$),
  ('escalations',         $$insert into public.escalations (company_id, call_id, question, question_hash) values ('bbbbbbbb-0000-4000-8000-000000000000', 'bbbbbbbb-0000-4000-8000-0000000000c1', 'x', 'h')$$),
  ('prompt_versions',     $$insert into public.prompt_versions (company_id, key, version, scope, stage, body) values ('bbbbbbbb-0000-4000-8000-000000000000', 'k', 9, 'company', 'suggest', 'x')$$),
  ('model_routes',        $$insert into public.model_routes (company_id, stage, provider, model) values ('bbbbbbbb-0000-4000-8000-000000000000', 'judge', 'fake', 'x')$$),
  ('feature_flags',            $$insert into public.feature_flags (company_id, flag) values ('bbbbbbbb-0000-4000-8000-000000000000', 'x')$$),
  ('audit_log',                $$insert into public.audit_log (company_id, action, target_table) values ('bbbbbbbb-0000-4000-8000-000000000000', 'x', 'y')$$),
  ('outbox',                   $$insert into public.outbox (company_id, kind, idempotency_key, payload) values ('bbbbbbbb-0000-4000-8000-000000000000', 'x', 'k', '{}')$$),
  ('company_dna',               $$insert into public.company_dna (company_id, product_offer) values ('bbbbbbbb-0000-4000-8000-000000000000', 'x')$$),
  ('company_engine_overrides',  $$insert into public.company_engine_overrides (company_id, key, value_json) values ('bbbbbbbb-0000-4000-8000-000000000000', 'verdicts.skip', 'false'::jsonb)$$),
  ('intelligence_observations', $$insert into public.intelligence_observations (company_id, call_id, user_id, kind, topic_key, title) values ('bbbbbbbb-0000-4000-8000-000000000000', 'bbbbbbbb-0000-4000-8000-0000000000c1', 'a0000000-0000-4000-8000-000000000001', 'playbook_gap', 'x', 'x')$$),
  ('intelligence_clusters',     $$insert into public.intelligence_clusters (company_id, kind, topic_key, canonical_title) values ('bbbbbbbb-0000-4000-8000-000000000000', 'playbook_gap', 'x', 'x')$$);

update tests.attacks set upd = 'status' where tbl = 'calls';
update tests.attacks set upd = 'feedback' where tbl = 'cards';
update tests.attacks set upd = 'updated_at' where tbl in ('company_dna', 'company_engine_overrides');

-- ── the matrix: company A's admin (strongest tenant user) against company B ──
select tests.act_as('a0000000-0000-4000-8000-000000000001');
select tests.isolated(tbl, 'bbbbbbbb-0000-4000-8000-000000000000', sql, 'A admin', upd) from tests.attacks order by tbl;
select is_empty($$select 1 from public.companies where id = 'bbbbbbbb-0000-4000-8000-000000000000'$$, 'A admin cannot select company B');
select is_empty($$update public.companies set name = 'pwned' where id = 'bbbbbbbb-0000-4000-8000-000000000000' returning 1$$, 'A admin cannot update company B');
select is_empty($$delete from public.companies where id = 'bbbbbbbb-0000-4000-8000-000000000000' returning 1$$, 'A admin cannot delete company B');
select throws_ok($$insert into public.companies (name) values ('new')$$, '42501', null, 'A admin cannot create companies');
reset role;

-- ── the same matrix for company A's per-call worker (D-012) ──
select tests.act_as('a0000000-0000-4000-8000-000000000003',
  '{"sotto_role": "worker", "company_id": "aaaaaaaa-0000-4000-8000-000000000000", "call_id": "aaaaaaaa-0000-4000-8000-0000000000c1"}');
select tests.isolated(tbl, 'bbbbbbbb-0000-4000-8000-000000000000', sql, 'A worker', upd) from tests.attacks order by tbl;
select is_empty($$select 1 from public.companies where id = 'bbbbbbbb-0000-4000-8000-000000000000'$$, 'A worker cannot select company B');
-- A worker claiming B's call but A's company still cannot write into B.
reset role;
select tests.act_as('a0000000-0000-4000-8000-000000000003',
  '{"sotto_role": "worker", "company_id": "aaaaaaaa-0000-4000-8000-000000000000", "call_id": "bbbbbbbb-0000-4000-8000-0000000000c1"}');
select throws_ok($$insert into public.cards (id, company_id, call_id, type, source, text) values (gen_random_uuid(), 'bbbbbbbb-0000-4000-8000-000000000000', 'bbbbbbbb-0000-4000-8000-0000000000c1', 'answer', 'ai', 'x')$$,
  '42501', null, 'worker with a foreign call_id still cannot write into company B');
reset role;

-- B rows are all still there (nothing was changed by the attempts above).
select is((select count(*)::int from public.playbook_entries where company_id = 'bbbbbbbb-0000-4000-8000-000000000000'), 1, 'company B playbook untouched');
select is((select name from public.companies where id = 'bbbbbbbb-0000-4000-8000-000000000000'), 'Company B', 'company B name untouched');

-- ── roles inside one company (R3 table) ──
select tests.act_as('a0000000-0000-4000-8000-000000000003');  -- agent, team North
select results_eq($$select id from public.calls order by id$$,
  $$values ('aaaaaaaa-0000-4000-8000-0000000000c1'::uuid)$$, 'an agent sees only their own calls');
select throws_ok($$insert into public.playbook_entries (company_id, kind, question, short_answer) values ('aaaaaaaa-0000-4000-8000-000000000000', 'faq', 'q', 'a')$$,
  '42501', null, 'an agent cannot edit the playbook');
select is_empty($$select 1 from public.prompt_versions$$, 'an agent cannot read prompts');
select is_empty($$select 1 from public.escalations$$, 'an agent cannot read escalations');
select is((select count(*)::int from public.playbook_entries), 1, 'an agent reads the company playbook');
select throws_ok($$insert into public.company_dna (company_id, product_offer) values ('aaaaaaaa-0000-4000-8000-000000000000', 'x')$$,
  '42501', null, 'an agent cannot write company_dna');
select throws_ok($$insert into public.company_engine_overrides (company_id, key, value_json) values ('aaaaaaaa-0000-4000-8000-000000000000', 'verdicts.skip', 'false'::jsonb)$$,
  '42501', null, 'an agent cannot write company_engine_overrides');
select is_empty($$select 1 from public.intelligence_clusters$$, 'an agent cannot read intelligence_clusters');
select throws_ok($$insert into public.intelligence_clusters (company_id, kind, topic_key, canonical_title) values ('aaaaaaaa-0000-4000-8000-000000000000', 'playbook_gap', 'z', 'z')$$,
  '42501', null, 'an agent cannot write intelligence_clusters');
select is_empty($$select 1 from public.intelligence_observations$$, 'an agent cannot read intelligence_observations');
select is_empty($$update public.intelligence_observations set title = 'x' returning 1$$, 'an agent cannot update intelligence_observations');
select is_empty($$delete from public.intelligence_observations returning 1$$, 'an agent cannot delete intelligence_observations');
select lives_ok($$insert into public.intelligence_observations (company_id, call_id, user_id, kind, topic_key, title) values ('aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c1', 'a0000000-0000-4000-8000-000000000003', 'playbook_gap', 'agent_self_topic', 'Own call gap?')$$,
  'an agent can insert an observation for their own call');
select throws_ok($$insert into public.intelligence_observations (company_id, call_id, user_id, kind, topic_key, title) values ('aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c2', 'a0000000-0000-4000-8000-000000000003', 'playbook_gap', 'other_call', 'Steal?')$$,
  '42501', null, 'an agent cannot insert an observation for another agent call');
select throws_ok($$insert into public.intelligence_observations (company_id, call_id, user_id, kind, topic_key, title) values ('aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c2', 'a0000000-0000-4000-8000-000000000004', 'playbook_gap', 'spoof_uid', 'Spoof?')$$,
  '42501', null, 'an agent cannot insert an observation with another user_id');
reset role;

select tests.act_as('a0000000-0000-4000-8000-000000000002');  -- manager, team North
select results_eq($$select id from public.calls order by id$$,
  $$values ('aaaaaaaa-0000-4000-8000-0000000000c1'::uuid), ('aaaaaaaa-0000-4000-8000-0000000000c2'::uuid)$$,
  'a manager sees their team''s calls only');
select lives_ok($$insert into public.playbook_entries (company_id, kind, question, short_answer) values ('aaaaaaaa-0000-4000-8000-000000000000', 'faq', 'q', 'a')$$,
  'a manager can edit the playbook');
select throws_ok($$insert into public.prompt_versions (company_id, key, version, scope, stage, body) values ('aaaaaaaa-0000-4000-8000-000000000000', 'k', 2, 'company', 'suggest', 'x')$$,
  '42501', null, 'a manager cannot edit prompts');
select is((select count(*)::int from public.escalations), 1, 'a manager reads escalations');
select is((select count(*)::int from public.intelligence_clusters), 1, 'a manager reads own team intelligence_clusters');
select is((select count(*)::int from public.intelligence_observations where topic_key = 'a_topic'), 1, 'a manager reads own team intelligence_observations');
select is_empty($$select 1 from public.intelligence_observations where topic_key = 'south_topic'$$, 'a manager cannot read South team intelligence_observations');
select is_empty($$update public.intelligence_observations set title = 'x' returning 1$$, 'a manager cannot update intelligence_observations');
select is_empty($$delete from public.intelligence_observations returning 1$$, 'a manager cannot delete intelligence_observations');
select is_empty($$delete from public.intelligence_clusters returning 1$$, 'a manager cannot delete intelligence_clusters');
select throws_ok($$insert into public.company_dna (company_id, product_offer) values ('aaaaaaaa-0000-4000-8000-000000000000', 'x')$$,
  '42501', null, 'a manager cannot write company_dna');
select throws_ok($$insert into public.company_engine_overrides (company_id, key, value_json) values ('aaaaaaaa-0000-4000-8000-000000000000', 'verdicts.skip', 'false'::jsonb)$$,
  '42501', null, 'a manager cannot write company_engine_overrides');
reset role;

select tests.act_as('a0000000-0000-4000-8000-000000000001');  -- admin
select is((select count(*)::int from public.calls), 3, 'an admin sees every call in the company');
select lives_ok($$insert into public.prompt_versions (company_id, key, version, scope, stage, body) values ('aaaaaaaa-0000-4000-8000-000000000000', 'k', 2, 'company', 'suggest', 'x')$$,
  'an admin can edit prompts');
select lives_ok($$update public.memberships set role = 'sales_manager' where user_id = 'a0000000-0000-4000-8000-000000000005'$$,
  'an admin can change roles');
select ok((select count(*) from public.audit_log where target_table = 'memberships' and action = 'update') = 1,
  'role changes land in the audit log');
reset role;

-- ── the worker inside its own company ──
select tests.act_as('a0000000-0000-4000-8000-000000000003',
  '{"sotto_role": "worker", "company_id": "aaaaaaaa-0000-4000-8000-000000000000", "call_id": "aaaaaaaa-0000-4000-8000-0000000000c1"}');
select lives_ok($$insert into public.cards (id, company_id, call_id, type, source, text) values (gen_random_uuid(), 'aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c1', 'answer', 'ai', 'x')$$,
  'the worker writes cards for its call');
select throws_ok($$insert into public.cards (id, company_id, call_id, type, source, text) values (gen_random_uuid(), 'aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c2', 'answer', 'ai', 'x')$$,
  '42501', null, 'the worker cannot write cards for another call');
select is((select count(*)::int from public.playbook_entries), 2, 'the worker reads its company playbook');
select lives_ok($$insert into public.escalations (company_id, call_id, question, question_hash) values ('aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c1', 'Pets?', 'pets')$$,
  'the worker files an escalation');
select throws_ok($$insert into public.escalations (company_id, call_id, question, question_hash) values ('aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c1', 'Pets?', 'pets')$$,
  '23505', null, 'the same question cannot escalate twice in one call (R2)');
select throws_ok($$insert into public.company_dna (company_id, product_offer) values ('aaaaaaaa-0000-4000-8000-000000000000', 'x')$$,
  '42501', null, 'the worker cannot write company_dna');
select throws_ok($$insert into public.company_engine_overrides (company_id, key, value_json) values ('aaaaaaaa-0000-4000-8000-000000000000', 'verdicts.skip', 'false'::jsonb)$$,
  '42501', null, 'the worker cannot write company_engine_overrides');
select lives_ok($$insert into public.intelligence_observations (company_id, call_id, user_id, kind, topic_key, title) values ('aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c1', 'a0000000-0000-4000-8000-000000000003', 'playbook_gap', 'worker_topic', 'Worker gap?')$$,
  'the worker inserts intelligence_observations for its own call');
select throws_ok($$insert into public.intelligence_observations (company_id, call_id, user_id, kind, topic_key, title) values ('aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c2', 'a0000000-0000-4000-8000-000000000004', 'playbook_gap', 'other_worker_topic', 'Other call?')$$,
  '42501', null, 'the worker cannot insert intelligence_observations for another call');
reset role;
select is((select count(*)::int from public.outbox where kind = 'escalation_email'), 3, 'one manager email queued per escalation');

-- ── platform owner ──
select tests.act_as('c0000000-0000-4000-8000-000000000001', '{"sotto_role": "platform_owner"}');
select lives_ok($$insert into public.companies (name) values ('Company C')$$, 'the platform owner creates companies');
select lives_ok($$insert into public.platform_engine_config (key, value_json) values ('verdicts.skip', 'true'::jsonb)$$, 'the platform owner configures platform_engine_config');
select is_empty($$select 1 from public.calls$$, 'the platform owner does not read tenant calls');
reset role;

-- ── anon sees nothing ──
set local role anon;
select throws_ok($$select 1 from public.companies$$, '42501', null, 'anon has no table access');
select throws_ok($$select 1 from public.platform_engine_config$$, '42501', null, 'anon has no platform_engine_config access');
reset role;

-- ── the matrix again for A's agent and A's manager ──
select tests.act_as('a0000000-0000-4000-8000-000000000003');
select tests.isolated(tbl, 'bbbbbbbb-0000-4000-8000-000000000000', sql, 'A agent', upd) from tests.attacks order by tbl;
reset role;
select tests.act_as('a0000000-0000-4000-8000-000000000002');
select tests.isolated(tbl, 'bbbbbbbb-0000-4000-8000-000000000000', sql, 'A manager', upd) from tests.attacks order by tbl;
reset role;

-- ── positive controls: the A admin does see A rows (a block-everything policy would fail) ──
select tests.act_as('a0000000-0000-4000-8000-000000000001');
select isnt_empty(format('select 1 from public.%I where company_id = %L', t, 'aaaaaaaa-0000-4000-8000-000000000000'),
                  'A admin sees own ' || t)
  from unnest(array['teams', 'memberships', 'devices', 'calls', 'transcript_segments', 'cards', 'card_timings',
                    'playbook_entries', 'escalations', 'prompt_versions', 'model_routes', 'feature_flags', 'audit_log',
                    'company_dna', 'company_engine_overrides', 'intelligence_observations', 'intelligence_clusters']) t;
select throws_ok($$update public.playbook_entries set company_id = 'bbbbbbbb-0000-4000-8000-000000000000' where company_id = 'aaaaaaaa-0000-4000-8000-000000000000'$$,
  '42501', null, 'A admin cannot move a row into company B');
select throws_ok($$update public.company_dna set company_id = 'bbbbbbbb-0000-4000-8000-000000000000' where company_id = 'aaaaaaaa-0000-4000-8000-000000000000'$$,
  '42501', null, 'A admin cannot move company_dna into company B');
select throws_ok($$update public.company_engine_overrides set company_id = 'bbbbbbbb-0000-4000-8000-000000000000' where company_id = 'aaaaaaaa-0000-4000-8000-000000000000'$$,
  '42501', null, 'A admin cannot move company_engine_overrides into company B');
select throws_ok($$update public.intelligence_observations set company_id = 'bbbbbbbb-0000-4000-8000-000000000000' where company_id = 'aaaaaaaa-0000-4000-8000-000000000000'$$,
  '42501', null, 'A admin cannot move intelligence_observations into company B');
select throws_ok($$update public.intelligence_clusters set company_id = 'bbbbbbbb-0000-4000-8000-000000000000' where company_id = 'aaaaaaaa-0000-4000-8000-000000000000'$$,
  '42501', null, 'A admin cannot move intelligence_clusters into company B');
select throws_ok($$update public.companies set plan_state = 'active', trial_ends_at = '2099-01-01' where id = 'aaaaaaaa-0000-4000-8000-000000000000'$$,
  '42501', null, 'an admin cannot activate a plan or extend the trial');
select lives_ok($$update public.companies set settings = '{"ai_answers_allowed": false}' where id = 'aaaaaaaa-0000-4000-8000-000000000000'$$,
  'an admin can change company settings');
select throws_ok($$insert into public.plans (name, seat_limit, monthly_minutes) values ('x', 1, 1)$$, '42501', null, 'an admin cannot write plans');
select throws_ok($$insert into public.platform_model_routes (stage, provider, model) values ('judge', 'fake', 'x')$$, '42501', null, 'an admin cannot write platform routes');
select isnt_empty($$select 1 from public.platform_engine_config where key = 'verdicts.skip'$$, 'an admin can read platform engine config');
select throws_ok($$insert into public.platform_engine_config (key, value_json) values ('verdicts.skip', 'false'::jsonb)$$, '42501', null, 'an admin cannot write platform engine config');
select is_empty($$update public.platform_engine_config set value_json = 'false'::jsonb where key = 'verdicts.skip' returning 1$$, 'an admin cannot update platform engine config');
select is_empty($$delete from public.platform_engine_config where key = 'verdicts.skip' returning 1$$, 'an admin cannot delete platform engine config');
reset role;

-- ── locked columns and devices ──
update public.devices set revoked_at = now() where user_id = 'a0000000-0000-4000-8000-000000000003';  -- admin revoked it
select tests.act_as('a0000000-0000-4000-8000-000000000003');  -- agent
select throws_ok($$update public.cards set text = 'rewritten' where company_id = 'aaaaaaaa-0000-4000-8000-000000000000'$$,
  '42501', null, 'an agent cannot rewrite card text');
select lives_ok($$update public.cards set feedback = 1 where company_id = 'aaaaaaaa-0000-4000-8000-000000000000'$$,
  'an agent can rate their cards');
select is_empty($$update public.devices set revoked_at = null returning 1$$, 'an agent cannot un-revoke a device');
select is_empty($$delete from public.devices returning 1$$, 'an agent cannot delete a device');
reset role;
select isnt_empty($$select 1 from public.devices where user_id = 'a0000000-0000-4000-8000-000000000003' and revoked_at is not null$$,
  'the revocation still stands');
select tests.act_as('a0000000-0000-4000-8000-000000000003',
  '{"sotto_role": "worker", "company_id": "aaaaaaaa-0000-4000-8000-000000000000", "call_id": "aaaaaaaa-0000-4000-8000-0000000000c1"}');
select throws_ok($$update public.calls set agent_user_id = 'b0000000-0000-4000-8000-000000000003'$$,
  '42501', null, 'the worker cannot hand its call to another user');
select is_empty($$select 1 from public.audit_log$$, 'a worker token carries no user (admin/agent) permissions');
select lives_ok($$update public.calls set status = 'ended' where id = 'aaaaaaaa-0000-4000-8000-0000000000c1'$$, 'the worker ends its call');
select throws_ok($$insert into public.cards (id, company_id, call_id, type, source, text) values (gen_random_uuid(), 'aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c1', 'answer', 'ai', 'late')$$,
  '42501', null, 'the worker cannot write after its call ended');
reset role;

-- ── managers see their own team only ──
insert into public.escalations (company_id, call_id, question, question_hash)
  values ('aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-0000000000c3', 'South question?', 'south');
select tests.act_as('a0000000-0000-4000-8000-000000000002');  -- manager, North
select is_empty($$select 1 from public.escalations where question_hash = 'south'$$, 'a manager cannot read another team''s escalation');
select is_empty($$update public.escalations set status = 'answered' where question_hash = 'south' returning 1$$, 'a manager cannot answer another team''s escalation');
reset role;

-- ── a member who leaves loses access ──
delete from public.memberships where user_id = 'a0000000-0000-4000-8000-000000000004';
select tests.act_as('a0000000-0000-4000-8000-000000000004');
select is_empty($$select 1 from public.calls$$, 'a removed agent no longer sees their old calls');
reset role;

select * from finish();
rollback;
