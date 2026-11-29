-- Forward-only delivery foundation for the v3 invitation contract. No provider
-- is contacted and no scheduler is activated. Queue, lease, status and
-- reconciliation primitives remain service-only and fail closed without the
-- pinned Owner, environment binding and contract v3.
begin;

create table public.invitation_delivery_jobs (
 operation_id uuid primary key,
 actor_id uuid not null references auth.users(id),
 request jsonb not null,
 invitation_id uuid not null references public.business_invitations(id),
 token_version integer not null,
 key_version text not null check(key_version ~ '^[a-z0-9_-]{1,32}$'),
 ciphertext bytea,
 state text not null check(state in ('queued','in_progress','provider_accepted','failed','unknown','cancelled')),
 attempts integer not null default 0 check(attempts between 0 and 3),
 claim_id uuid,
 claimed_at timestamptz,
 provider_id text,
 check((state in ('queued','in_progress') or (state='failed' and attempts<3))=(ciphertext is not null)),
 unique(invitation_id,token_version)
);
create table public.invitation_delivery_history (
 id bigint generated always as identity primary key,
 operation_id uuid not null references public.invitation_delivery_jobs(operation_id),
 event text not null check(event in ('queued','in_progress','provider_accepted','failed','unknown','cancelled')),
 created_at timestamptz not null default clock_timestamp()
);
alter table public.invitation_delivery_jobs enable row level security;
alter table public.invitation_delivery_history enable row level security;
revoke all on public.invitation_delivery_jobs,public.invitation_delivery_history from public,anon,authenticated,service_role;
create trigger invitation_delivery_history_immutable before update or delete on public.invitation_delivery_history for each row execute function public.protect_business_order_operation();
create function public.invitation_delivery_audit() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if TG_OP='INSERT' or new.state is distinct from old.state then
  insert into public.invitation_delivery_history(operation_id,event) values(new.operation_id,new.state);
 end if;return new;
end;$$;
create trigger invitation_delivery_audit after insert or update on public.invitation_delivery_jobs for each row execute function public.invitation_delivery_audit();

-- Every lifecycle transition invalidates unstarted jobs. An already dispatched
-- external request cannot be recalled; cancellation makes its link unusable.
create function public.invitation_delivery_invalidate() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.state<>'pending' or new.token_version<>old.token_version then
  update public.invitation_delivery_jobs set state=case when state='in_progress' then 'unknown' else 'cancelled' end,ciphertext=null
  where invitation_id=new.id and state in ('queued','failed','in_progress');
 end if;return new;
end;$$;
create trigger invitation_delivery_invalidate after update on public.business_invitations for each row execute function public.invitation_delivery_invalidate();

-- Service receives the actor only from Auth getUser, never from the request
-- body. Environment and project come from reviewed server configuration.
create function public.queue_invitation_delivery_v1(p_actor uuid,p_environment text,p_project text,p_operation uuid,p_email text,p_role text,p_id uuid,p_revision integer,p_key text,p_key_version text default 'v1') returns jsonb language plpgsql security definer set search_path='' as $$
declare issued jsonb; prior public.invitation_delivery_jobs%rowtype; intent jsonb;
begin
 if p_actor is null then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 perform set_config('request.jwt.claim.sub',p_actor::text,true);
 perform public.invitation_owner_guard();
 if not exists(select 1 from public.business_role_environment where environment=p_environment and project_ref=p_project) then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 if p_operation is null or p_key is null or length(p_key)<32 or p_key_version is null or p_key_version !~ '^[a-z0-9_-]{1,32}$' then raise exception 'INVALID_DELIVERY_CONFIGURATION' using errcode='22023';end if;
 intent:=jsonb_build_object('email',lower(btrim(p_email)),'role',p_role,'id',p_id,'revision',p_revision);
 select * into prior from public.invitation_delivery_jobs where operation_id=p_operation;
 if found then
  if prior.actor_id<>p_actor or prior.request<>intent then raise exception 'INVITATION_CONFLICT' using errcode='PT409';end if;
  return jsonb_build_object('id',prior.invitation_id,'operation_id',p_operation,'delivery_state',prior.state);
 end if;
 if p_id is null then
  if p_revision is not null then raise exception 'INVALID_INVITATION' using errcode='22023';end if;
  issued:=public.invitation_create_internal(p_email,p_role);
 else
  if p_email is not null or p_role is not null then raise exception 'INVALID_INVITATION' using errcode='22023';end if;
  -- Do not rotate while a provider execution is unresolved.
  if exists(select 1 from public.invitation_delivery_jobs where invitation_id=p_id and state in ('in_progress','unknown')) then raise exception 'DELIVERY_REVIEW_REQUIRED' using errcode='PT409';end if;
  issued:=public.invitation_change_internal(p_id,p_revision,'rotate');
 end if;
 insert into public.invitation_delivery_jobs(operation_id,actor_id,request,invitation_id,token_version,key_version,ciphertext,state)
 select p_operation,p_actor,intent,id,token_version,p_key_version,extensions.pgp_sym_encrypt(issued->>'token',p_key,'cipher-algo=aes256,compress-algo=0'),'queued'
 from public.business_invitations where id=(issued->>'id')::uuid;
 return jsonb_build_object('id',issued->>'id','operation_id',p_operation,'delivery_state','queued');
