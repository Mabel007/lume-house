-- Forward-only invitation contract. No users, activations, deliveries, hosted
-- application or ledger changes. Invitations fail closed until contract v3 is
-- explicitly active with a pinned Owner and environment binding.
begin;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
do $$begin if not exists(select 1 from pg_extension e join pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto' and n.nspname='extensions') then raise exception 'PGCRYPTO_SCHEMA_REVIEW_REQUIRED';end if;end;$$;

create table public.business_invitations (
 id uuid primary key default gen_random_uuid(),
 email text not null check(email=lower(btrim(email)) and char_length(email) between 3 and 254 and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
 role text not null check(role in ('admin','staff')),
 invited_by uuid not null references auth.users(id) on delete restrict,
 token_digest bytea not null check(octet_length(token_digest)=32),
 token_version integer not null default 1 check(token_version>0),
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 state text not null default 'pending' check(state in ('pending','accepted','revoked','expired')),
 accepted_by uuid references auth.users(id) on delete restrict,
 accepted_at timestamptz,
 revision integer not null default 1 check(revision>0),
 delivery_state text not null default 'not_requested' check(delivery_state='not_requested'),
 check(expires_at>created_at),
 check((state='accepted' and accepted_by is not null and accepted_at is not null) or (state<>'accepted' and accepted_by is null and accepted_at is null))
);
create unique index business_invitation_pending_email on public.business_invitations(email) where state='pending';
create table public.business_invitation_history (
 invitation_id uuid not null references public.business_invitations(id) on delete restrict,
 revision integer not null,
 actor_id uuid not null references auth.users(id) on delete restrict,
 event text not null check(event in ('created','rotated','accepted','revoked','expired')),
 token_version integer not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(invitation_id,revision)
);
alter table public.business_invitations enable row level security;
alter table public.business_invitation_history enable row level security;
revoke all on public.business_invitations,public.business_invitation_history from public,anon,authenticated,service_role;
create trigger business_invitation_history_immutable before update or delete on public.business_invitation_history for each row execute function public.protect_business_order_operation();

-- All lifecycle and membership writers use the active lock order. Readers also
-- serialize here so expiry materialization never upgrades a shared row lock.
create function public.invitation_contract_guard() returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));
 perform 1 from public.business_role_control where singleton and enabled and contract_version=3 for update;
 if not found or not exists(select 1 from public.business_owner_identity o join public.business_admins a using(user_id) join public.business_roles r using(user_id) where o.singleton and a.active and a.access_kind='permanent' and a.expires_at is null and r.role='owner')
  or (select count(*) from public.business_admins a join public.business_roles r using(user_id) where a.active and r.role='owner')<>1
  or not exists(select 1 from public.business_role_environment where singleton)
  or not exists(select 1 from public.business_role_contract_events where event='cutover')
  or exists(select 1 from public.business_admins a left join public.business_roles r using(user_id) where a.active and r.user_id is null)
 then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
end;$$;
create function public.invitation_owner_guard() returns void language plpgsql security definer set search_path='' as $$
begin
 perform public.invitation_contract_guard();
 if public.require_business_access_v1() is distinct from 'owner' then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
end;$$;
create function public.invitation_audit(p_id uuid,p_event text) returns void language sql security definer set search_path='' as $$
 insert into public.business_invitation_history(invitation_id,revision,actor_id,event,token_version) select id,revision,auth.uid(),p_event,token_version from public.business_invitations where id=p_id;
$$;
create function public.invitation_expire() returns void language plpgsql security definer set search_path='' as $$
declare item uuid;
begin
 for item in update public.business_invitations set state='expired',revision=revision+1 where state='pending' and expires_at<=clock_timestamp() returning id loop
  perform public.invitation_audit(item,'expired');end loop;
end;$$;

-- Private issuance helpers. They are called only from other security-definer
-- functions with an already verified Owner actor; no browser or service grant.
create function public.invitation_create_internal(p_email text,p_role text) returns jsonb language plpgsql security definer set search_path='' as $$
declare target text:=lower(btrim(p_email)); raw_token text; item public.business_invitations%rowtype; issued_at timestamptz;
begin
 if target is null or char_length(target) not between 3 and 254 or target !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or p_role is null or p_role not in ('admin','staff') then raise exception 'INVALID_INVITATION' using errcode='22023';end if;
 if exists(select 1 from public.business_owner_identity o join auth.users u on u.id=o.user_id where lower(btrim(u.email))=target) then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 perform public.invitation_expire();
 if exists(select 1 from public.business_invitations where email=target and state='pending') then raise exception 'INVITATION_CONFLICT' using errcode='PT409';end if;
 raw_token:=encode(extensions.gen_random_bytes(32),'hex');
 issued_at:=clock_timestamp();
 insert into public.business_invitations(email,role,invited_by,token_digest,created_at,expires_at) values(target,p_role,auth.uid(),extensions.digest(raw_token,'sha256'),issued_at,issued_at+interval '72 hours') returning * into item;
 perform public.invitation_audit(item.id,'created');
 return jsonb_build_object('id',item.id,'token',raw_token,'revision',item.revision,'expires_at',item.expires_at);
