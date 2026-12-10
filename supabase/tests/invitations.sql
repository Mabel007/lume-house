-- Active v3 invitation contract. All identities are isolated rollback fixtures.
create function pg_temp.assert(ok boolean,label text) returns text language plpgsql as $$begin if ok is distinct from true then raise exception 'FAIL: %',label;end if;return 'PASS: '||label;end;$$;
create function pg_temp.error(statement text,expected text,label text) returns text language plpgsql as $$begin begin execute statement;exception when others then if sqlstate<>expected then raise;end if;return 'PASS: '||label;end;raise exception 'FAIL: expected error %',label;end;$$;
create temporary table links(label text primary key,value jsonb);
create temporary table receipts(label text primary key,value jsonb);
grant all on links,receipts to authenticated,service_role;
-- Fixture issuance always goes through the service queue. The raw capability is
-- decrypted only in this disposable session and never returned by Owner RPCs.
create function pg_temp.issue(p_label text,p_email text,p_role text) returns jsonb language plpgsql as $$
declare queued jsonb;claimed jsonb;
begin
 queued:=public.queue_invitation_delivery_v1('91000000-0000-4000-8000-000000000001','staging','gscihjjwhmvddrmcfpxp',gen_random_uuid(),p_email,p_role,null,null,repeat('k',32));
 claimed:=public.claim_invitation_delivery_v1((queued->>'operation_id')::uuid,repeat('k',32),'staging','gscihjjwhmvddrmcfpxp');
 perform public.finish_invitation_delivery_v1((queued->>'operation_id')::uuid,(claimed->>'claim_id')::uuid,'provider_accepted','fixture-provider');
 insert into links values(p_label,jsonb_build_object('id',queued->>'id','token',claimed->>'token','revision',1,'operation_id',queued->>'operation_id'));
 return queued;
end;$$;
create function pg_temp.rotate(p_label text,p_id uuid,p_revision integer) returns jsonb language plpgsql as $$
declare queued jsonb;claimed jsonb;
begin
 queued:=public.queue_invitation_delivery_v1('91000000-0000-4000-8000-000000000001','staging','gscihjjwhmvddrmcfpxp',gen_random_uuid(),null,null,p_id,p_revision,repeat('k',32));
 claimed:=public.claim_invitation_delivery_v1((queued->>'operation_id')::uuid,repeat('k',32),'staging','gscihjjwhmvddrmcfpxp');
 perform public.finish_invitation_delivery_v1((queued->>'operation_id')::uuid,(claimed->>'claim_id')::uuid,'provider_accepted','fixture-provider');
 insert into links values(p_label,jsonb_build_object('id',queued->>'id','token',claimed->>'token','revision',p_revision+1,'operation_id',queued->>'operation_id'));
 return queued;
end;$$;

set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
select pg_temp.error($q$select public.queue_invitation_delivery_v1('91000000-0000-4000-8000-000000000001','staging','gscihjjwhmvddrmcfpxp',gen_random_uuid(),'user10@example.test','staff',null,null,repeat('k',32))$q$,'42501','browser cannot queue an invitation');
select pg_temp.error($q$select public.owner_change_invitation_v1(gen_random_uuid(),1,'rotate')$q$,'42501','browser cannot rotate an invitation');
reset role;
select pg_temp.error($q$select public.queue_invitation_delivery_v1('91000000-0000-4000-8000-000000000001','staging','gscihjjwhmvddrmcfpxp',gen_random_uuid(),'user4@example.test','owner',null,null,repeat('k',32))$q$,'22023','Owner role cannot be invited');
select pg_temp.error($q$select pg_temp.issue('owner-email','user1@example.test','admin')$q$,'42501','protected Owner email rejected');
select pg_temp.assert((pg_temp.issue('staff',' User4@Example.Test ','staff'))->>'id' is not null,'normalized Staff invitation issued through service queue');
select pg_temp.assert((pg_temp.issue('admin','user5@example.test','admin'))->>'id' is not null,'Admin invitation issued through service queue');
select pg_temp.assert((pg_temp.issue('unverified','user6@example.test','staff'))->>'id' is not null,'unverified account invitation issued');
select pg_temp.assert((pg_temp.issue('expired','user7@example.test','staff'))->>'id' is not null,'expiring invitation issued');
select pg_temp.assert((pg_temp.issue('revoked','user8@example.test','staff'))->>'id' is not null,'revocable invitation issued');
select pg_temp.assert((pg_temp.issue('rotate','user9@example.test','admin'))->>'id' is not null,'rotatable invitation issued');
select pg_temp.error($q$select pg_temp.issue('duplicate','USER4@example.test','admin')$q$,'PT409','duplicate normalized pending invitation rejected');