end;$$;

create function public.claim_invitation_delivery_v1(p_operation uuid,p_key text,p_environment text,p_project text,p_key_version text default 'v1') returns jsonb language plpgsql security definer set search_path='' as $$
declare job public.invitation_delivery_jobs%rowtype; item public.business_invitations%rowtype; raw_token text;
begin
 perform public.invitation_contract_guard();
 if p_key is null or length(p_key)<32 then raise exception 'INVALID_DELIVERY_CONFIGURATION' using errcode='22023';end if;
 if not exists(select 1 from public.business_role_environment where environment=p_environment and project_ref=p_project) then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 select * into job from public.invitation_delivery_jobs where operation_id=p_operation for update;
 if not found then return null;end if;
 if p_key_version is distinct from job.key_version then raise exception 'INVALID_DELIVERY_CONFIGURATION' using errcode='22023';end if;
 select * into item from public.business_invitations where id=job.invitation_id for update;
 if job.state='in_progress' and job.claimed_at<clock_timestamp()-interval '1 minute' then
  update public.invitation_delivery_jobs set state='unknown',ciphertext=null where operation_id=p_operation;return null;
 end if;
 if job.state not in ('queued','failed') or job.attempts>=3 then return null;end if;
 if item.state<>'pending' or item.expires_at<=clock_timestamp() or item.token_version<>job.token_version then
  update public.invitation_delivery_jobs set state='cancelled',ciphertext=null where operation_id=p_operation;return null;
 end if;
 -- Recheck the originally authorized Owner is still active and protected.
 perform set_config('request.jwt.claim.sub',job.actor_id::text,true);perform public.invitation_owner_guard();
 raw_token:=extensions.pgp_sym_decrypt(job.ciphertext,p_key);
 if extensions.digest(raw_token,'sha256') is distinct from item.token_digest then raise exception 'DELIVERY_UNAVAILABLE';end if;
 update public.invitation_delivery_jobs set state='in_progress',attempts=attempts+1,claim_id=gen_random_uuid(),claimed_at=clock_timestamp() where operation_id=p_operation returning * into job;
 return jsonb_build_object('id',item.id,'token',raw_token,'email',item.email,'role',item.role,'expires_at',item.expires_at,'claim_id',job.claim_id);
end;$$;

create function public.finish_invitation_delivery_v1(p_operation uuid,p_claim uuid,p_outcome text,p_provider text) returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));
 if p_outcome is null or p_outcome not in ('provider_accepted','failed','unknown') or (p_outcome='provider_accepted' and (p_provider is null or p_provider !~ '^[a-zA-Z0-9_-]{1,128}$')) then raise exception 'INVALID_DELIVERY_RESULT' using errcode='22023';end if;
 -- Completion must enforce the lease itself, independently of listing/claims.
 update public.invitation_delivery_jobs set state='unknown',ciphertext=null
 where operation_id=p_operation and state='in_progress' and claimed_at<=clock_timestamp()-interval '1 minute';
 update public.invitation_delivery_jobs set state=p_outcome,provider_id=case when p_outcome='provider_accepted' then p_provider else null end,ciphertext=case when p_outcome='failed' and attempts<3 then ciphertext else null end
 where operation_id=p_operation and claim_id=p_claim and state='in_progress';
 return found;
