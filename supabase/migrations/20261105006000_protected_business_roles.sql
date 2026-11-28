-- Forward-only local foundation. Does not bind an environment, assign identities,
-- activate roles, or create invitations. Existing disabled mode stays compatible.
begin;
alter table public.business_role_control add column contract_version integer not null default 2 check(contract_version in (2,3));
alter table public.business_roles drop constraint business_roles_role_check;
alter table public.business_roles add constraint business_roles_role_check check(role in ('owner','admin','staff'));
alter table public.business_role_history drop constraint business_role_history_role_check;
alter table public.business_role_history add constraint business_role_history_role_check check(role in ('owner','admin','staff'));
alter table public.business_admins add column access_kind text not null default 'permanent' check(access_kind in ('permanent','tester'));
alter table public.business_admins add column activated_at timestamptz;
alter table public.business_admins add column expires_at timestamptz;
alter table public.business_admins add constraint business_membership_duration check(
 (access_kind='permanent' and expires_at is null) or
 (access_kind='tester' and activated_at is not null and expires_at is not null and isfinite(activated_at) and isfinite(expires_at) and expires_at=activated_at+interval '168 hours'));

create table public.business_role_environment (
 singleton boolean primary key default true check(singleton),
 environment text not null,
 project_ref text not null,
 context text not null check(char_length(btrim(context)) between 1 and 200),
 check((environment='staging' and project_ref='gscihjjwhmvddrmcfpxp') or
       (environment='production' and project_ref='wyvsbzcltrhnjeuijsva') or
       (environment='local' and project_ref='isolated-local'))
);
create table public.business_owner_identity (
 singleton boolean primary key default true check(singleton),
 user_id uuid not null references public.business_admins(user_id) on delete restrict,
 operation_id uuid not null unique,
 context text not null check(char_length(btrim(context)) between 1 and 200),
 created_at timestamptz not null default clock_timestamp()
);
create table public.business_role_contract_events (
 operation_id uuid primary key,
 actor_user_id uuid references auth.users(id) on delete restrict,
 event text not null check(event in ('cutover','tester_activation','owner_recovery')),
 payload jsonb not null,
 reason text not null check(char_length(btrim(reason)) between 1 and 500),
 context text not null check(char_length(btrim(context)) between 1 and 200),
 created_at timestamptz not null default clock_timestamp()
);
alter table public.business_role_environment enable row level security;
alter table public.business_owner_identity enable row level security;
alter table public.business_role_contract_events enable row level security;
revoke all on public.business_role_environment,public.business_owner_identity,public.business_role_contract_events from public,anon,authenticated,service_role;
create trigger business_role_environment_immutable before update or delete on public.business_role_environment for each row execute function public.protect_business_order_operation();
create trigger business_owner_identity_immutable before update or delete on public.business_owner_identity for each row execute function public.protect_business_order_operation();
create trigger business_role_contract_events_immutable before update or delete on public.business_role_contract_events for each row execute function public.protect_business_order_operation();

-- This record is an operator-reviewed immutable deployment binding, not a value
-- accepted from a browser. The provisioning runbook must verify the real target.
create function public.prepare_business_role_contract_v3(p_environment text,p_project_ref text,p_owner_id uuid,p_operation_id uuid,p_context text)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));
 perform 1 from public.business_role_control where singleton and contract_version=2 for update;
 if not found then raise exception 'CONTRACT_ALREADY_ACTIVE' using errcode='22023';end if;
 if p_operation_id is null or p_context is null or char_length(btrim(p_context)) not between 1 and 200 then raise exception 'INVALID_CONTEXT' using errcode='22023';end if;
 perform 1 from public.business_admins where user_id=p_owner_id for update;
 if not found then raise exception 'VERIFIED_MEMBERSHIP_REQUIRED' using errcode='22023';end if;
 if exists(select 1 from public.business_owner_identity) then
  if exists(select 1 from public.business_owner_identity where user_id=p_owner_id and operation_id=p_operation_id and context=btrim(p_context))
   and exists(select 1 from public.business_role_environment where environment=p_environment and project_ref=p_project_ref and context=btrim(p_context)) then return;end if;
  raise exception 'OWNER_OR_ENVIRONMENT_ALREADY_BOUND' using errcode='22023';
 end if;
 insert into public.business_role_environment(environment,project_ref,context) values(p_environment,p_project_ref,btrim(p_context));
 insert into public.business_owner_identity(user_id,operation_id,context) values(p_owner_id,p_operation_id,btrim(p_context));
