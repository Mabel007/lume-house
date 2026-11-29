import assert from 'node:assert/strict';
import {test,before,after,afterEach} from 'node:test';
import {readFileSync} from 'node:fs';
import React,{act} from 'react';
import {JSDOM} from 'jsdom';
import {createServer} from './helpers/vite.mjs';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
const dom=new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',{url:'http://localhost/invitation'});
const {window}=dom;const {document}=window;
for(const name of ['window','document','Element','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','MutationObserver','FormData'])Object.defineProperty(globalThis,name,{configurable:true,value:dom.window[name]});
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {createRoot}=await import('react-dom/client');
const host=document.getElementById('root');let server,root,AuthContext,InvitationPage,InvitationManager,linkModule;
const id='92000000-0000-4000-8000-000000000001',raw='a'.repeat(64),date='2026-10-17T12:00:00Z';
const pending={id,role:'staff',state:'pending',expires_at:date},accepted={id,role:'staff',state:'accepted',accepted_at:'2026-10-14T12:00:00Z'};
const invitation={id,email:'intended@example.test',role:'staff',state:'pending',revision:1,expires_at:date,created_at:'2026-10-14T12:00:00Z'};
const auth=(uid='recipient',bearer='session-a')=>({session:uid?{user:{id:uid,email:`${uid}@example.test`},access_token:bearer}:null,loading:false,error:null,signIn:async()=>{},signOut:async()=>({ok:true}),signOutController:{run:async()=>({ok:true})},sessionGeneration:0});
before(async()=>{
 server=await createServer({root:process.cwd(),configFile:false,envDir:false,server:{middlewareMode:true,hmr:false},plugins:[{name:'isolated-invitation-client',enforce:'pre',load(path){if(path.replaceAll('\\','/').endsWith('/src/lib/supabase/client.ts'))return 'export function getSupabaseClient(){return globalThis.__invitationClient;}';}}]});
 ({AuthContext}=await server.ssrLoadModule('/src/features/auth/AuthContext.ts'));({InvitationPage}=await server.ssrLoadModule('/src/features/invitations/InvitationPage.tsx'));({InvitationManager}=await server.ssrLoadModule('/src/features/admin/InvitationManager.tsx'));linkModule=await server.ssrLoadModule('/src/features/invitations/invitationLink.ts');
});
afterEach(async()=>{if(root)await act(async()=>root.unmount());root=undefined;host.replaceChildren();linkModule.clearInitialInvitationLink();delete globalThis.__invitationClient;window.localStorage.clear();window.sessionStorage.clear();window.history.replaceState(null,'','/invitation');});
after(async()=>{await server.close();dom.window.close();});
function client(handler){const calls=[];globalThis.__invitationClient={rpc(name,args){return{setHeader(header,bearer){assert.equal(header,'Authorization');calls.push({name,args,bearer});return Promise.resolve(handler(name,args,bearer));}};}};return calls;}
function deferred(){let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};}
function open(){window.history.replaceState(null,'',`/invitation#invite=${id}.${raw}`);}
const route=value=>React.createElement(MemoryRouter,{initialEntries:['/invitation']},React.createElement(AuthContext.Provider,{value},React.createElement(Routes,null,React.createElement(Route,{path:'/invitation',element:React.createElement(InvitationPage)}),React.createElement(Route,{path:'/admin',element:React.createElement('h1',null,'Authorized workspace')}))));
async function mount(node){root=createRoot(host);await act(async()=>root.render(node));}
async function render(node){await act(async()=>root.render(node));}
async function click(label){const button=[...host.querySelectorAll('button')].find(node=>node.textContent===label);assert.ok(button,`Missing button: ${label}`);await act(async()=>{button.focus();button.click();});}
const ok=data=>({data,error:null});

test('fragment capture rejects query tokens, removes browser history and keeps no persistent token',()=>{
 open();assert.equal(linkModule.captureInvitationLink()?.id,id);assert.equal(window.location.href,'http://localhost/invitation');
 window.history.replaceState(null,'',`/invitation?token=${raw}#invite=${id}.${raw}`);assert.equal(linkModule.captureInvitationLink(),null);assert.equal(window.location.search,'');assert.equal(window.location.hash,'');
 assert.equal(window.localStorage.length,0);assert.equal(window.sessionStorage.length,0);
});