end;$$;

-- Authoritative token-free reconciliation after an empty/lost claim response.
create function public.invitation_delivery_status_v1(p_operation uuid,p_environment text,p_project text) returns jsonb language plpgsql security definer set search_path='' as $$
declare job public.invitation_delivery_jobs%rowtype;
begin
 perform public.invitation_contract_guard();
 if not exists(select 1 from public.business_role_environment where environment=p_environment and project_ref=p_project) then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 select * into job from public.invitation_delivery_jobs where operation_id=p_operation for update;
 if not found then return null;end if;
 perform set_config('request.jwt.claim.sub',job.actor_id::text,true);perform public.invitation_owner_guard();
 perform public.invitation_expire();
 update public.invitation_delivery_jobs set state='unknown',ciphertext=null where operation_id=p_operation and state='in_progress' and claimed_at<=clock_timestamp()-interval '1 minute';
 select * into job from public.invitation_delivery_jobs where operation_id=p_operation;
 return jsonb_build_object('id',job.invitation_id,'operation_id',job.operation_id,'delivery_state',job.state);
end;$$;
revoke all on function public.invitation_delivery_status_v1(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.invitation_delivery_status_v1(uuid,text,text) to service_role;

-- Bounded worker inventory, no recipient data or capability. Failed jobs need
-- an explicit Owner request; uncertain jobs are never automatically submitted.
create function public.pending_invitation_delivery_v1(p_environment text,p_project text,p_limit integer default 10) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform public.invitation_contract_guard();
 if p_limit is null or p_limit not between 1 and 10 then raise exception 'INVALID_LIMIT' using errcode='22023';end if;
 if not exists(select 1 from public.business_role_environment where environment=p_environment and project_ref=p_project) then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 update public.invitation_delivery_jobs set state='unknown',ciphertext=null where state='in_progress' and claimed_at<=clock_timestamp()-interval '1 minute';
 return coalesce((select jsonb_agg(jsonb_build_object('operation_id',operation_id,'key_version',key_version)) from
 (select operation_id,key_version from public.invitation_delivery_jobs where state='queued' order by operation_id limit p_limit) jobs),'[]'::jsonb);
end;$$;

-- Last database eligibility check immediately before provider submission. An
-- external request after this transaction cannot be atomically recalled.
create function public.prepare_invitation_dispatch_v1(p_operation uuid,p_claim uuid,p_environment text,p_project text) returns boolean language plpgsql security definer set search_path='' as $$
declare job public.invitation_delivery_jobs%rowtype; item public.business_invitations%rowtype;
begin
 perform public.invitation_contract_guard();
 if not exists(select 1 from public.business_role_environment where environment=p_environment and project_ref=p_project) then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 select * into job from public.invitation_delivery_jobs where operation_id=p_operation for update;
 if not found or job.state<>'in_progress' or job.claim_id is distinct from p_claim then return false;end if;
 perform set_config('request.jwt.claim.sub',job.actor_id::text,true);perform public.invitation_owner_guard();
 select * into item from public.business_invitations where id=job.invitation_id;
 if job.claimed_at<=clock_timestamp()-interval '45 seconds' or item.expires_at<=clock_timestamp()+interval '15 seconds' or item.state<>'pending' or item.token_version<>job.token_version then
  update public.invitation_delivery_jobs set state='unknown',ciphertext=null where operation_id=p_operation;return false;
 end if;
 return true;
end;$$;

-- Privileged manual reconciliation requires external evidence, never a retry.
-- Confirmed non-acceptance cancels the job; a fresh explicit rotation is needed.
create function public.reconcile_invitation_delivery_v1(p_operation uuid,p_outcome text,p_reference text,p_environment text,p_project text) returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform public.invitation_contract_guard();
 if not exists(select 1 from public.business_role_environment where environment=p_environment and project_ref=p_project) then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 if p_outcome is null or p_outcome not in ('provider_accepted','cancelled') or p_reference is null or p_reference !~ '^[a-zA-Z0-9_-]{1,128}$' then raise exception 'INVALID_RECONCILIATION' using errcode='22023';end if;
 update public.invitation_delivery_jobs set state=p_outcome,provider_id=p_reference where operation_id=p_operation and state='unknown';
 return found;
end;$$;
revoke all on function public.pending_invitation_delivery_v1(text,text,integer),public.prepare_invitation_dispatch_v1(uuid,uuid,text,text),public.reconcile_invitation_delivery_v1(uuid,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.pending_invitation_delivery_v1(text,text,integer),public.prepare_invitation_dispatch_v1(uuid,uuid,text,text),public.reconcile_invitation_delivery_v1(uuid,text,text,text,text) to service_role;

create function public.invitation_delivery_diagnostics_v1(p_environment text,p_project text) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform public.invitation_contract_guard();
 if not exists(select 1 from public.business_role_environment where environment=p_environment and project_ref=p_project) then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('operation_id',operation_id,'invitation_id',invitation_id,'state',state,'attempts',attempts,'key_version',key_version,'claimed_at',claimed_at,'reference',provider_id)) from
 (select operation_id,invitation_id,state,attempts,key_version,claimed_at,provider_id from public.invitation_delivery_jobs where state in ('queued','in_progress','failed','unknown') order by operation_id limit 100) jobs),'[]'::jsonb);