end;$$;
revoke all on function public.prepare_business_role_contract_v3(text,text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.prepare_business_role_contract_v3(text,text,uuid,uuid,text) to service_role;

create function public.check_business_role_contract_v3() returns trigger language plpgsql security definer set search_path='' as $$
declare protected uuid;
begin
 if exists(select 1 from public.business_role_control where singleton and enabled and contract_version=3) then
  select user_id into protected from public.business_owner_identity where singleton;
  if protected is null or not exists(select 1 from public.business_role_environment where singleton)
   or not exists(select 1 from public.business_admins a join public.business_roles r using(user_id)
    where a.user_id=protected and a.active and a.access_kind='permanent' and a.expires_at is null and r.role='owner')
   or (select count(*) from public.business_roles r join public.business_admins a using(user_id) where r.role='owner' and a.active)<>1
   or exists(select 1 from public.business_admins a left join public.business_roles r using(user_id) where a.active and r.user_id is null)
  then raise exception 'PROTECTED_OWNER_OR_MAPPING_REQUIRED' using errcode='23514';end if;
 end if;
 if exists(select 1 from public.business_admins a left join public.business_roles r using(user_id) where a.access_kind='tester' and
  (r.role is distinct from 'admin' or not exists(select 1 from public.business_role_environment where singleton and environment='staging')
   or not exists(select 1 from public.business_role_control where singleton and enabled and contract_version=3)))
 then raise exception 'STAGING_ADMIN_TESTER_ONLY' using errcode='23514';end if;
 return null;
end;$$;
revoke all on function public.check_business_role_contract_v3() from public,anon,authenticated,service_role;
create constraint trigger business_membership_contract_v3 after insert or update or delete on public.business_admins deferrable initially deferred for each row execute function public.check_business_role_contract_v3();
create constraint trigger business_assignment_contract_v3 after insert or update or delete on public.business_roles deferrable initially deferred for each row execute function public.check_business_role_contract_v3();
create constraint trigger business_control_contract_v3 after insert or update or delete on public.business_role_control deferrable initially deferred for each row execute function public.check_business_role_contract_v3();
create constraint trigger business_owner_contract_v3 after insert or update or delete on public.business_owner_identity deferrable initially deferred for each row execute function public.check_business_role_contract_v3();
create function public.protect_business_role_mode_v3() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.contract_version=3 and (tg_op='DELETE' or not new.enabled or new.contract_version<>3) then raise exception 'ROLE_MODE_DOWNGRADE_DISABLED' using errcode='23514';end if;
 return new;
end;$$;
revoke all on function public.protect_business_role_mode_v3() from public,anon,authenticated,service_role;
create trigger business_role_mode_no_downgrade before update or delete on public.business_role_control for each row execute function public.protect_business_role_mode_v3();

alter function public.require_business_access_v1() rename to require_business_access_legacy_v2;
create function public.require_business_access_v1() returns text language plpgsql security definer set search_path='' as $$
declare control public.business_role_control%rowtype; membership public.business_admins%rowtype; assigned text; protected uuid;
begin
 select * into control from public.business_role_control where singleton for share;
 if not found then raise exception 'BUSINESS_ACCESS_REQUIRED' using errcode='42501';end if;
 if control.contract_version=2 then return public.require_business_access_legacy_v2();end if;
 if not control.enabled then raise exception 'BUSINESS_ACCESS_REQUIRED' using errcode='42501';end if;
 select * into membership from public.business_admins where user_id=auth.uid() and active for share;
 if not found or (membership.expires_at is not null and membership.expires_at<=clock_timestamp()) then raise exception 'BUSINESS_ACCESS_REQUIRED' using errcode='42501';end if;
 select role into assigned from public.business_roles where user_id=auth.uid() for share;
 select user_id into protected from public.business_owner_identity where singleton;
 if assigned is null or assigned not in ('owner','admin','staff') or protected is null
  or (assigned='owner' and (auth.uid()<>protected or membership.expires_at is not null or membership.access_kind<>'permanent'))
  or not exists(select 1 from public.business_admins a join public.business_roles r using(user_id) where a.user_id=protected and a.active and r.role='owner' and a.access_kind='permanent' and a.expires_at is null)
 then raise exception 'BUSINESS_ACCESS_REQUIRED' using errcode='42501';end if;
 if membership.access_kind='tester' and (assigned<>'admin' or not exists(select 1 from public.business_role_environment where environment='staging')
  or (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'iss') is distinct from 'https://gscihjjwhmvddrmcfpxp.supabase.co/auth/v1') then raise exception 'BUSINESS_ACCESS_REQUIRED' using errcode='42501';end if;
 -- Assignment locks can also wait; never use only a pre-lock expiry sample.
 if membership.expires_at is not null and membership.expires_at<=clock_timestamp() then raise exception 'BUSINESS_ACCESS_REQUIRED' using errcode='42501';end if;
 return assigned;
end;$$;
revoke all on function public.require_business_access_v1() from public,anon,authenticated,service_role;
create or replace function public.require_business_admin() returns void language plpgsql security definer set search_path='' as $$
begin if public.require_business_access_v1() not in ('legacy','owner','admin') then raise exception 'ADMIN_REQUIRED' using errcode='42501';end if;end;$$;
create function public.require_business_owner_v3() returns void language plpgsql security definer set search_path='' as $$
begin if public.require_business_access_v1() not in ('legacy','owner') then raise exception 'OWNER_REQUIRED' using errcode='42501';end if;end;$$;
revoke all on function public.require_business_owner_v3() from public,anon,authenticated,service_role;
create or replace function public.is_business_admin() returns boolean language plpgsql volatile security definer set search_path='' as $$
begin return public.require_business_access_v1() in ('legacy','owner','admin');exception when insufficient_privilege then return false;end;$$;

-- Freeze the old cutover; the explicit-map entrypoint below replaces it.
create or replace function public.activate_business_roles_v1(p_reason text,p_context text) returns void language plpgsql security definer set search_path='' as $$
begin raise exception 'EXPLICIT_ROLE_CONTRACT_CUTOVER_REQUIRED' using errcode='22023';end;$$;

create function public.activate_business_role_contract_v3(p_mappings jsonb,p_expected_enabled boolean,p_operation_id uuid,p_reason text,p_context text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare control public.business_role_control%rowtype; protected uuid; item jsonb; member public.business_admins%rowtype; prior public.business_roles%rowtype; started timestamptz; payload jsonb; receipt public.business_role_contract_events%rowtype;
begin
 perform pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));
 select * into control from public.business_role_control where singleton for update;
 if p_operation_id is null or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 or p_context is null or char_length(btrim(p_context)) not between 1 and 200 or p_expected_enabled is null or jsonb_typeof(p_mappings) is distinct from 'array' then raise exception 'INVALID_CUTOVER' using errcode='22023';end if;
 payload:=jsonb_build_object('mappings',p_mappings,'expected_enabled',p_expected_enabled);
 select * into receipt from public.business_role_contract_events where operation_id=p_operation_id;
 if found then
  if receipt.event='cutover' and receipt.payload->'request'=payload and receipt.reason=btrim(p_reason) and receipt.context=btrim(p_context) and control.enabled and control.contract_version=3 then return payload;end if;
  raise exception 'OPERATION_REUSED' using errcode='22023';
 end if;
 if control.contract_version<>2 or control.enabled is distinct from p_expected_enabled then raise exception 'CUTOVER_STATE_CHANGED' using errcode='PT409';end if;
 select user_id into protected from public.business_owner_identity where singleton for update;
 if protected is null or not exists(select 1 from public.business_role_environment) then raise exception 'VERIFIED_OWNER_AND_ENVIRONMENT_REQUIRED' using errcode='22023';end if;
 -- Every existing membership, including inactive records, is explicitly reviewed.
 if jsonb_array_length(p_mappings)<>(select count(*) from public.business_admins)
  or (select count(distinct value->>'user_id') from jsonb_array_elements(p_mappings))<>jsonb_array_length(p_mappings)
  or exists(select 1 from jsonb_array_elements(p_mappings) x where (select array_agg(key order by key) from jsonb_object_keys(x.value) key) is distinct from array['access_kind','active','expected_revision','expected_updated_at','role','user_id'])
 then raise exception 'COMPLETE_EXPLICIT_MAPPING_REQUIRED' using errcode='22023';end if;
 started:=clock_timestamp();
 for item in select value from jsonb_array_elements(p_mappings) order by value->>'user_id' loop
  select * into member from public.business_admins where user_id=(item->>'user_id')::uuid for update;
  if not found or member.updated_at is distinct from (item->>'expected_updated_at')::timestamptz then raise exception 'MEMBERSHIP_CHANGED' using errcode='PT409';end if;
  select * into prior from public.business_roles where user_id=member.user_id for update;
  if coalesce(prior.revision,0) is distinct from (item->>'expected_revision')::integer then raise exception 'ROLE_CHANGED' using errcode='PT409';end if;
  if item->>'role' not in ('owner','admin','staff') or item->>'access_kind' not in ('permanent','tester') or jsonb_typeof(item->'active') is distinct from 'boolean'
   or (member.user_id=protected and (item->>'role'<>'owner' or item->>'access_kind'<>'permanent' or (item->>'active')::boolean is not true))
   or (member.user_id<>protected and item->>'role'='owner')
   or (item->>'access_kind'='tester' and (item->>'role'<>'admin' or (item->>'active')::boolean is not true or not exists(select 1 from public.business_role_environment where environment='staging')))
  then raise exception 'INVALID_PROTECTED_ROLE_MAPPING' using errcode='22023';end if;
  insert into public.business_roles(user_id,role,revision) values(member.user_id,item->>'role',coalesce(prior.revision,0)+1)
   on conflict(user_id) do update set role=excluded.role,revision=excluded.revision,updated_at=clock_timestamp();
  insert into public.business_role_history(operation_id,user_id,actor_kind,actor_context,expected_revision,previous_role,role,reason,result)
   values(gen_random_uuid(),member.user_id,'recovery',btrim(p_context),coalesce(prior.revision,0),prior.role,item->>'role',btrim(p_reason),jsonb_build_object('cutover_operation_id',p_operation_id,'role',item->>'role'));
  update public.business_admins set active=(item->>'active')::boolean,access_kind=item->>'access_kind',activated_at=case when (item->>'active')::boolean then started else null end,
   expires_at=case when item->>'access_kind'='tester' then started+interval '168 hours' else null end,reason=btrim(p_reason),updated_at=clock_timestamp() where user_id=member.user_id;
 end loop;
 -- Start the seven-day clock at successful activation, after all mapping locks
 -- and validation, not while an earlier member lock might still be waiting.
 started:=clock_timestamp();
 update public.business_admins set activated_at=started,expires_at=case when access_kind='tester' then started+interval '168 hours' else null end where active;
 update public.business_role_control set enabled=true,contract_version=3 where singleton;
 insert into public.business_role_contract_events(operation_id,event,payload,reason,context) values(p_operation_id,'cutover',jsonb_build_object('request',payload,'activated_at',started),btrim(p_reason),btrim(p_context));
 return payload;