test('I3 bootstrap capture scrubs Router variants, discards restricted capabilities and rejects ambiguous paths',()=>{
 try{
  for(const origin of ['https://admin.lume.najbuilds.com','https://admin.staging.lume.najbuilds.com','http://localhost:5173','https://lume.najbuilds.com','https://staging.lume.najbuilds.com','https://lume-house-delta.vercel.app','https://evil.example']){
   for(const path of ['/invitation','/invitation/','/INVITATION','/%69nvitation','/InViTaTiOn/','/invitati%6Fn']){
    dom.reconfigure({url:origin+path+`#invite=${id}.${raw}`});
    const captured=linkModule.captureInvitationLink();
    assert.equal(Boolean(captured),origin.includes('admin.lume.')||origin.includes('admin.staging.lume.')||origin.includes('localhost'));
    assert.equal(window.location.href,origin+'/invitation');
    assert.equal(window.localStorage.length,0);assert.equal(window.sessionStorage.length,0);
   }
  }
  for(const path of ['/%2569nvitation','/invitation/%252e%252e/account','/invitation/%E0%A4%A','/%E0%A4%A','/invitation%2F','/invitations','//other.invalid/invitation']){
   dom.reconfigure({url:'http://localhost:5173'+path+`?token=${raw}#invite=${id}.${raw}`});
   assert.equal(linkModule.isInvitationRoute(path),false);
   assert.equal(linkModule.captureInvitationLink(),null);
   assert.equal(window.location.origin,'http://localhost:5173');
   assert.equal(window.location.pathname,path);assert.equal(window.location.search,'');assert.equal(window.location.hash,'');
  }
  dom.reconfigure({url:'http://localhost/invitation?token='+raw});assert.equal(linkModule.captureInvitationLink(),null);assert.equal(window.location.search,'');
  dom.reconfigure({url:'http://localhost/help#contact'});assert.equal(linkModule.captureInvitationLink(),null);assert.equal(window.location.hash,'#contact');
 }finally{dom.reconfigure({url:'http://localhost/invitation'});}
});