end;$$;
revoke all on function public.invitation_delivery_diagnostics_v1(text,text) from public,anon,authenticated,service_role;
grant execute on function public.invitation_delivery_diagnostics_v1(text,text) to service_role;

-- Safe state read also materializes abandoned attempts as unknown, never retries.
create function public.owner_invitation_delivery_v1() returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform public.invitation_owner_guard();perform public.invitation_expire();
 update public.invitation_delivery_jobs set state='unknown',ciphertext=null where state='in_progress' and claimed_at<clock_timestamp()-interval '1 minute';
 return coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'delivery_state',coalesce(j.state,'not_requested')))
 from public.business_invitations i left join public.invitation_delivery_jobs j on j.invitation_id=i.id and j.token_version=i.token_version),'[]'::jsonb);
end;$$;

revoke all on function public.invitation_delivery_audit(),public.invitation_delivery_invalidate(),public.queue_invitation_delivery_v1(uuid,text,text,uuid,text,text,uuid,integer,text,text),public.claim_invitation_delivery_v1(uuid,text,text,text,text),public.finish_invitation_delivery_v1(uuid,uuid,text,text),public.owner_invitation_delivery_v1() from public,anon,authenticated,service_role;
grant execute on function public.queue_invitation_delivery_v1(uuid,text,text,uuid,text,text,uuid,integer,text,text),public.claim_invitation_delivery_v1(uuid,text,text,text,text),public.finish_invitation_delivery_v1(uuid,uuid,text,text) to service_role;
grant execute on function public.owner_invitation_delivery_v1() to authenticated;

-- Joined delivery state replaces the inert column in the Owner-only list.
create or replace function public.owner_list_invitations_v1() returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform public.invitation_owner_guard();perform public.invitation_expire();
 update public.invitation_delivery_jobs set state='unknown',ciphertext=null where state='in_progress' and claimed_at<clock_timestamp()-interval '1 minute';
 return coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'email',i.email,'role',i.role,'state',i.state,'revision',i.revision,'token_version',i.token_version,'created_at',i.created_at,'expires_at',i.expires_at,'accepted_at',i.accepted_at,'delivery_state',coalesce(j.state,'not_requested')) order by i.created_at desc)
 from public.business_invitations i left join public.invitation_delivery_jobs j on j.invitation_id=i.id and j.token_version=i.token_version),'[]'::jsonb);
end;$$;
revoke all on function public.owner_list_invitations_v1() from public,anon,service_role;
grant execute on function public.owner_list_invitations_v1() to authenticated;
commit;
