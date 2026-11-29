// Synthetic local database only. No hosted connection, provider or real user.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
const container=process.argv[2];
assert.match(container,/^lume-foundation-sql-check(?:-[a-f0-9]{12})?$/);
const info=JSON.parse(execFileSync('docker',['inspect',container],{encoding:'utf8'}))[0];
assert.equal(info.HostConfig.NetworkMode,'none');
assert.equal(info.HostConfig.AutoRemove,true);
const db='lume_invitation_race';
const setup=readFileSync(new URL('./invitations-setup.sql',import.meta.url),'utf8').replace(/^\uFEFF/,'');
const redact=value=>String(value).replace(/[a-f0-9]{64}/gi,'[redacted]');
function sql(s){
  try{return execFileSync('docker',['exec','-i',container,'psql','-X','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1','-At'],{input:s,encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:60000,maxBuffer:16*1024*1024});}
  catch(error){error.message=redact(error.message);error.stderr=redact(error.stderr);throw new Error('Local invitation SQL failed: '+String(error.stderr).split('\n')[0],{cause:error});}
}
function connection(s){
  const proc=spawn('docker',['exec','-i',container,'psql','-X','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1','-At']);
  let out='',err='';
  const done=new Promise((resolve,reject)=>{proc.on('error',reject);proc.stdout.on('data',v=>out+=v);proc.stderr.on('data',v=>err+=v);proc.on('close',code=>resolve({code,out,error:redact(err)}));});
  if(s)proc.stdin.end(s);
  return {proc,done,output:()=>out};
}
async function barrier(statement){
  const c=connection();
  c.proc.stdin.write(`begin;${statement}select 'READY';\n`);
  for(let n=0;n<100;n++){if(c.output().includes('READY'))return c;await new Promise(r=>setTimeout(r,50));}
  c.proc.kill();throw Error('Invitation barrier timeout');
}
async function waitLocks(count){
  for(let n=0;n<100;n++){if(Number(sql(`select count(*) from pg_stat_activity where datname='${db}' and wait_event_type='Lock';`).trim())>=count)return;await new Promise(r=>setTimeout(r,50));}
  throw Error('Expected invitation lock wait absent');
}
const owner='91000000-0000-4000-8000-000000000001';
const uid=n=>`91000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const op=n=>`94000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const actor=n=>`set role authenticated;select set_config('request.jwt.claim.sub','${uid(n)}',false);`;
const queue=(n,email,id=null,revision=null)=>`set role service_role;select public.queue_invitation_delivery_v1('${owner}','staging','gscihjjwhmvddrmcfpxp','${op(n)}',${email?`'${email}'`:'null'},${id?'null':"'staff'"},${id?`'${id}'`:'null'},${revision??'null'},repeat('k',32));`;
const claim=n=>`set role service_role;select public.claim_invitation_delivery_v1('${op(n)}',repeat('k',32),'staging','gscihjjwhmvddrmcfpxp');`;
const parse=out=>{const value=out.split('\n').filter(line=>line.trim()&&line.trim()!=='SET').at(-1);return value?JSON.parse(value):null;};
const get=n=>parse(sql(`select jsonb_build_object('state',state,'attempts',attempts,'purged',ciphertext is null) from public.invitation_delivery_jobs where operation_id='${op(n)}';`));
const finish=(n,claimId,state)=>sql(`set role service_role;select public.finish_invitation_delivery_v1('${op(n)}','${claimId}','${state}',${state==='provider_accepted'?"'fake-id'":'null'});`);
const cancel=id=>`begin;${actor(1)}select public.owner_change_invitation_v1('${id}',1,'revoke');commit;`;
async function race(statements,check){
  const held=connection();let contenders=[];
  try{
    held.proc.stdin.write("begin;select pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));select 'READY';\n");
    for(let n=0;n<100&&!held.output().includes('READY');n++)await new Promise(r=>setTimeout(r,50));
    assert.ok(held.output().includes('READY'),'barrier acquired');
    contenders=statements.map(s=>connection(`set statement_timeout='10s';${s}`));
    await waitLocks(statements.length);
    held.proc.stdin.end('commit;\n');await held.done;
    await check(await Promise.all(contenders.map(c=>c.done)));
  }finally{
    if(!held.proc.stdin.writableEnded)held.proc.stdin.end('rollback;\n');
    await held.done;
    await Promise.all(contenders.map(c=>c.done));
  }
}
let created=false,held;
try{
  execFileSync('docker',['exec',container,'createdb','-U','postgres','--maintenance-db=template1','-T','postgres',db],{stdio:'pipe'});
  created=true;
  sql(setup);
  await race([queue(1,'race-one@example.test'),queue(1,'race-one@example.test')],results=>{
    assert.ok(results.every(r=>r.code===0));
    assert.ok(JSON.stringify(parse(results[0].out))===JSON.stringify(parse(results[1].out)),'same-operation receipts match');
  });
  console.log('PASS: concurrent same-operation issuance commits one invitation and receipt');
  const id=parse(sql(queue(1,'race-one@example.test'))).id;
  await race([queue(2,'race-two@example.test'),queue(3,'race-two@example.test')],results=>{
    assert.equal(results.filter(r=>r.code===0).length,1);
    assert.match(results.find(r=>r.code!==0).error,/INVITATION_CONFLICT/);
  });
  console.log('PASS: duplicate Owner issuance with different operations conflicts atomically');
  await race([claim(1),claim(1)],results=>{
    assert.ok(results.every(r=>r.code===0));
    assert.equal(results.filter(r=>r.out.includes('claim_id')).length,1);
  });
  assert.equal(get(1).attempts,1);
  console.log('PASS: concurrent claims grant exactly one local provider lease');
  await race([queue(4,null,id,1),claim(1)],results=>{
    assert.notEqual(results[0].code,0);
    assert.match(results[0].error,/DELIVERY_REVIEW_REQUIRED/);
    assert.equal(results[1].code,0);
  });
  console.log('PASS: rotation during in-progress delivery fails closed');
  const pending=parse(sql(queue(5,'race-pending@example.test')));
  await race([queue(6,null,pending.id,1),claim(5)],results=>{
    assert.equal(results[1].code,0);
    if(results[0].code!==0)assert.match(results[0].error,/DELIVERY_REVIEW_REQUIRED/);
    else{assert.equal(get(5).state,'cancelled');assert.ok(!results[1].out.includes('claim_id'));}
  });
  console.log('PASS: pending rotation versus dispatch preserves token-version serialization');
  const revoked=parse(sql(queue(7,'race-revoke@example.test')));
  await race([cancel(revoked.id),claim(7)],results=>{assert.ok(results.every(r=>r.code===0));});
  assert.ok(['cancelled','unknown'].includes(get(7).state));assert.ok(get(7).purged);
  assert.equal(sql(`select state from public.business_invitations where id='${revoked.id}';`).trim(),'revoked');
  console.log('PASS: concurrent cancellation and dispatch invalidate link and retain uncertainty');
  const expired=parse(sql(queue(8,'race-expired@example.test')));
  sql(`update public.business_invitations set created_at=clock_timestamp()-interval '73 hours',expires_at=clock_timestamp()-interval '1 second' where id='${expired.id}';`);
  assert.equal(parse(sql(claim(8))),null);assert.equal(get(8).state,'cancelled');
  console.log('PASS: expired invitation cannot acquire provider dispatch claim');
  sql(queue(9,'race-abandoned@example.test'));
  const lost=parse(sql(claim(9)));
  sql(`update public.invitation_delivery_jobs set claimed_at=clock_timestamp()-interval '2 minutes' where operation_id='${op(9)}';`);
  assert.equal(parse(sql(claim(9))),null);assert.equal(get(9).state,'unknown');
  assert.equal(finish(9,lost.claim_id,'provider_accepted').trim().split('\n').at(-1),'f');
  assert.equal(parse(sql(claim(9))),null);
  console.log('PASS: lost claim lease expires to unknown and late completion cannot resend');
  sql(queue(10,'race-unknown@example.test'));
  const uncertain=parse(sql(claim(10)));
  finish(10,uncertain.claim_id,'unknown');
  assert.equal(parse(sql(claim(10))),null);assert.ok(get(10).purged);
  console.log('PASS: unknown provider outcome purges capability and forbids automatic retry');
  sql(queue(11,'race-retry@example.test'));
  let token;
  for(let n=0;n<3;n++){
    const c=parse(sql(claim(11)));
    if(token)assert.ok(c.token===token,'retry capability remains identical');
    token=c.token;
    finish(11,c.claim_id,'failed');
  }
  assert.deepEqual(get(11),{state:'failed',attempts:3,purged:true});
  assert.equal(parse(sql(claim(11))),null);
  console.log('PASS: definite rejection retries exhaust at three with stable capability');
  sql(queue(12,'race-late-finish@example.test'));
  const late=parse(sql(claim(12)));
  sql(`update public.invitation_delivery_jobs set claimed_at=clock_timestamp()-interval '2 minutes' where operation_id='${op(12)}';`);
  assert.equal(finish(12,late.claim_id,'provider_accepted').trim().split('\n').at(-1),'f');
  assert.equal(get(12).state,'unknown');
  console.log('PASS: expired lease rejects completion without requiring a prior status read');
  parse(sql(queue(13,'race-deadline@example.test')));
  const beforeExpiry=parse(sql(claim(13)));
  sql(`update public.business_invitations set created_at=clock_timestamp()-interval '73 hours',expires_at=clock_timestamp()-interval '1 second' where email='race-deadline@example.test';`);
  assert.equal(sql(`set role service_role;select public.prepare_invitation_dispatch_v1('${op(13)}','${beforeExpiry.claim_id}','staging','gscihjjwhmvddrmcfpxp');`).trim().split('\n').at(-1),'f');
  assert.equal(get(13).state,'unknown');assert.ok(get(13).purged);
  console.log('PASS: expiry after claim fails the final pre-provider dispatch check');

  sql(`update auth.users set email='race-accept@example.test' where id='${uid(4)}';`);
  const issued=parse(sql(queue(99,'race-accept@example.test')));
  const accepted=parse(sql(claim(99)));
  assert.ok(accepted?.token);
  const accept=n=>`begin;${actor(n)}select public.recipient_invitation_v1('${issued.id}','${accepted.token}',true);commit;`;
  held=await barrier("select pg_advisory_xact_lock(hashtextextended('business-admin-memberships',0));");
  const contenders=[connection(`set statement_timeout='10s';${accept(4)}`),connection(`set statement_timeout='10s';${accept(4)}`),connection(`set statement_timeout='10s';${accept(10)}`)];
  await waitLocks(3);
  held.proc.stdin.end('commit;\n');await held.done;held=undefined;
  const results=await Promise.all(contenders.map(c=>c.done));
  assert.equal(results[0].code,0,results[0].error);assert.equal(results[1].code,0,results[1].error);assert.notEqual(results[2].code,0);
  assert.match(results[2].error,/INVITATION_UNAVAILABLE/);
  assert.equal(sql(`select count(*) from public.business_invitation_history where invitation_id='${issued.id}' and event='accepted';`).trim(),'1');
  assert.equal(sql(`select count(*) from public.business_roles where user_id='${uid(4)}';`).trim(),'1');
  console.log('PASS: real concurrent same-user acceptance commits once; different-user replay rejected');

  const missing=sql(`begin;alter table public.business_owner_identity disable trigger business_owner_identity_immutable;delete from public.business_owner_identity;${actor(1)}do $$begin begin perform public.owner_list_invitations_v1();raise exception 'FAIL';exception when insufficient_privilege then null;end;begin perform public.recipient_invitation_v1('${issued.id}','${accepted.token}',true);raise exception 'FAIL';exception when insufficient_privilege then null;end;end;$$;rollback;select 'PASS: missing Owner management and acceptance fail closed';`);
  console.log(missing.trim().split('\n').at(-1));
  for(const [table,trigger] of [['business_role_environment','business_role_environment_immutable'],['business_role_contract_events','business_role_contract_events_immutable']]){
    sql(`begin;alter table public.${table} disable trigger ${trigger};delete from public.${table};${actor(1)}do $$begin begin perform public.owner_list_invitations_v1();raise exception 'FAIL';exception when insufficient_privilege then null;end;begin perform public.recipient_invitation_v1('${issued.id}','${accepted.token}',true);raise exception 'FAIL';exception when insufficient_privilege then null;end;end;$$;rollback;`);
    console.log(`PASS: missing ${table} fails closed for management and acceptance`);
  }
  assert.equal(sql("select count(*) from public.business_roles where role='owner';").trim(),'1');
  assert.equal(sql('select user_id from public.business_owner_identity;').trim(),owner);
  console.log('PASS: concurrent delivery preserves protected Owner and single issuance audit');
}finally{
  if(held){held.proc.stdin.end('rollback;\n');await held.done;}
  if(created)execFileSync('docker',['exec',container,'dropdb','-U','postgres','--force','--maintenance-db=template1',db],{stdio:'pipe'});
}