end;$$;
revoke all on function public.activate_business_role_contract_v3(jsonb,boolean,uuid,text,text) from public,anon,authenticated;
grant execute on function public.activate_business_role_contract_v3(jsonb,boolean,uuid,text,text) to service_role;

alter function public.business_set_role_internal(uuid,text,integer,text,uuid,text,text) rename to business_set_role_legacy_v2;
create function public.business_set_role_internal(p_user_id uuid,p_role text,p_expected_revision integer,p_reason text,p_operation_id uuid,p_actor_kind text,p_context text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare prior public.business_roles%rowtype; receipt public.business_role_history%rowtype; result jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));
 perform 1 from public.business_role_control where singleton for update;
 if p_actor_kind='owner' then
  perform public.require_business_owner_v3();
  if p_role='owner' then raise exception 'PROTECTED_OWNER_OR_INVALID_ROLE' using errcode='22023';end if;
 end if;
 if exists(select 1 from public.business_role_control where contract_version=2) then
  return public.business_set_role_legacy_v2(p_user_id,p_role,p_expected_revision,p_reason,p_operation_id,p_actor_kind,p_context);
 end if;
 if p_actor_kind='owner' then perform public.require_business_owner_v3();elsif p_actor_kind is distinct from 'recovery' then raise exception 'INVALID_ACTOR' using errcode='22023';end if;
 if p_role is null or p_role not in ('admin','staff') or p_user_id is null or exists(select 1 from public.business_owner_identity where user_id=p_user_id)
  or p_expected_revision is null or p_expected_revision not between 0 and 2147483646 or p_operation_id is null or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 or p_context is null or char_length(btrim(p_context)) not between 1 and 200
 then raise exception 'PROTECTED_OWNER_OR_INVALID_ROLE' using errcode='22023';end if;
 perform 1 from public.business_admins where user_id=p_user_id for update;
 if not found then raise exception 'MEMBERSHIP_REQUIRED' using errcode='22023';end if;
 select * into receipt from public.business_role_history where operation_id=p_operation_id;
 if found then
  if row(receipt.user_id,receipt.role,receipt.expected_revision,receipt.reason,receipt.actor_kind,receipt.actor_context,receipt.actor_user_id) is distinct from row(p_user_id,p_role,p_expected_revision,btrim(p_reason),p_actor_kind,btrim(p_context),auth.uid()) then raise exception 'OPERATION_REUSED' using errcode='22023';end if;
  return receipt.result;
 end if;
 if p_role='staff' and exists(select 1 from public.business_admins where user_id=p_user_id and access_kind='tester') then raise exception 'TESTER_ADMIN_ONLY' using errcode='22023';end if;
 select * into prior from public.business_roles where user_id=p_user_id for update;
 if coalesce(prior.revision,0)<>p_expected_revision then raise exception 'ROLE_CHANGED' using errcode='PT409';end if;
 insert into public.business_roles(user_id,role,revision) values(p_user_id,p_role,coalesce(prior.revision,0)+1) on conflict(user_id) do update set role=excluded.role,revision=excluded.revision,updated_at=clock_timestamp();
 result:=jsonb_build_object('user_id',p_user_id,'role',p_role,'revision',coalesce(prior.revision,0)+1);
 insert into public.business_role_history(operation_id,user_id,actor_user_id,actor_kind,actor_context,expected_revision,previous_role,role,reason,result)
 values(p_operation_id,p_user_id,auth.uid(),p_actor_kind,btrim(p_context),p_expected_revision,prior.role,p_role,btrim(p_reason),result);
 return result;