end;$$;
create function public.invitation_change_internal(p_id uuid,p_revision integer,p_action text) returns jsonb language plpgsql security definer set search_path='' as $$
declare item public.business_invitations%rowtype; raw_token text;
begin
 select * into item from public.business_invitations where id=p_id for update;
 if not found or item.state<>'pending' or item.revision is distinct from p_revision or p_action is null or p_action not in ('revoke','rotate') then raise exception 'INVITATION_CONFLICT' using errcode='PT409';end if;
 if p_action='rotate' then
  raw_token:=encode(extensions.gen_random_bytes(32),'hex');
  update public.business_invitations set token_digest=extensions.digest(raw_token,'sha256'),token_version=token_version+1,expires_at=clock_timestamp()+interval '72 hours',revision=revision+1 where id=p_id returning * into item;
  perform public.invitation_audit(p_id,'rotated');
 else
  update public.business_invitations set state='revoked',revision=revision+1 where id=p_id returning * into item;
  perform public.invitation_audit(p_id,'revoked');
 end if;
 return jsonb_build_object('id',p_id,'revision',item.revision,'state',item.state,'expires_at',item.expires_at,'token',raw_token);
end;$$;

create function public.owner_list_invitations_v1() returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform public.invitation_owner_guard();perform public.invitation_expire();
 return coalesce((select jsonb_agg(jsonb_build_object('id',id,'email',email,'role',role,'state',state,'revision',revision,'token_version',token_version,'created_at',created_at,'expires_at',expires_at,'accepted_at',accepted_at) order by created_at desc) from public.business_invitations),'[]'::jsonb);
end;$$;
create function public.owner_change_invitation_v1(p_id uuid,p_revision integer,p_action text) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform public.invitation_owner_guard();
 if p_action is distinct from 'revoke' then raise exception 'SERVER_DELIVERY_REQUIRED' using errcode='42501';end if;
 return public.invitation_change_internal(p_id,p_revision,'revoke')-'token';
end;$$;

-- Token is passed in an RPC POST body, never a query-string/log field. Auth
-- email and confirmation come from auth.users, never JWT user metadata.
-- Membership writes go through the active v3 protected writers: a new member is
-- provisioned inactive, assigned with the private protected writer, then
-- activated. Existing permanent same-role members may be reactivated; testers,
-- conflicting roles, missing role maps, partial maps and Owner are rejected.
create function public.recipient_invitation_v1(p_id uuid,p_token text,p_accept boolean default false) returns jsonb language plpgsql security definer set search_path='' as $$
declare item public.business_invitations%rowtype; recipient uuid:=auth.uid(); verified_email text; member public.business_admins%rowtype; assigned public.business_roles%rowtype; result jsonb;
begin
 perform public.invitation_contract_guard();
 if recipient is null or p_accept is null or p_token is null or p_token !~ '^[a-f0-9]{64}$' then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 select lower(btrim(email)) into verified_email from auth.users where id=recipient and email_confirmed_at is not null for share;
 select * into item from public.business_invitations where id=p_id for update;
 if not found or verified_email is null or verified_email is distinct from item.email or extensions.digest(p_token,'sha256') is distinct from item.token_digest or exists(select 1 from public.business_owner_identity where user_id=recipient) then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 if item.state='accepted' then
  if item.accepted_by=recipient then return jsonb_build_object('id',item.id,'role',item.role,'state','accepted','accepted_at',item.accepted_at);end if;
  raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';
 end if;
 if item.state<>'pending' or item.expires_at<=clock_timestamp() then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 result:=jsonb_build_object('id',item.id,'role',item.role,'state','pending','expires_at',item.expires_at);
 if not p_accept then return result;end if;
 select * into member from public.business_admins where user_id=recipient for update;
 select * into assigned from public.business_roles where user_id=recipient for update;
 if (member.user_id is not null and (member.access_kind<>'permanent' or member.expires_at is not null))
  or (assigned.user_id is not null and assigned.role<>item.role)
  or (member.user_id is null)<>(assigned.user_id is null)
 then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 if item.expires_at<=clock_timestamp() then raise exception 'INVITATION_UNAVAILABLE' using errcode='42501';end if;
 if member.user_id is null then
  perform public.set_business_admin(recipient,false,'Accepted Owner invitation');
  -- No authenticated Owner exists in a recipient session. The private recovery
  -- writer is the active v3 protected role writer and records the invitation id
  -- as its operation receipt; it still enforces pinned-Owner and role invariants.
  perform public.business_set_role_internal(recipient,item.role,0,'Accepted Owner invitation',item.id,'recovery','Invitation acceptance');
 end if;
 perform public.set_business_admin(recipient,true,'Accepted Owner invitation');
 update public.business_invitations set state='accepted',accepted_by=recipient,accepted_at=clock_timestamp(),revision=revision+1 where id=p_id returning * into item;
 perform public.invitation_audit(item.id,'accepted');
 return jsonb_build_object('id',item.id,'role',item.role,'state','accepted','accepted_at',item.accepted_at);
end;$$;

revoke all on function public.invitation_contract_guard(),public.invitation_owner_guard(),public.invitation_audit(uuid,text),public.invitation_expire(),public.invitation_create_internal(text,text),public.invitation_change_internal(uuid,integer,text) from public,anon,authenticated,service_role;
revoke all on function public.owner_list_invitations_v1(),public.owner_change_invitation_v1(uuid,integer,text),public.recipient_invitation_v1(uuid,text,boolean) from public,anon,service_role;
grant execute on function public.owner_list_invitations_v1(),public.owner_change_invitation_v1(uuid,integer,text),public.recipient_invitation_v1(uuid,text,boolean) to authenticated;
commit;
