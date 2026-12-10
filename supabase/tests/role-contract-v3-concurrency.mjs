// Synthetic local database only. No network, hosted JWT or application data.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
const container=process.argv[2];assert.match(container,/^lume-foundation-sql-check(?:-[a-f0-9]{12})?$/);
const info=JSON.parse(execFileSync('docker',['inspect',container],{encoding:'utf8'}))[0];
assert.equal(info.HostConfig.NetworkMode,'none');assert.equal(info.HostConfig.AutoRemove,true);
const template=process.argv[3]??'postgres';assert.ok(['postgres','role01_validation'].includes(template));
const db='lume_role01_race',ids=[1,2,3].map(n=>`83000000-0000-4000-8000-${String(n).padStart(12,'0')}`);
const sql=s=>execFileSync('docker',['exec','-i',container,'psql','-X','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1','-At'],{input:s,encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:30000});
function connection(s){const proc=spawn('docker',['exec','-i',container,'psql','-X','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1','-At']);let output='',error='';const done=new Promise((resolve,reject)=>{proc.on('error',reject);proc.stdout.on('data',v=>output+=v);proc.stderr.on('data',v=>error+=v);proc.on('close',code=>resolve({code,output,error}));});if(s)proc.stdin.end(s);return {proc,done,output:()=>output};}
async function barrier(statement){const c=connection();c.proc.stdin.write(`begin;${statement}select 'READY';\n`);for(let i=0;i<100;i++){if(c.output().includes('READY'))return c;await new Promise(r=>setTimeout(r,50));}c.proc.kill();throw Error('Barrier timeout');}
async function waitLocks(count,app){for(let i=0;i<80;i++){if(Number(sql(`select count(*) from pg_stat_activity where datname='${db}' and wait_event_type='Lock' ${app?`and application_name='${app}'`:''};`).trim())===count)return;await new Promise(r=>setTimeout(r,50));}throw Error('Expected real lock wait absent');}
const mapping=()=>sql(`select jsonb_agg(jsonb_build_object('user_id',a.user_id,'expected_updated_at',a.updated_at,'expected_revision',coalesce(r.revision,0),'active',true,'role',case when a.user_id='${ids[0]}' then 'owner' else 'admin' end,'access_kind',case when a.user_id='${ids[2]}' then 'tester' else 'permanent' end) order by a.user_id) from public.business_admins a left join public.business_roles r using(user_id);`).trim();
let created=false,held;
try{
 execFileSync('docker',['exec',container,'createdb','-U','postgres','--maintenance-db=template1','-T',template,db],{stdio:'pipe'});created=true;
 sql(`insert into auth.users(id) values${ids.map(id=>`('${id}')`).join(',')};${ids.map(id=>`select public.set_business_admin('${id}',true,'Synthetic concurrency');`).join('')}select public.prepare_business_role_contract_v3('staging','gscihjjwhmvddrmcfpxp','${ids[0]}','83000000-1111-4000-8000-000000000001','Synthetic verified Owner');`);
 const stale=mapping();held=await barrier("select pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));");
 const cut=connection(`set statement_timeout='20s';set role service_role;select public.activate_business_role_contract_v3('${stale}',false,'83000000-2222-4000-8000-000000000001','Synthetic mapping','Fixture');`);
 await waitLocks(1);held.proc.stdin.end(`update public.business_admins set updated_at=clock_timestamp() where user_id='${ids[1]}';commit;\n`);await held.done;held=undefined;
 const rejected=await cut.done;assert.notEqual(rejected.code,0);assert.match(rejected.error,/MEMBERSHIP_CHANGED/);assert.equal(sql('select enabled from public.business_role_control;').trim(),'f');assert.equal(sql('select count(*) from public.business_roles;').trim(),'0');
 console.log('PASS: queued cutover rejects changed membership with no partial activation');
 const fresh=mapping();sql(`set role service_role;select public.activate_business_role_contract_v3('${fresh}',false,'83000000-2222-4000-8000-000000000002','Synthetic mapping','Fixture');`);
 held=await barrier("select pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));");
 const edit=op=>`begin;set local statement_timeout='20s';set local role authenticated;select set_config('request.jwt.claim.sub','${ids[0]}',true);select public.admin_set_business_role_v1('${ids[1]}','staff',1,'Synthetic edit','${op}');commit;`;
 const edits=[connection(edit('83000000-3333-4000-8000-000000000001')),connection(edit('83000000-3333-4000-8000-000000000002'))];await waitLocks(2);held.proc.stdin.end('commit;\n');await held.done;held=undefined;
 const results=await Promise.all(edits.map(c=>c.done));assert.equal(results.filter(r=>r.code===0).length,1);assert.match(results.find(r=>r.code!==0).error,/ROLE_CHANGED/);assert.equal(sql("select count(*) from public.business_roles where role='owner';").trim(),'1');
 console.log('PASS: concurrent Owner role changes commit once and retain protected Owner');
 // Hold only the assignment lock to prove expiry is checked AFTER that wait.
 sql(`with deadline as(select clock_timestamp()+interval '10 seconds' t) update public.business_admins set activated_at=t-interval '168 hours',expires_at=t from deadline where user_id='${ids[2]}';`);
 held=await barrier(`select role from public.business_roles where user_id='${ids[2]}' for update;`);
 const expiry=connection(`begin;set local application_name='role01_expiry';set local statement_timeout='25s';set local role authenticated;select set_config('request.jwt.claim.sub','${ids[2]}',true);select set_config('request.jwt.claims','{"iss":"https://gscihjjwhmvddrmcfpxp.supabase.co/auth/v1"}',true);select public.business_access_v1();commit;`);
 await waitLocks(1,'role01_expiry');let crossed=false;for(let i=0;i<60;i++){if(sql(`select clock_timestamp()>=expires_at from public.business_admins where user_id='${ids[2]}';`).trim()==='t'){crossed=true;break;}await new Promise(r=>setTimeout(r,200));}
 assert.equal(crossed,true);held.proc.stdin.end('commit;\n');await held.done;held=undefined;const denied=await expiry.done;assert.notEqual(denied.code,0);assert.match(denied.error,/BUSINESS_ACCESS_REQUIRED/);
 console.log('PASS: assignment-lock wait cannot extend expired tester authorization');
}finally{if(held){held.proc.stdin.end('rollback;\n');await held.done;}if(created)execFileSync('docker',['exec',container,'dropdb','-U','postgres','--force','--maintenance-db=template1',db],{stdio:'pipe'});}