end;$$;
revoke all on function public.business_set_role_internal(uuid,text,integer,text,uuid,text,text) from public,anon,authenticated,service_role;

alter function public.set_business_admin(uuid,boolean,text) rename to set_business_admin_legacy_v2;
create function public.set_business_admin(p_user_id uuid,p_active boolean,p_reason text) returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));
 perform 1 from public.business_role_control where singleton for update;
 if exists(select 1 from public.business_role_control where contract_version=2) then perform public.set_business_admin_legacy_v2(p_user_id,p_active,p_reason);return;end if;
 if p_user_id is null or p_active is null or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then raise exception 'INVALID_ADMIN_MEMBERSHIP' using errcode='22023';end if;
 if exists(select 1 from public.business_owner_identity where user_id=p_user_id) then raise exception 'PROTECTED_OWNER' using errcode='22023';end if;
 if p_active and not exists(select 1 from public.business_roles where user_id=p_user_id and role in ('admin','staff')) then raise exception 'ROLE_REQUIRED' using errcode='22023';end if;
 if p_active and exists(select 1 from public.business_admins where user_id=p_user_id and access_kind='tester') then raise exception 'EXPLICIT_TESTER_ACTIVATION_REQUIRED' using errcode='22023';end if;
 insert into public.business_admins(user_id,active,reason) values(p_user_id,p_active,btrim(p_reason)) on conflict(user_id) do update set active=excluded.active,reason=excluded.reason,updated_at=clock_timestamp();