set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
select pg_temp.assert(jsonb_array_length(public.owner_list_invitations_v1())=6,'Owner lists current invitations');
select pg_temp.error('select * from public.business_invitations','42501','private invitation table denied');
select pg_temp.error('select * from public.business_invitation_history','42501','private invitation audit denied');
select pg_temp.error('select public.invitation_contract_guard()','42501','private contract helper denied');
reset role;
select pg_temp.assert((select public.owner_change_invitation_v1((value->>'id')::uuid,1,'revoke')->>'state'='revoked' from links where label='revoked'),'Owner revokes invitation without a token');
select pg_temp.assert((pg_temp.rotate('rotated',(value->>'id')::uuid,1))->>'id' is not null,'service rotates invitation capability') from links where label='rotate';
set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
select pg_temp.error($q$select public.owner_change_invitation_v1((value->>'id')::uuid,2,'revoke') from links where label='revoked'$q$,'PT409','revocation cannot be resurrected');
select pg_temp.error($q$select public.owner_change_invitation_v1((value->>'id')::uuid,1,'revoke') from links where label='rotate'$q$,'PT409','stale revision rejected');
reset role;
update public.business_invitations set created_at=clock_timestamp()-interval '74 hours',expires_at=clock_timestamp()-interval '2 hours' where id=(select (value->>'id')::uuid from links where label='expired');
select pg_temp.assert((select bool_and(octet_length(token_digest)=32 and delivery_state='not_requested') from public.business_invitations),'digest-only tokens and no inert delivery column');
select pg_temp.assert((select bool_and(expires_at-created_at between interval '71 hours 59 minutes' and interval '72 hours 1 minute') from public.business_invitations),'72-hour validity');

set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000002',true);
select pg_temp.error($q$select public.queue_invitation_delivery_v1('91000000-0000-4000-8000-000000000002','staging','gscihjjwhmvddrmcfpxp',gen_random_uuid(),'user10@example.test','staff',null,null,repeat('k',32))$q$,'42501','Admin cannot queue invitations');
select pg_temp.error('select public.owner_list_invitations_v1()','42501','Admin cannot list invitations');
select pg_temp.error($q$select public.owner_change_invitation_v1((value->>'id')::uuid,1,'revoke') from links where label='staff'$q$,'42501','Admin cannot revoke');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000003',true);
select pg_temp.error($q$select public.queue_invitation_delivery_v1('91000000-0000-4000-8000-000000000003','staging','gscihjjwhmvddrmcfpxp',gen_random_uuid(),'user10@example.test','staff',null,null,repeat('k',32))$q$,'42501','Staff cannot queue invitations');
select pg_temp.error('select public.owner_list_invitations_v1()','42501','Staff cannot list');
select pg_temp.error($q$select public.owner_change_invitation_v1((value->>'id')::uuid,1,'revoke') from links where label='staff'$q$,'42501','Staff cannot revoke');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000010',true);
select pg_temp.error($q$select public.queue_invitation_delivery_v1('91000000-0000-4000-8000-000000000010','staging','gscihjjwhmvddrmcfpxp',gen_random_uuid(),'user10@example.test','admin',null,null,repeat('k',32))$q$,'42501','customer cannot queue invitations');
select pg_temp.error('select public.owner_list_invitations_v1()','42501','customer cannot list');
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='staff'$q$,'42501','email mismatch/account switching denied');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000006',true);
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='unverified'$q$,'42501','unconfirmed email denied');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000007',true);
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='expired'$q$,'42501','expired invitation denied');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000008',true);
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='revoked'$q$,'42501','revoked invitation denied');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000009',true);
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='rotate'$q$,'42501','old token invalid after rotation');
select pg_temp.assert((public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true)->>'state')='accepted','rotated token accepted') from links where label='rotated';
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000004',true);
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,repeat('a',64),true) from links where label='staff'$q$,'42501','tampered token denied');
select pg_temp.assert((public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',false)->>'state')='pending','inspection does not accept') from links where label='staff';
reset role;
select pg_temp.assert(not exists(select 1 from public.business_admins where user_id='91000000-0000-4000-8000-000000000004'),'inspection grants no membership');
set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000004',true);
select pg_temp.assert((public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true)->>'state')='accepted','new Staff acceptance') from links where label='staff';
select pg_temp.assert((public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true)->>'state')='accepted','same-user retry is idempotent') from links where label='staff';
select pg_temp.assert(public.business_access_v1()='staff','accepted Staff receives restricted role');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000005',true);
select pg_temp.assert((public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true)->>'state')='accepted','new Admin acceptance') from links where label='admin';
select pg_temp.assert(public.business_access_v1()='admin','accepted Admin operational role');
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='staff'$q$,'42501','different-user replay denied');

