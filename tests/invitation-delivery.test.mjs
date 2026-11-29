import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {invitationMessage,sendInvitation} from '../supabase/functions/_shared/invitationEmail.ts';
import {invitationDeliveryHandler} from '../supabase/functions/_shared/invitationDeliveryHandler.ts';
import {dispatchInvitationQueue} from '../supabase/functions/_shared/invitationDispatcher.ts';
const id='93000000-0000-4000-8000-000000000001';
const operation='94000000-0000-4000-8000-000000000001';
const mail={id,token:'a'.repeat(64),email:'recipient@example.test',role:'admin',expires_at:new Date(Date.now()+86400000).toISOString(),claim_id:id};
const config={enabled:true,url:'http://localhost:54321',anonKey:'fixture-public',serviceKey:'fixture-service',encryptionKey:'k'.repeat(32),environment:'local',project:'isolated-local',origin:'http://localhost:5173',apiKey:'fixture-provider',sender:'Lumé House <sender@example.test>'};
test('template keeps fragment link, explicit verified recipient acceptance and expiry',()=>{
 const rendered=invitationMessage(mail,config.origin);
 assert.match(rendered.text,/72 hours/);assert.match(rendered.text,/verified email/);assert.match(rendered.text,/explicitly accept/);assert.match(rendered.text,/ignore this email/);
 assert.match(rendered.html,new RegExp(`/invitation#invite=${id}\\.${mail.token}`));assert.doesNotMatch(rendered.html,/tracking|redirect|\?invite/);
 assert.throws(()=>invitationMessage(mail,'https://evil.invalid/path'));assert.throws(()=>invitationMessage({...mail,role:'owner'},config.origin));
});
for(const [label,response,state] of [
 ['accepted',()=>new Response(JSON.stringify({id:'fake-provider-id'})), 'provider_accepted'],
 ['rejected',()=>new Response('private provider diagnostic',{status:422}),'failed'],
 ['rate limited',()=>new Response('',{status:429}),'failed'],
 ['server error',()=>new Response('',{status:500}),'unknown'],
 ['conflict',()=>new Response('',{status:409}),'unknown'],
 ['invalid success',()=>new Response('{}'),'unknown'],
 ['timeout',()=>{throw new Error('token-bearing transport failure');},'unknown'],
])test(`fake provider ${label} produces honest ${state}`,async()=>{
 const requests=[];const fake=async(url,init)=>{requests.push({url,init});return response();};
 const result=await sendInvitation(config.apiKey,config.sender,operation,mail,config.origin,fake);
 assert.equal(result.state,state);assert.equal(requests.length,1);
 assert.equal(requests[0].init.headers['Idempotency-Key'],`lume-invitation-v1-${operation}`);
 assert.doesNotMatch(JSON.stringify(result),/token-bearing|private provider|aaaaaaaa/);
 assert.equal(JSON.parse(requests[0].init.body).to[0],mail.email);
});
function fixture(options={}){
 const calls=[];let sends=0;
 const factory=(_url,key)=>({auth:{getUser:async token=>{calls.push(['getUser',token]);return {data:{user:options.invalidJwt?null:{id:'verified-owner'}},error:null};}},rpc:async(name,args)=>{
  calls.push([name,args,key]);
  if(name==='owner_invitation_delivery_v1')return {data:[],error:options.denied?{code:'42501'}:null};
  assert.equal(key,config.serviceKey);
  if(name==='queue_invitation_delivery_v1')return {data:{id,operation_id:operation,delivery_state:options.prior??'queued',token:'must-never-project'},error:options.queueError?{code:options.queueError}:null};
  if(name==='claim_invitation_delivery_v1')return {data:options.noClaim?null:mail,error:options.claimLost?{message:mail.token}:null};
  if(name==='prepare_invitation_dispatch_v1')return {data:!options.revoked,error:null};
  if(name==='invitation_delivery_status_v1')return {data:{id,operation_id:operation,delivery_state:options.current??options.prior??'queued'},error:options.statusLost?{message:mail.token}:null};
  if(name==='finish_invitation_delivery_v1')return {data:!options.finishLost,error:null};
  throw new Error('Unexpected RPC');
 }});
 const provider=async()=>{sends++;if(options.providerThrow)throw new Error(mail.token);return {state:options.outcome??'provider_accepted',provider:'fake-id'};};
 return {handler:invitationDeliveryHandler({...config,...options.config},factory,provider),calls,sends:()=>sends};
}
function request(body={operation_id:operation,email:mail.email,role:'admin'},headers={}){return new Request('http://localhost:54321/functions/v1/invitation-delivery',{method:'POST',headers:{Authorization:'Bearer fixture-jwt',Origin:config.origin,...headers},body:JSON.stringify(body)});}
test('verified actor only, server-only credentials and safe receipt projection',async()=>{
 const f=fixture();const response=await f.handler(request());assert.equal(response.status,200);const data=await response.json();
 assert.deepEqual(data,{id,operation_id:operation,delivery_state:'provider_accepted'});
 const queue=f.calls.find(([name])=>name==='queue_invitation_delivery_v1');assert.equal(queue[1].p_actor,'verified-owner');assert.equal(queue[1].p_environment,'local');assert.equal(queue[1].p_key,config.encryptionKey);assert.equal(f.sends(),1);
 assert.doesNotMatch(JSON.stringify(data),/token|fixture|verified-owner|@/);
});
test('anonymous, invalid JWT and denied Owner never cross service boundary',async()=>{
 for(const options of [{invalidJwt:true},{denied:true}]){const f=fixture(options);assert.ok([401,403].includes((await f.handler(request())).status));assert.ok(!f.calls.some(([n])=>n==='queue_invitation_delivery_v1'));assert.equal(f.sends(),0);}
 const f=fixture();assert.equal((await f.handler(request(undefined,{Authorization:''}))).status,401);assert.equal(f.calls.length,0);
});
test('forged authority, malformed email/role and oversized payloads rejected',async()=>{
 for(const body of [{operation_id:operation,email:mail.email,role:'admin',actor_id:'forged-owner'},{operation_id:operation,email:'bad',role:'admin'},{operation_id:operation,email:mail.email,role:'owner'},{operation_id:operation,id,revision:0},{operation_id:operation,email:'x'.repeat(2200),role:'admin'}]){const f=fixture();assert.equal((await f.handler(request(body))).status,400);assert.equal(f.sends(),0);}
});
test('resend uses revision and no browser token; stale rotation remains conflict',async()=>{
 const f=fixture({queueError:'PT409'});assert.equal((await f.handler(request({operation_id:operation,id,revision:2}))).status,409);assert.equal(f.sends(),0);
 const queue=f.calls.find(([name])=>name==='queue_invitation_delivery_v1');assert.equal(queue[1].p_id,id);assert.equal(queue[1].p_revision,2);assert.equal(queue[1].p_email,null);
});
test('repeated successful or unknown operation never calls provider again without claim',async()=>{
 for(const prior of ['provider_accepted','unknown','in_progress','cancelled']){const f=fixture({prior,noClaim:true});const response=await f.handler(request());assert.equal((await response.json()).delivery_state,prior);assert.equal(f.sends(),0);}
});
test('lost finish and thrown provider remain unknown without leaking error',async()=>{
 for(const options of [{finishLost:true},{providerThrow:true}]){const f=fixture(options);const response=await f.handler(request());const data=await response.json();assert.equal(data.delivery_state,'unknown');assert.doesNotMatch(JSON.stringify(data),new RegExp(mail.token));}
});
test('lost claim response is unknown and never dispatches or leaks the token',async()=>{
 const f=fixture({claimLost:true});const response=await f.handler(request());
 const data=await response.json();assert.equal(data.delivery_state,'unknown');assert.equal(f.sends(),0);
 assert.doesNotMatch(JSON.stringify(data),new RegExp(mail.token));
 assert.ok(!f.calls.some(([name])=>name==='finish_invitation_delivery_v1'));
});
test('empty claim reconciles authoritative state instead of the stale queued receipt',async()=>{
 for(const current of ['unknown','cancelled']){const f=fixture({noClaim:true,current});const data=await (await f.handler(request())).json();assert.equal(data.delivery_state,current);assert.equal(f.sends(),0);}
 const f=fixture({noClaim:true,statusLost:true});assert.equal((await (await f.handler(request())).json()).delivery_state,'unknown');assert.equal(f.sends(),0);
});
test('explicit operation status request never queues, claims or sends',async()=>{
 const f=fixture({current:'unknown'});const response=await f.handler(request({action:'status',operation_id:operation}));assert.equal(response.status,200);assert.equal((await response.json()).delivery_state,'unknown');assert.equal(f.sends(),0);assert.ok(!f.calls.some(([name])=>['queue_invitation_delivery_v1','claim_invitation_delivery_v1'].includes(name)));
});
test('revocation between claim and provider prevents provider submission',async()=>{
 const f=fixture({revoked:true,current:'unknown'});assert.equal((await (await f.handler(request())).json()).delivery_state,'unknown');assert.equal(f.sends(),0);
});
test('hard-disabled runtime and configuration fail closed without Auth/provider calls',async()=>{
 for(const extra of [{enabled:false},{url:'https://other.supabase.co'},{encryptionKey:''}]){const f=fixture({config:extra});assert.equal((await f.handler(request())).status,503);assert.equal(f.calls.length,0);assert.equal(f.sends(),0);}
 const entry=readFileSync(new URL('../supabase/functions/invitation-delivery/index.ts',import.meta.url),'utf8');assert.match(entry,/enabled:false/);assert.doesNotMatch(entry,/Deno.env/);
 const stanza=readFileSync(new URL('../supabase/config.toml',import.meta.url),'utf8').split('[functions.invitation-delivery]')[1]?.split(/\r?\n\[/)[0];
 assert.match(stanza??'',/^enabled\s*=\s*false\s*$/m);
 let served;let activity=0;const previousFetch=globalThis.fetch;
 try{
  globalThis.fetch=async()=>{activity++;throw new Error('Disabled delivery must not reach the network');};
  // Evaluate the unchanged entrypoint with serve interception, not a Deno run.
  new Function('Deno','invitationDeliveryHandler',entry.replace(/^import .*;\r?\n/m,''))(
   {serve:handler=>{served=handler;}},
   settings=>invitationDeliveryHandler(settings,()=>{activity++;throw new Error('Disabled delivery must not create an Auth/RPC client');},async()=>{activity++;throw new Error('Disabled delivery must not invoke a provider');})
  );
  const result=await served(new Request('http://localhost/functions/v1/invitation-delivery',{method:'POST'}));
  assert.equal(result.status,503);assert.equal(activity,0);
 }finally{globalThis.fetch=previousFetch;}
});
test('origin/method restrictions and no-store receipts',async()=>{
 const f=fixture();assert.equal((await f.handler(request(undefined,{Origin:'https://evil.invalid'}))).status,403);
 assert.equal((await f.handler(new Request('http://localhost/'))).status,405);
 const response=await f.handler(request());assert.equal(response.headers.get('Cache-Control'),'no-store');assert.equal(response.headers.get('Access-Control-Allow-Origin'),config.origin);
});
test('bounded worker uses versioned keys and processes only authoritative queued work',async()=>{
 let sends=0;const calls=[];
 const client={rpc:async(name,args)=>{calls.push([name,args]);
  if(name==='pending_invitation_delivery_v1')return {data:[{operation_id:operation,key_version:'v2'},{operation_id:id,key_version:'retired'}],error:null};
  if(name==='invitation_delivery_status_v1')return {data:{id,operation_id:operation,delivery_state:'queued'},error:null};
  if(name==='claim_invitation_delivery_v1')return {data:mail,error:null};
  if(name==='prepare_invitation_dispatch_v1'||name==='finish_invitation_delivery_v1')return {data:true,error:null};
  throw new Error('Unexpected RPC');
 }};
 const result=await dispatchInvitationQueue(client,config,{v2:'z'.repeat(32)},async()=>{sends++;return {state:'provider_accepted',provider:'fake-id'};});
 assert.deepEqual(result,{examined:2,processed:1,unavailableKeys:1});assert.equal(sends,1);
 assert.equal(calls[0][1].p_limit,10);assert.equal(calls.find(([n])=>n==='claim_invitation_delivery_v1')[1].p_key_version,'v2');
 assert.doesNotMatch(JSON.stringify(result),/token|recipient|zzzz/);
});
test('worker rejects oversized inventory and never submits reconciled nonqueued work',async()=>{
 await assert.rejects(dispatchInvitationQueue({rpc:async()=>({data:Array(11).fill({}),error:null})},config,{}),/QUEUE_UNAVAILABLE/);
 for(const state of ['unknown','failed','in_progress','cancelled','provider_accepted']){
  let sends=0;const client={rpc:async name=>({data:name==='pending_invitation_delivery_v1'?[{operation_id:operation,key_version:'v1'}]:{id,operation_id:operation,delivery_state:state},error:null})};
  const result=await dispatchInvitationQueue(client,config,{v1:config.encryptionKey},async()=>{sends++;return {state:'unknown',provider:null};});assert.equal(result.processed,0);assert.equal(sends,0);
 }
});