end;$$;
revoke all on function public.set_business_admin(uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.set_business_admin(uuid,boolean,text) to service_role;
-- Renamed legacy routines are PRIVATE; direct service calls cannot bypass v3.
revoke all on function public.require_business_access_legacy_v2(),public.business_set_role_legacy_v2(uuid,text,integer,text,uuid,text,text),public.set_business_admin_legacy_v2(uuid,boolean,text) from public,anon,authenticated,service_role;

create function public.admin_activate_tester_v3(p_user_id uuid,p_expected_updated_at timestamptz,p_operation_id uuid,p_reason text)
returns timestamptz language plpgsql security definer set search_path='' as $$
declare started timestamptz; receipt public.business_role_contract_events%rowtype; payload jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));
 perform 1 from public.business_role_control where singleton for update;
 perform public.require_business_owner_v3();
 if not exists(select 1 from public.business_role_control where enabled and contract_version=3) or not exists(select 1 from public.business_role_environment where environment='staging') then raise exception 'STAGING_ROLE_CONTRACT_REQUIRED' using errcode='42501';end if;
 if p_operation_id is null or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 or p_user_id is null then raise exception 'INVALID_TESTER_GRANT' using errcode='22023';end if;
 payload:=jsonb_build_object('user_id',p_user_id,'expected_updated_at',p_expected_updated_at);
 select * into receipt from public.business_role_contract_events where operation_id=p_operation_id;
 if found then
  if receipt.event='tester_activation' and receipt.actor_user_id=auth.uid() and receipt.payload->'request'=payload and receipt.reason=btrim(p_reason) then return (receipt.payload->>'expires_at')::timestamptz;end if;
  raise exception 'OPERATION_REUSED' using errcode='22023';
 end if;
 perform 1 from public.business_admins a join public.business_roles r using(user_id) where a.user_id=p_user_id and not a.active and r.role='admin' and a.updated_at=p_expected_updated_at for update of a,r;
 if not found then raise exception 'INACTIVE_ADMIN_CHANGED' using errcode='PT409';end if;
 started:=clock_timestamp();
 update public.business_admins set active=true,access_kind='tester',activated_at=started,expires_at=started+interval '168 hours',reason=btrim(p_reason),updated_at=started where user_id=p_user_id;
 insert into public.business_role_contract_events(operation_id,actor_user_id,event,payload,reason,context) values(p_operation_id,auth.uid(),'tester_activation',jsonb_build_object('request',payload,'expires_at',started+interval '168 hours'),btrim(p_reason),'Authenticated Owner');
 return started+interval '168 hours';