reset role;
update auth.users set email='user4@example.test' where id='91000000-0000-4000-8000-000000000010';
set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000010',true);
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='staff'$q$,'42501','same-email different-UID consumed replay denied');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
reset role;
select pg_temp.assert((pg_temp.issue('conflict','user2@example.test','staff'))->>'id' is not null,'conflicting-role invitation issued');
select pg_temp.assert((pg_temp.issue('same-role','user5@example.test','admin'))->>'id' is not null,'same-role invitation issued');
select pg_temp.assert(jsonb_array_length(public.owner_list_invitations_v1())=8,'Owner list shows current records');
set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000002',true);
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='conflict'$q$,'42501','conflicting existing Admin role denied');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000005',true);
select pg_temp.assert((public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true)->>'state')='accepted','same-role permanent member accepted') from links where label='same-role';
reset role;
select pg_temp.assert((select count(*)=1 from public.business_admins where user_id='91000000-0000-4000-8000-000000000005'),'existing same-role acceptance does not duplicate membership');
select pg_temp.assert((select state='pending' from public.business_invitations where id=(select (value->>'id')::uuid from links where label='conflict')),'failed conflict acceptance is atomic');
select pg_temp.assert((select state='expired' from public.business_invitations where id=(select (value->>'id')::uuid from links where label='expired')) and exists(select 1 from public.business_invitation_history where event='expired'),'Owner read materializes audited expiry');

-- Tester duration/classification cannot be cleared by invitation acceptance.
with sampled as(select clock_timestamp() t) insert into public.business_admins(user_id,active,reason,access_kind,activated_at,expires_at) select '91000000-0000-4000-8000-000000000007',false,'Isolated tester','tester',t,t+interval '168 hours' from sampled;
insert into public.business_roles(user_id,role,revision) values('91000000-0000-4000-8000-000000000007','admin',1);
-- An inactive membership with no role map must not be silently classified.
insert into public.business_admins(user_id,active,reason) values('91000000-0000-4000-8000-000000000008',false,'Isolated missing role');
select pg_temp.assert((pg_temp.issue('tester','user7@example.test','admin'))->>'id' is not null,'tester invitation issued');
select pg_temp.assert((pg_temp.issue('missing-role','user8@example.test','staff'))->>'id' is not null,'missing-role invitation issued');
set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000007',true);
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='tester'$q$,'42501','invitation cannot convert tester to permanent membership');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000008',true);
select pg_temp.error($q$select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='missing-role'$q$,'42501','missing role map cannot be silently created');
reset role;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
select public.admin_revoke_membership('91000000-0000-4000-8000-000000000004',(select updated_at from public.business_admins where user_id='91000000-0000-4000-8000-000000000004'),'Fixture revocation');
set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000004',true);
select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='staff';
select pg_temp.error('select public.business_access_v1()','42501','accepted retry does not undo membership revocation');
reset role;
select pg_temp.assert((select count(*)=1 from public.business_invitation_history where event='accepted' and invitation_id=(select (value->>'id')::uuid from links where label='staff')),'single acceptance audit');
select pg_temp.assert((pg_temp.issue('new-grant','user4@example.test','staff'))->>'id' is not null,'fresh same-role invitation issued');
set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000004',true);
select public.recipient_invitation_v1((value->>'id')::uuid,value->>'token',true) from links where label='new-grant';
select pg_temp.assert(public.business_access_v1()='staff','fresh Owner invitation explicitly reactivates same-role revoked member');
reset role;
select pg_temp.error('update public.business_invitation_history set event=''revoked''','23514','append-only audit');
set constraints all immediate;
set local role anon;
select pg_temp.error('select public.owner_list_invitations_v1()','42501','anonymous management denied');
select pg_temp.error('select public.recipient_invitation_v1(null,null,true)','42501','anonymous acceptance denied');
reset role;
rollback;

-- Default inactive contract never inherits legacy authority.
begin;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
do $$begin
 begin perform public.owner_list_invitations_v1();raise exception 'FAIL disabled management';exception when insufficient_privilege then null;end;
 begin perform public.recipient_invitation_v1(null,null,true);raise exception 'FAIL disabled acceptance';exception when insufficient_privilege then null;end;
end;$$;
select 'PASS: disabled contract management and acceptance fail closed';
rollback;