test('I3 actual bootstrap precedes Router/Auth and gated invitation branches make no restricted Auth or RPC calls',async()=>{
 const {INVITATION_PATH}=linkModule;
 try{
  for(const [origin,path] of [
   ['https://admin.lume.najbuilds.com','/invitation/'],['http://localhost:5173','/%69nvitation'],
   ['https://admin.lume.najbuilds.com','/INVITATION'],['http://localhost:5173','/invitation'],
   ['https://lume.najbuilds.com','/INVITATION'],['https://lume-house-delta.vercel.app','/%69nvitation'],
   ['https://admin.staging.lume.najbuilds.com','/invitation/'],['https://staging.lume.najbuilds.com','/%69nvitation'],
   ['https://admin.staging.lume.najbuilds.com','/INVITATION'],['https://staging.lume.najbuilds.com','/invitation'],
   ['https://evil.example','/invitation/'],['http://localhost:5173','/%2569nvitation'],
   ['https://admin.lume.najbuilds.com','/invitation/%E0%A4%A'],
  ]){
   const activity=[];const allowed=(origin.includes('admin.lume.')||origin.includes('admin.staging.lume.')||origin.includes('localhost'))&&['/invitation','/invitation/','/INVITATION','/%69nvitation'].includes(path);
   dom.reconfigure({url:origin+path+`#invite=${id}.${raw}`});
   globalThis.__invitationClient={auth:{onAuthStateChange(){activity.push('subscribe');return{data:{subscription:{unsubscribe(){activity.push('unsubscribe');}}}};},async getSession(){activity.push('session');return{data:{session:auth().session},error:null};}},rpc(name,args){activity.push(name);assert.equal(name,'recipient_invitation_v1');assert.equal(args.p_accept,false);return{setHeader:async()=>ok(pending)};}};
   const bootstrapServer=await createServer({root:process.cwd(),configFile:false,envDir:false,server:{middlewareMode:true},plugins:[{name:'bootstrap-synthetic-client',enforce:'pre',load(p){if(p.replaceAll('\\','/').endsWith('/src/lib/supabase/client.ts'))return 'export function getSupabaseClient(){return globalThis.__invitationClient;}';}}]});
   try{
    // This import executes the same early side effect as the first main.tsx import.
    const bootstrap=await bootstrapServer.ssrLoadModule('/src/features/invitations/invitationLink.ts');
    assert.equal(window.location.hash,'');assert.equal(window.location.search,'');assert.equal(Boolean(bootstrap.initialInvitationLink()),allowed);assert.deepEqual(activity,[]);
    const {SurfaceRouteGate}=await bootstrapServer.ssrLoadModule('/src/components/SurfaceRouteGate.tsx');
    const {InvitationPage:Page}=await bootstrapServer.ssrLoadModule('/src/features/invitations/InvitationPage.tsx');
    const {AuthProvider}=await bootstrapServer.ssrLoadModule('/src/features/auth/AuthProvider.tsx');
    const node=React.createElement(MemoryRouter,{initialEntries:[window.location.pathname]},React.createElement(Routes,null,React.createElement(Route,{element:React.createElement(SurfaceRouteGate)},React.createElement(Route,{path:INVITATION_PATH,element:React.createElement(AuthProvider,null,React.createElement(Page))}),React.createElement(Route,{path:'*',element:React.createElement('main',null,'Customer not found')}))));
    await mount(node);
    assert.equal(host.textContent.includes('Your place at Lumé House'),allowed);
    assert.equal(host.querySelectorAll('main').length,1);assert.doesNotMatch(host.innerHTML,new RegExp(raw));
    assert.ok(!host.querySelector('a.button')?.getAttribute('href')?.includes(raw));
    if(allowed){assert.deepEqual(activity,['subscribe','session','recipient_invitation_v1']);assert.match(host.textContent,/invited as Staff/);}
    else assert.deepEqual(activity,[]);
    assert.equal(window.localStorage.length,0);assert.equal(window.sessionStorage.length,0);
   }finally{if(root)await act(async()=>root.unmount());root=undefined;host.replaceChildren();await bootstrapServer.close();}
  }
 }finally{dom.reconfigure({url:'http://localhost/invitation'});}
});
test('opening authenticated link only inspects, renders safe role and explicit focused confirmation',async()=>{
 open();const calls=client(()=>ok({...pending,token:raw,private_email:'private@example.test'}));await mount(route(auth()));
 assert.equal(window.location.hash,'');assert.match(host.textContent,/invited as Staff|read-only order summaries/);assert.doesNotMatch(host.innerHTML,new RegExp(raw+'|private@example.test'));
 assert.deepEqual(calls.map(c=>c.args.p_accept),[false]);assert.equal(calls[0].bearer,'Bearer session-a');
 await act(async()=>host.querySelector('.skip-link').click());assert.equal(document.activeElement.id,'invitation-main');assert.equal(window.location.hash,'');assert.match(host.textContent,/invited as Staff/);assert.equal(calls.length,1);
 await click('Review and accept invitation');assert.equal(document.activeElement.textContent,'Cancel');assert.equal(calls.length,1);await click('Cancel');assert.equal(host.querySelector('dialog'),null);assert.equal(document.activeElement.textContent,'Review and accept invitation');
 assert.equal(window.localStorage.length,0);assert.equal(window.sessionStorage.length,0);
});
test('explicit acceptance guards duplicate clicks and re-reads current access before navigation',async()=>{
 open();const held=deferred();const calls=client((name,args)=>name==='business_access_v1'?ok('staff'):args.p_accept?held.promise:ok(pending));await mount(route(auth()));await click('Review and accept invitation');const confirm=[...host.querySelectorAll('button')].find(n=>n.textContent==='Accept invitation');await act(async()=>{confirm.click();confirm.click();});
 assert.equal(calls.filter(c=>c.args?.p_accept===true).length,1);assert.equal(host.querySelector('dialog'),null);assert.match(host.textContent,/Confirming acceptance/);assert.equal(calls.filter(c=>c.name==='business_access_v1').length,0);
 await act(async()=>held.resolve(ok(accepted)));assert.match(host.textContent,/Authorized workspace/);assert.deepEqual(calls.map(c=>c.name),['recipient_invitation_v1','recipient_invitation_v1','business_access_v1']);
});
test('unknown acceptance outcome reconciles via inspection without a second mutation or premature navigation',async()=>{
 open();let count=0;const calls=client((name,args)=>name==='business_access_v1'?ok('admin'):args.p_accept?Promise.reject(new Error('transport')):ok(count++?accepted:pending));await mount(route(auth()));await click('Review and accept invitation');await click('Accept invitation');assert.match(host.textContent,/Acceptance outcome unknown/);assert.equal(calls.filter(c=>c.name==='business_access_v1').length,0);
 await click('Check acceptance status');assert.match(host.textContent,/Invitation already accepted/);assert.equal(calls.filter(c=>c.args?.p_accept===true).length,1);await click('Check access and continue');assert.match(host.textContent,/Authorized workspace/);
});
test('accepted historical receipt cannot bypass revoked current membership',async()=>{
 open();const calls=client(name=>name==='business_access_v1'?{data:null,error:{code:'42501'}}:ok(accepted));await mount(route(auth()));await click('Check access and continue');assert.match(host.textContent,/Invitation unavailable/);assert.doesNotMatch(host.textContent,/Authorized workspace/);assert.equal(calls.filter(c=>c.args?.p_accept===true).length,0);
});
test('wrong account, expired and revoked errors stay generic; retry and account recovery clear context',async()=>{
 open();let signouts=0;const calls=client(()=>({data:null,error:{code:'42501',message:`private expired revoked ${raw}`}}));const state={...auth(),signOut:async()=>{signouts++;return {ok:true};}};await mount(route(state));assert.match(host.textContent,/invalid, expired or revoked/);assert.doesNotMatch(host.innerHTML,new RegExp(raw));await click('Check again');assert.equal(calls.length,2);await click('Use another Google account');await click('Sign out');assert.equal(signouts,1);assert.match(host.textContent,/Invitation context is unavailable/);
});
test('Google handoff drops token, passes no raw return parameter and requires reopening after login',async()=>{
 open();let params;const calls=client(()=>{throw new Error('Unexpected RPC');});const state={...auth(null),signIn:async(...args)=>{params=args;}};await mount(route(state));await click('Sign in with Google');assert.deepEqual(params,[]);assert.equal(window.location.hash,'');assert.equal(window.sessionStorage.length,0);await render(route(auth()));assert.match(host.textContent,/Reopen the original link/);assert.equal(calls.length,0);
});
test('pending Google sign-in is duplicate-click guarded and token context stays discarded',async()=>{
 open();const held=deferred();let logins=0;const state={...auth(null),signIn:async()=>{logins++;await held.promise;}};client(()=>{throw new Error('Unexpected RPC');});await mount(route(state));const button=[...host.querySelectorAll('button')].find(n=>n.textContent==='Sign in with Google');await act(async()=>{button.click();button.click();});assert.equal(logins,1);assert.equal(button.disabled,true);assert.match(host.textContent,/Invitation context is unavailable/);await act(async()=>held.resolve());assert.equal(logins,1);
});
test('session restoration retains context in StrictMode; refreshed bearer re-inspects and discards old replies',async()=>{
 open();const held=deferred();const calls=client((_name,_args,bearer)=>bearer==='Bearer session-a'?held.promise:ok(pending));const strict=value=>React.createElement(React.StrictMode,null,route(value));await mount(strict({...auth(),loading:true}));assert.equal(calls.length,0);await render(strict(auth()));assert.ok(calls.length>=1);await render(strict(auth('recipient','session-b')));await act(async()=>held.resolve(ok(accepted)));assert.match(host.textContent,/invited as Staff/);assert.doesNotMatch(host.textContent,/already accepted/);assert.equal(calls.at(-1).bearer,'Bearer session-b');
});
test('account switch and pagehide invalidate pending authorization without reusing link for new user',async()=>{
 open();const held=deferred();const calls=client(()=>held.promise);await mount(route(auth()));await render(route(auth('other','other-session')));await act(async()=>held.resolve(ok(pending)));assert.match(host.textContent,/Invitation context is unavailable/);assert.equal(calls.length,1);await act(async()=>window.dispatchEvent(new window.PageTransitionEvent('pagehide')));assert.equal(host.querySelector('.invitation-context'),null);
});
test('account switch during acceptance discards receipt and prevents old-bearer access read/navigation',async()=>{
 open();const held=deferred();const calls=client((_name,args)=>args.p_accept?held.promise:ok(pending));await mount(route(auth()));await click('Review and accept invitation');await click('Accept invitation');await render(route(auth('other','other-session')));await act(async()=>held.resolve(ok(accepted)));assert.match(host.textContent,/Invitation context is unavailable/);assert.equal(calls.filter(c=>c.name==='business_access_v1').length,0);assert.equal(calls.length,2);
});
test('restored same-user link on hash navigation is scrubbed and never automatically accepted',async()=>{
 const calls=client(()=>ok(pending));await mount(route(auth()));assert.equal(calls.length,0);open();await act(async()=>window.dispatchEvent(new window.HashChangeEvent('hashchange')));assert.equal(window.location.hash,'');assert.match(host.textContent,/invited as Staff/);assert.deepEqual(calls.map(c=>c.args.p_accept),[false]);
});
test('Back/Forward with scrubbed URL cannot resurrect link; network inspect error has safe retry',async()=>{
 open();const calls=client(()=>Promise.reject(new Error(raw)));await mount(route(auth()));assert.match(host.textContent,/network or session problem/);assert.doesNotMatch(host.innerHTML,new RegExp(raw));await click('Retry invitation check');assert.equal(calls.length,2);await act(async()=>window.dispatchEvent(new window.PopStateEvent('popstate')));assert.match(host.textContent,/Invitation context is unavailable/);
});
test('Owner invitation table exposes states, permissions and disabled send/resend with zero issuance/rotation calls',async()=>{
 const calls=client(()=>ok(['pending','accepted','revoked','expired'].map((state,n)=>({...invitation,id:id.slice(0,-1)+(n+1),state}))));await mount(React.createElement(InvitationManager,{token:'owner'}));
 for(const label of ['Pending','Accepted','Revoked','Expired','72-hour validity'])assert.match(host.textContent,new RegExp(label));assert.equal(host.querySelector('#invite-email').disabled,true);assert.equal(host.querySelector('button[type="submit"]').disabled,true);assert.match(host.textContent,/No email will be sent/);const resend=[...host.querySelectorAll('button')].find(n=>n.textContent==='Prepare / resend');assert.equal(resend.disabled,true);await act(async()=>{resend.click();host.querySelector('button[type="submit"]').click();});assert.deepEqual(calls.map(c=>c.name),['owner_list_invitations_v1']);
 const select=host.querySelector('select');await act(async()=>{select.value='admin';select.dispatchEvent(new window.Event('change',{bubbles:true}));});assert.match(host.textContent,/No membership, role or invitation management/);
});
test('Owner cancellation requires confirmation and handles stale revision without leaking RPC responses',async()=>{
 const calls=client(name=>name==='owner_list_invitations_v1'?ok([invitation]):{data:null,error:{code:'PT409',message:raw}});await mount(React.createElement(InvitationManager,{token:'owner'}));await act(async()=>host.querySelector('.invitation-actions button').click());assert.equal(calls.length,1);await click('Cancel');assert.equal(calls.length,1);await act(async()=>host.querySelector('.invitation-actions button').click());await act(async()=>host.querySelector('dialog .destructive').click());assert.match(host.textContent,/This invitation changed/);assert.equal(host.querySelector('table'),null);assert.doesNotMatch(host.innerHTML,new RegExp(raw));assert.deepEqual(calls[1].args,{p_id:id,p_revision:1,p_action:'revoke'});await click('Retry invitations');assert.equal(calls.length,3);
});
test('Owner empty/error/retry and cancellation unknown outcome keep actions hidden until reload',async()=>{
 let mode='empty';client(name=>name==='owner_change_invitation_v1'?Promise.reject(new Error(raw)):mode==='empty'?ok([]):mode==='denied'?{data:null,error:{code:'42501'}}:ok([invitation]));await mount(React.createElement(InvitationManager,{token:'owner'}));assert.match(host.textContent,/No invitations yet/);assert.match(host.textContent,/Protected business Owner/);mode='denied';await click('Refresh invitations');assert.match(host.textContent,/Private records are hidden/);assert.doesNotMatch(host.textContent,/Protected business Owner/);mode='ready';await click('Retry invitations');await act(async()=>host.querySelector('.invitation-actions button').click());await act(async()=>host.querySelector('dialog .destructive').click());assert.match(host.textContent,/Cancellation was not confirmed/);assert.equal(host.querySelector('table'),null);
});
test('Owner cancellation succeeds once, reloads current records and drops late response on account replacement',async()=>{
 let cancelled=false;const held=deferred();const calls=client(name=>name==='owner_list_invitations_v1'?ok(cancelled?[]:[invitation]):held.promise);await mount(React.createElement(InvitationManager,{key:'owner-a',token:'owner-a'}));await act(async()=>host.querySelector('.invitation-actions button').click());const button=host.querySelector('dialog .destructive');await act(async()=>{button.click();button.click();});assert.equal(calls.filter(c=>c.name==='owner_change_invitation_v1').length,1);cancelled=true;await act(async()=>held.resolve(ok({id,state:'revoked',revision:2,token:null})));assert.match(host.textContent,/cancellation confirmed/);assert.match(host.textContent,/No invitations yet/);
 const late=deferred();cancelled=false;client(name=>name==='owner_list_invitations_v1'?ok([invitation]):late.promise);await click('Refresh invitations');await act(async()=>host.querySelector('.invitation-actions button').click());await act(async()=>host.querySelector('dialog .destructive').click());await render(React.createElement(InvitationManager,{key:'owner-b',token:'owner-b'}));await act(async()=>late.resolve(ok({id,state:'revoked',revision:2,token:null})));assert.doesNotMatch(host.textContent,/cancellation confirmed/);
});
test('Owner Access extends existing memberships; Admin and Staff direct routes never mount invitation RPCs',async()=>{
 const {AdminPage}=await server.ssrLoadModule('/src/features/admin/AdminPage.tsx');
 let access='owner';const calls=client(name=>name==='business_access_v1'?ok(access):ok([]));const node=()=>React.createElement(MemoryRouter,{key:access,initialEntries:['/admin/memberships']},React.createElement(AuthContext.Provider,{value:auth(access)},React.createElement(Routes,null,React.createElement(Route,{path:'/admin/*',element:React.createElement(AdminPage)}))));await mount(node());assert.match(host.textContent,/Protected business Owner|Admin memberships|Membership history/);assert.ok(calls.some(c=>c.name==='owner_list_invitations_v1'));
 for(const role of ['admin','staff']){access=role;calls.length=0;await render(node());assert.match(host.textContent,/Access unavailable/);assert.doesNotMatch(host.textContent,/Protected business Owner|Invite a colleague/);assert.deepEqual(calls.map(c=>c.name),['business_access_v1']);}
});
test('Owner sees provider acceptance and unknown delivery separately from recipient acceptance',async()=>{
 let delivery='provider_accepted';client(()=>ok([{...invitation,delivery_state:delivery}]));
 await mount(React.createElement(InvitationManager,{token:'owner'}));
 assert.match(host.textContent,/Provider accepted request — inbox delivery unconfirmed/);
 assert.match(host.textContent,/Pending/);assert.doesNotMatch(host.textContent,/Invitation accepted|Email delivered/);
 delivery='unknown';await click('Refresh invitations');assert.match(host.textContent,/Email outcome unknown — review required/);
 assert.ok(host.querySelector('button[type="submit"]').disabled);
});
test('local Owner submission guards duplicate clicks, returns honest state and exposes no token',async()=>{
 const held=deferred();const submissions=[];client(()=>ok([]));
 const delivery={submit:async(bearer,input)=>{submissions.push({bearer,input});return held.promise;},status:async()=>{throw new Error('Unexpected status');}};
 await mount(React.createElement(InvitationManager,{token:'owner',delivery}));
 host.querySelector('#invite-email').value='colleague@example.test';
 await act(async()=>{const form=host.querySelector('form');form.dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));form.dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));});
 assert.equal(submissions.length,1);assert.equal(submissions[0].bearer,'owner');assert.equal(submissions[0].input.email,'colleague@example.test');assert.equal(submissions[0].input.role,'staff');assert.ok(submissions[0].input.operation_id);
 await act(async()=>held.resolve({id,operation_id:submissions[0].input.operation_id,delivery_state:'provider_accepted',token:raw}));
 assert.match(host.textContent,/inbox delivery unconfirmed/);assert.doesNotMatch(host.innerHTML,new RegExp(raw));assert.equal(host.querySelector('button[type="submit"]').disabled,false);
});
test('local unknown submission reconciles without another send or persistent operation storage',async()=>{
 let sends=0,checks=0;client(()=>ok([]));const delivery={submit:async(_bearer,input)=>{sends++;return {id,operation_id:input.operation_id,delivery_state:'unknown'};},status:async(_bearer,operation_id)=>{checks++;return{id,operation_id,delivery_state:'provider_accepted'};}};
 await mount(React.createElement(InvitationManager,{token:'owner',delivery}));host.querySelector('#invite-email').value='colleague@example.test';await act(async()=>host.querySelector('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})));
 assert.equal(host.querySelector('button[type="submit"]').disabled,true);await click('Check submission status');assert.equal(sends,1);assert.equal(checks,1);assert.equal(window.localStorage.length,0);assert.equal(window.sessionStorage.length,0);assert.match(host.textContent,/This check sends no email/);
});
test('local resend needs explicit confirmation, exact revision and discards account-switched responses',async()=>{
 const held=deferred();const sends=[];client(()=>ok([invitation]));const delivery={submit:async(bearer,input)=>{sends.push({bearer,input});return held.promise;},status:async()=>{throw new Error('Unexpected status');}};
 await mount(React.createElement(InvitationManager,{token:'owner',delivery}));await click('Prepare / resend');assert.equal(sends.length,0);assert.match(host.textContent,/previous link will stop granting access/);await click('Confirm resend');assert.equal(sends.length,1);assert.equal(sends[0].input.id,id);assert.equal(sends[0].input.revision,1);assert.equal(sends[0].input.email,undefined);
 await render(React.createElement(InvitationManager,{key:'other-owner-session',token:'other-owner-session',delivery}));await act(async()=>held.resolve({id,operation_id:sends[0].input.operation_id,delivery_state:'provider_accepted'}));assert.doesNotMatch(host.textContent,/Recipient acceptance remains separate/);assert.equal(host.querySelector('dialog'),null);
});
test('route and CSS preserve isolated no-referrer context, labels, mobile cards and reduced motion',()=>{
 const main=readFileSync('src/main.tsx','utf8'),html=readFileSync('index.html','utf8'),css=readFileSync('src/features/invitations/invitations.css','utf8');
 assert.match(main,/<Route path=\{INVITATION_PATH} element=\{<AuthProvider><InvitationPage\s*\/><\/AuthProvider>}\s*\/>/);
 assert.match(main,/<SurfaceRouteGate\s*\/>/);
 assert.match(html,/name="referrer" content="no-referrer"/);assert.match(css,/@media\(max-width:800px\)/);assert.match(css,/prefers-reduced-motion/);assert.match(css,/minmax\(0,1fr\)/);
});
test('dialog centering and mobile caption formatting survive reset styles',()=>{
 const fixture=new JSDOM('<style>dialog{margin:0}caption{display:table-caption;width:auto}</style><style id="shared"></style><style id="invitations"></style><dialog class="ui-confirm-dialog"></dialog><table class="invitation-table"><caption>Current and previous invitations</caption></table>');
 try{
  const doc=fixture.window.document;
  doc.getElementById('shared').textContent=readFileSync('src/refinement.css','utf8');
  doc.getElementById('invitations').textContent=readFileSync('src/features/invitations/invitations.css','utf8');
  const dialog=fixture.window.getComputedStyle(doc.querySelector('dialog'));assert.equal(dialog.marginLeft,'auto');assert.equal(dialog.marginTop,'auto');
  // JSDOM does not evaluate media queries; apply the actual narrow-viewport
  // rules to verify cascade behavior. Real geometry requires browser evidence.
  const narrow=doc.createElement('style');
  narrow.textContent=[...doc.getElementById('invitations').sheet.cssRules].filter(rule=>rule.media?.mediaText.replaceAll(' ','').includes('max-width:800px')).flatMap(rule=>[...rule.cssRules].map(child=>child.cssText)).join('\n');doc.head.append(narrow);
  const caption=fixture.window.getComputedStyle(doc.querySelector('caption'));assert.equal(caption.display,'block');assert.equal(caption.width,'100%');
 }finally{fixture.window.close();}
});