end;$$;
revoke all on function public.admin_activate_tester_v3(uuid,timestamptz,uuid,text) from public,anon,service_role;
grant execute on function public.admin_activate_tester_v3(uuid,timestamptz,uuid,text) to authenticated;

-- Only the already pinned Owner can be repaired. Ownership transfer is deferred.
create function public.recover_business_owner_v3(p_owner_id uuid,p_expected_revision integer,p_operation_id uuid,p_reason text,p_context text)
returns void language plpgsql security definer set search_path='' as $$
declare prior public.business_roles%rowtype; receipt public.business_role_contract_events%rowtype; payload jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));
 perform 1 from public.business_role_control where singleton and enabled and contract_version=3 for update;
 if not found or not exists(select 1 from public.business_owner_identity where user_id=p_owner_id) then raise exception 'PINNED_OWNER_REQUIRED' using errcode='22023';end if;
 if p_operation_id is null or p_expected_revision is null or p_expected_revision not between 0 and 2147483646 or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 or p_context is null or char_length(btrim(p_context)) not between 1 and 200 then raise exception 'INVALID_RECOVERY_CONTEXT' using errcode='22023';end if;
 payload:=jsonb_build_object('owner_id',p_owner_id,'expected_revision',p_expected_revision);
 select * into receipt from public.business_role_contract_events where operation_id=p_operation_id;
 if found then
  if receipt.event='owner_recovery' and receipt.payload=payload and receipt.reason=btrim(p_reason) and receipt.context=btrim(p_context) then return;end if;
  raise exception 'OPERATION_REUSED' using errcode='22023';
 end if;
 perform 1 from public.business_admins where user_id=p_owner_id for update;
 select * into prior from public.business_roles where user_id=p_owner_id for update;
 if coalesce(prior.revision,0)<>p_expected_revision then raise exception 'ROLE_CHANGED' using errcode='PT409';end if;
 update public.business_admins set active=true,access_kind='permanent',expires_at=null,reason=btrim(p_reason),updated_at=clock_timestamp() where user_id=p_owner_id;
 insert into public.business_roles(user_id,role,revision) values(p_owner_id,'owner',coalesce(prior.revision,0)+1) on conflict(user_id) do update set role=excluded.role,revision=excluded.revision,updated_at=clock_timestamp();
 insert into public.business_role_history(operation_id,user_id,actor_kind,actor_context,expected_revision,previous_role,role,reason,result) values(gen_random_uuid(),p_owner_id,'recovery',btrim(p_context),p_expected_revision,prior.role,'owner',btrim(p_reason),payload);
 insert into public.business_role_contract_events(operation_id,event,payload,reason,context) values(p_operation_id,'owner_recovery',payload,btrim(p_reason),btrim(p_context));
end;$$;
revoke all on function public.recover_business_owner_v3(uuid,integer,uuid,text,text) from public,anon,authenticated;
grant execute on function public.recover_business_owner_v3(uuid,integer,uuid,text,text) to service_role;

-- Owner-only Access RPC replacements follow; their existing payloads and PT409
-- semantics are retained. Operational RPCs keep the shared operational guard.

create or replace function public.admin_list_memberships() returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 perform public.require_business_owner_v3();
 select coalesce(jsonb_agg(to_jsonb(m) order by m.user_id),'[]') into result from public.business_admins m;
 return result;
end;
$$;

create or replace function public.admin_membership_history() returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 perform public.require_business_owner_v3();
 select coalesce(jsonb_agg(to_jsonb(h) order by h.created_at desc,h.id),'[]') into result from (select * from public.business_admin_history order by created_at desc,id limit 100) h;
 return result;
end;
$$;

create or replace function public.admin_business_roles_v1() returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 perform public.require_business_owner_v3();
 select jsonb_build_object('assignments',coalesce((select jsonb_agg(to_jsonb(r) order by user_id) from public.business_roles r),'[]'::jsonb),
 'history',coalesce((select jsonb_agg(to_jsonb(h) order by created_at desc,operation_id) from (select * from public.business_role_history order by created_at desc,operation_id limit 100) h),'[]'::jsonb),
 'activation',(select to_jsonb(a) from public.business_role_activation a),
 'contract',(select jsonb_build_object('enabled',enabled,'version',contract_version) from public.business_role_control where singleton),
 'protected_owner',(select user_id from public.business_owner_identity where singleton),
 'contract_events',coalesce((select jsonb_agg(to_jsonb(e) order by created_at desc,operation_id) from (select * from public.business_role_contract_events order by created_at desc,operation_id limit 100) e),'[]'::jsonb)) into result;
 return result;
end;
$$;

create or replace function public.admin_revoke_membership(p_user_id uuid,p_expected_updated_at timestamptz,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare membership public.business_admins%rowtype;
begin
 perform pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));
 perform 1 from public.business_role_control where singleton for update;
 perform public.require_business_owner_v3();
 if exists(select 1 from public.business_role_control where contract_version=3) and exists(select 1 from public.business_owner_identity where user_id=p_user_id) then raise exception 'PROTECTED_OWNER' using errcode='22023';end if;
 if p_user_id is null or p_user_id=auth.uid() then raise exception 'SELF_REVOCATION_DISABLED' using errcode='22023'; end if;
 select * into membership from public.business_admins where user_id=p_user_id for update;
 if not found or not membership.active then raise exception 'ACTIVE_MEMBERSHIP_REQUIRED' using errcode='22023'; end if;
 if p_expected_updated_at is null or membership.updated_at is distinct from p_expected_updated_at then raise exception 'MEMBERSHIP_CHANGED' using errcode='PT409'; end if;
 if (select count(*) from public.business_admins where active)<2 then raise exception 'LAST_ADMIN_PROTECTED' using errcode='22023'; end if;
 perform public.set_business_admin(p_user_id,false,p_reason);
end;
$$;

commit;
