import assert from 'node:assert/strict';
import {test,before,after,afterEach} from 'node:test';
import React,{act} from 'react';
import {JSDOM} from 'jsdom';
import {existsSync,readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from './helpers/vite.mjs';
import {MemoryRouter,Routes,Route,useLocation} from 'react-router-dom';

const dom=new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>',{url:'http://localhost/'});
for(const name of ['window','document','HTMLElement'])Object.defineProperty(globalThis,name,{configurable:true,value:dom.window[name]});
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {createRoot}=await import('react-dom/client');
const host=dom.window.document.getElementById('root');
let server,root,modules;

before(async()=>{
 server=await createServer({root:process.cwd(),configFile:false,envDir:false,server:{middlewareMode:true,hmr:false},plugins:[{name:'admin-surface-fixtures',enforce:'pre',load(id){const path=id.replaceAll('\\','/');if(path.endsWith('/src/lib/supabase/client.ts'))return 'export function getSupabaseClient(){return globalThis.__authRouteClient;}';if(path.endsWith('/src/features/account/AccountPage.tsx'))return 'export function AccountPage(){return "Customer Account";}';if(path.endsWith('/src/features/checkout/CheckoutPage.tsx'))return 'export function CheckoutPage(){return "Checkout Page";}';if(path.endsWith('/src/features/orders/OrderPages.tsx'))return 'export function MyOrdersPage(){return "My Orders";}export function OrderDetailPage(){return "Order Detail";}';if(path.endsWith('/src/features/admin/AdminWorkspace.tsx'))return 'export function AdminWorkspace(){return "Authorized Owner workspace";}';if(path.endsWith('/src/features/admin/StaffWorkspace.tsx'))return 'export function StaffWorkspace(){return "Staff workspace";}';}}]});
 modules={
  surface:await server.ssrLoadModule('/src/config/hostSurface.ts'),
  gate:await server.ssrLoadModule('/src/components/SurfaceRouteGate.tsx'),
  metadata:await server.ssrLoadModule('/src/components/SurfaceMetadata.tsx'),
  auth:await server.ssrLoadModule('/src/features/auth/auth.ts'),
  adminIntent:await server.ssrLoadModule('/src/features/auth/adminAuthIntent.ts'),
  customerRoutes:await server.ssrLoadModule('/src/features/auth/CustomerRoutes.tsx'),
  adminPage:await server.ssrLoadModule('/src/features/admin/AdminPage.tsx'),
  authContext:await server.ssrLoadModule('/src/features/auth/AuthContext.ts'),
  siteFooter:await server.ssrLoadModule('/src/components/SiteFooter.tsx'),
 };
});

afterEach(async()=>{
 if(root)await act(async()=>root.unmount());
 root=undefined;host.replaceChildren();
 dom.window.document.head.querySelectorAll('meta[data-lume-surface-robots="true"]').forEach(meta=>meta.remove());
 dom.window.sessionStorage.clear();dom.window.localStorage.clear();
 dom.reconfigure({url:'http://localhost/'});
 delete globalThis.__authRouteClient;
});
after(async()=>{await server?.close();dom.window.close();});

function setHost(url){dom.reconfigure({url});}
async function mount(element,path='/'){
 root=createRoot(host);
 await act(async()=>root.render(React.createElement(MemoryRouter,{initialEntries:[path]},element)));
}
function authValue(session,signIn=async()=>{}){
 return {session,loading:false,error:null,signIn,signOut:async()=>({ok:true}),signOutController:{run:async()=>({ok:true})},sessionGeneration:0};
}
function robotsMeta(){
 return dom.window.document.head.querySelector('meta[data-lume-surface-robots="true"]')?.getAttribute('content')??null;
}
function LocationProbe(){
  const {pathname}=useLocation();
  return React.createElement('span',{id:'surface-location-probe','data-pathname':pathname});
}
function routeMarker(label){
  return React.createElement(React.Fragment,null,label,React.createElement(LocationProbe));
}
function surfaceTree(element){
 return React.createElement(React.Fragment,null,React.createElement(modules.metadata.SurfaceMetadata),element);
}
function gateRoutes(){
 const Gate=modules.gate.SurfaceRouteGate;
 return surfaceTree(React.createElement(Routes,null,
  React.createElement(Route,{element:React.createElement(Gate)},
   React.createElement(Route,{path:'/',element:routeMarker('Customer Storefront')}),
    React.createElement(Route,{path:'/account',element:routeMarker('Customer Account')}),
    React.createElement(Route,{path:'/products/:id',element:routeMarker('Customer Product')}),
   React.createElement(Route,{path:'/admin/*',element:routeMarker('Authorized Owner workspace')}),
   React.createElement(Route,{path:'/invitation',element:routeMarker('Invitation acceptance surface')}),
   React.createElement(Route,{path:'/auth/callback',element:routeMarker('Callback surface')}),
   React.createElement(Route,{path:'*',element:routeMarker('Customer 404')})
  )
 ));
}

test('hostname policy is explicit for production, local, preview and unknown hosts',()=>{
 const surface=modules.surface;
 const expected=[
  ['lume.najbuilds.com','storefront',true,false,false,false],
  ['admin.lume.najbuilds.com','admin',false,true,true,true],
  ['staging.lume.najbuilds.com','staging-storefront',true,false,true,false],
  ['admin.staging.lume.najbuilds.com','staging-admin',false,true,true,true],
  ['localhost:5173','local',true,true,false,true],
  ['127.0.0.1','local',true,true,false,true],
  ['lume-house-git-abc123.vercel.app','preview',true,false,true,false],
  ['lume-house-delta.vercel.app','preview',true,false,true,false],
  ['evil.example','unknown',false,false,true,false]
 ];
 for(const [hostname,kind,storefront,admin,noindex,adminAuth] of expected){
  const policy=surface.getSurfacePolicy(hostname);
  assert.deepEqual([policy.surface,policy.allowStorefront,policy.allowAdmin,policy.noindex],[kind,storefront,admin,noindex],hostname);
  assert.equal(surface.usesAdminAuthSurface(policy),adminAuth,hostname);
 }
 assert.equal(surface.normalizeHostname('ADMIN.LUME.NAJBUILDS.COM:443'),surface.ADMIN_HOST);
 assert.equal(surface.trustedStorefrontHref(surface.getSurfacePolicy(surface.ADMIN_HOST)),'https://lume.najbuilds.com/');
 assert.equal(surface.trustedStorefrontHref(surface.getSurfacePolicy(surface.ADMIN_HOST),'/account'),'https://lume.najbuilds.com/account');
 assert.equal(surface.trustedStorefrontHref(surface.getSurfacePolicy(surface.ADMIN_HOST),'//evil.example'),'https://lume.najbuilds.com/');
 assert.equal(surface.trustedAdminHref(surface.getSurfacePolicy(surface.STOREFRONT_HOST)),'https://admin.lume.najbuilds.com/admin');
 assert.equal(surface.trustedAdminHref(surface.getSurfacePolicy(surface.ADMIN_HOST),'/admin/orders'),'/admin/orders');
 assert.equal(surface.trustedAdminHref(surface.getSurfacePolicy('evil.example')),null);

 const stagingStorefront=surface.getSurfacePolicy(surface.STAGING_STOREFRONT_HOST);
 const stagingAdmin=surface.getSurfacePolicy(surface.STAGING_ADMIN_HOST);
 assert.equal(surface.normalizeHostname('ADMIN.STAGING.LUME.NAJBUILDS.COM:443'),surface.STAGING_ADMIN_HOST);
 assert.equal(surface.trustedStorefrontHref(stagingAdmin),'https://staging.lume.najbuilds.com/');
 assert.equal(surface.trustedStorefrontHref(stagingAdmin,'/account'),'https://staging.lume.najbuilds.com/account');
 assert.equal(surface.trustedStorefrontHref(stagingStorefront),'/');
 assert.equal(surface.trustedAdminHref(stagingStorefront),'https://admin.staging.lume.najbuilds.com/admin');
 assert.equal(surface.trustedAdminHref(stagingStorefront,'/admin/orders'),'https://admin.staging.lume.najbuilds.com/admin/orders');
 assert.equal(surface.trustedAdminHref(stagingAdmin,'/admin/orders'),'/admin/orders');
 assert.equal(surface.trustedAdminHref(stagingStorefront,'//evil.example'),'https://admin.staging.lume.najbuilds.com/');
 // Cross-environment destinations stay isolated in both directions.
 assert.doesNotMatch(surface.trustedAdminHref(stagingStorefront)??'',/^https:\/\/admin\.lume\.najbuilds\.com/);
 assert.doesNotMatch(surface.trustedStorefrontHref(stagingAdmin),/^https:\/\/lume\.najbuilds\.com/);
 assert.doesNotMatch(surface.trustedAdminHref(surface.getSurfacePolicy(surface.STOREFRONT_HOST))??'',/staging/);
 assert.doesNotMatch(surface.trustedStorefrontHref(surface.getSurfacePolicy(surface.ADMIN_HOST)),/staging/);
});

test('callback construction keeps the initiating origin and rejects open redirects',()=>{
 const {authRedirect}=modules.auth;
 assert.equal(authRedirect('https://lume.najbuilds.com','https://lume.najbuilds.com/auth/callback?next=1','storefront'),'https://lume.najbuilds.com/auth/callback?next=1');
 assert.throws(()=>authRedirect('https://lume.najbuilds.com','https://evil.example/auth/callback','storefront'),/Invalid sign-in redirect configuration/);
 assert.equal(authRedirect('https://admin.lume.najbuilds.com','https://lume.najbuilds.com/auth/callback','admin'),'https://admin.lume.najbuilds.com/auth/callback');
 assert.equal(authRedirect('https://preview.vercel.app','https://lume.najbuilds.com/auth/callback','preview'),'https://preview.vercel.app/auth/callback');
 assert.equal(authRedirect('https://staging.lume.najbuilds.com','https://staging.lume.najbuilds.com/auth/callback?next=1','staging-storefront'),'https://staging.lume.najbuilds.com/auth/callback?next=1');
 assert.equal(authRedirect('https://staging.lume.najbuilds.com','https://lume.najbuilds.com/auth/callback','staging-storefront'),'https://staging.lume.najbuilds.com/auth/callback');
 assert.equal(authRedirect('https://admin.staging.lume.najbuilds.com','https://admin.staging.lume.najbuilds.com/auth/callback','staging-admin'),'https://admin.staging.lume.najbuilds.com/auth/callback');
 assert.equal(authRedirect('https://admin.staging.lume.najbuilds.com','https://admin.lume.najbuilds.com/auth/callback','staging-admin'),'https://admin.staging.lume.najbuilds.com/auth/callback');
 assert.equal(authRedirect('https://admin.staging.lume.najbuilds.com','https://lume.najbuilds.com/auth/callback','staging-admin'),'https://admin.staging.lume.najbuilds.com/auth/callback');
 assert.equal(authRedirect('https://admin.staging.lume.najbuilds.com','https://evil.example/auth/callback','staging-admin'),'https://admin.staging.lume.najbuilds.com/auth/callback');
 assert.throws(()=>authRedirect('http://localhost:5173','https://lume.najbuilds.com/auth/callback','local'),/Invalid sign-in redirect configuration/);
 const {adminReturnPath}=modules.adminIntent;
 assert.equal(adminReturnPath('/admin/orders?status=placed#history'),'/admin/orders?status=placed');
 for(const value of ['https://evil.example/admin','//evil.example/admin','/account','/administrator'])assert.equal(adminReturnPath(value),null);
});

test('production storefront renders customer routes without noindex metadata',async()=>{
 setHost('https://lume.najbuilds.com/shop');
 await mount(gateRoutes(),'/');
 assert.match(host.textContent,/Customer Storefront/);
 assert.equal(robotsMeta(),null);
});

test('storefront administrative routes are denied with an explicit trusted admin destination',async()=>{
 setHost('https://lume.najbuilds.com/admin/orders');
 await mount(gateRoutes(),'/admin/orders');
 assert.match(host.textContent,/Administration is not available here/);
 assert.doesNotMatch(host.textContent,/Authorized Owner workspace/);
 assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://admin.lume.najbuilds.com/admin/orders');
 assert.equal(robotsMeta(),null);
});

test('administrative hostname redirects its root to the existing admin route and applies noindex',async()=>{
 setHost('https://admin.lume.najbuilds.com/');
 await mount(gateRoutes(),'/');
 assert.match(host.textContent,/Authorized Owner workspace/);
 assert.equal(robotsMeta(),'noindex,nofollow');
});

test('administrative deep links render on the administrative hostname',async()=>{
 setHost('https://admin.lume.najbuilds.com/admin/orders?status=placed');
 await mount(gateRoutes(),'/admin/orders?status=placed');
 assert.match(host.textContent,/Authorized Owner workspace/);
 assert.equal(robotsMeta(),'noindex,nofollow');
});

test('administrative hostname blocks storefront routes with an explicit trusted storefront destination',async()=>{
 setHost('https://admin.lume.najbuilds.com/account');
 await mount(gateRoutes(),'/account');
 assert.match(host.textContent,/administration only/);
 assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://lume.najbuilds.com/');
 assert.equal(robotsMeta(),'noindex,nofollow');
});

test('Vercel previews keep storefront behavior, deny admin and do not trust preview origins',async()=>{
 setHost('https://lume-house-delta.vercel.app/admin');
 await mount(gateRoutes(),'/admin');
 assert.match(host.textContent,/Administration is not available here/);
 assert.equal(host.querySelector('a.button'),null);
 assert.equal(robotsMeta(),'noindex,nofollow');
});

test('unknown hostnames deny both surfaces and apply noindex',async()=>{
 setHost('https://evil.example/');
 await mount(gateRoutes(),'/');
 assert.match(host.textContent,/not configured for Lumé House/);
 assert.doesNotMatch(host.textContent,/Customer Storefront/);
 assert.equal(robotsMeta(),'noindex,nofollow');
});

test('storefront sharing metadata stays unchanged and local development keeps both surfaces available',()=>{
 const html=readFileSync('index.html','utf8');
 assert.match(html,/<meta property="og:url" content="https:\/\/lume\.najbuilds\.com\/"\s*\/>/);
 assert.match(html,/<title>Lumé House \| Beautiful things live here\.<\/title>/);
 assert.match(html,/name="description"/);
 assert.doesNotMatch(html,/noindex/);
 const local=modules.surface.getSurfacePolicy('localhost:5173');
 assert.equal(local.allowStorefront,true);
 assert.equal(local.allowAdmin,true);
 assert.equal(local.noindex,false);
});

test('Staff Login is removed from footer, source, styles and configuration',()=>{
 assert.equal(existsSync('src/config/hngEvaluation.ts'),false);
 const footer=renderToStaticMarkup(React.createElement(MemoryRouter,null,React.createElement(modules.siteFooter.SiteFooter)));
 assert.doesNotMatch(footer,/Staff Login|href="\/admin"|For authorized store personnel|staff-access-description|footer-staff-access/);
 for(const path of ['/','/cart','/about#our-story','/help','/account/orders','/privacy','/terms'])assert.ok(footer.includes(`href="${path}"`));
 const footerSource=readFileSync('src/components/SiteFooter.tsx','utf8');
 assert.doesNotMatch(footerSource,/hngEvaluation|showStaffLogin|Staff Login|LockIcon/);
 for(const file of ['src/styles.css','src/typography.css'])assert.doesNotMatch(readFileSync(file,'utf8'),/footer-staff-access/);
});

test('administrative page uses trusted cross-origin storefront links and preserves deep-link sign-in',async()=>{
 setHost('https://admin.lume.najbuilds.com/admin/orders?status=placed');
 let target;
 globalThis.__authRouteClient={rpc(){assert.fail('Guest must not call privileged RPC');}};
 const {AuthContext}=modules.authContext;
 const value=authValue(null,path=>{target=path;});
 await mount(React.createElement(AuthContext.Provider,{value},React.createElement(modules.adminPage.AdminPage)),'/admin/orders?status=placed');
 const hrefs=Array.from(host.querySelectorAll('a')).map(anchor=>anchor.getAttribute('href'));
 assert.ok(hrefs.includes('https://lume.najbuilds.com/'));
 assert.ok(hrefs.includes('https://lume.najbuilds.com/account'));
 assert.equal(hrefs.includes('/account'),false);
 const button=Array.from(host.querySelectorAll('button')).find(node=>node.textContent==='Sign in to administration');
 assert.ok(button);
 await act(async()=>button.click());
 assert.equal(target,'/admin/orders?status=placed');
});

test('staging administrative page links only to the staging storefront and preserves deep-link sign-in',async()=>{
 setHost('https://admin.staging.lume.najbuilds.com/admin/orders?status=placed');
 let target;
 globalThis.__authRouteClient={rpc(){assert.fail('Guest must not call privileged RPC');}};
 const {AuthContext}=modules.authContext;
 const value=authValue(null,path=>{target=path;});
 await mount(React.createElement(AuthContext.Provider,{value},React.createElement(modules.adminPage.AdminPage)),'/admin/orders?status=placed');
 const hrefs=Array.from(host.querySelectorAll('a')).map(anchor=>anchor.getAttribute('href'));
 assert.ok(hrefs.includes('https://staging.lume.najbuilds.com/'));
 assert.ok(hrefs.includes('https://staging.lume.najbuilds.com/account'));
 assert.equal(hrefs.includes('/account'),false);
 assert.equal(hrefs.includes('https://lume.najbuilds.com/'),false);
 assert.equal(hrefs.includes('https://lume.najbuilds.com/account'),false);
 const button=Array.from(host.querySelectorAll('button')).find(node=>node.textContent==='Sign in to administration');
 assert.ok(button);
 await act(async()=>button.click());
 assert.equal(target,'/admin/orders?status=placed');
});

test('admin callback defaults to admin and consumes admin intent only on admin-capable surfaces',async()=>{
 setHost('https://admin.lume.najbuilds.com/auth/callback');
 const {AuthCallback}=modules.customerRoutes;
 const {AuthContext}=modules.authContext;
 const routes=React.createElement(Routes,null,
  React.createElement(Route,{path:'/auth/callback',element:React.createElement(AuthCallback)}),
  React.createElement(Route,{path:'/admin',element:'Admin destination'}),
  React.createElement(Route,{path:'/admin/orders',element:'Preserved admin destination'})
 );
 const value=authValue({user:{id:'fixture'}});
 await mount(React.createElement(AuthContext.Provider,{value},routes),'/auth/callback');
 assert.match(host.textContent,/Admin destination/);
});

test('admin callback restores a validated deep link and clears single-use intent',async()=>{
 setHost('https://admin.lume.najbuilds.com/auth/callback');
 modules.adminIntent.setAdminAuthIntent(dom.window.sessionStorage,'/admin/orders?status=placed#history');
 const {AuthCallback}=modules.customerRoutes;
 const {AuthContext}=modules.authContext;
 const routes=React.createElement(Routes,null,
  React.createElement(Route,{path:'/auth/callback',element:React.createElement(AuthCallback)}),
  React.createElement(Route,{path:'/admin/orders',element:'Preserved admin destination'})
 );
 const value=authValue({user:{id:'fixture'}});
 await mount(React.createElement(AuthContext.Provider,{value},routes),'/auth/callback');
 assert.match(host.textContent,/Preserved admin destination/);
 assert.equal(modules.adminIntent.consumeAdminAuthIntent(dom.window.sessionStorage),null);
});

test('storefront callback neither consumes admin intent nor navigates to an admin route',async()=>{
 setHost('https://lume.najbuilds.com/auth/callback');
 modules.adminIntent.setAdminAuthIntent(dom.window.sessionStorage,'/admin/orders');
 const {AuthCallback}=modules.customerRoutes;
 const {AuthContext}=modules.authContext;
 const routes=React.createElement(Routes,null,
  React.createElement(Route,{path:'/auth/callback',element:React.createElement(AuthCallback)}),
  React.createElement(Route,{path:'/admin/orders',element:'Unexpected admin destination'})
 );
 const value=authValue({user:{id:'customer'}});
 await mount(React.createElement(AuthContext.Provider,{value},routes),'/auth/callback');
 assert.match(host.textContent,/Customer Account/);
 assert.doesNotMatch(host.textContent,/Unexpected admin destination/);
 assert.equal(modules.adminIntent.consumeAdminAuthIntent(dom.window.sessionStorage),'/admin/orders');
});

test('staging admin callback defaults to admin and consumes only validated staging intent',async()=>{
 setHost('https://admin.staging.lume.najbuilds.com/auth/callback');
 const {AuthCallback}=modules.customerRoutes;
 const {AuthContext}=modules.authContext;
 const routes=React.createElement(Routes,null,
  React.createElement(Route,{path:'/auth/callback',element:React.createElement(AuthCallback)}),
  React.createElement(Route,{path:'/admin',element:'Admin destination'}),
  React.createElement(Route,{path:'/admin/orders',element:'Preserved admin destination'})
 );
 const value=authValue({user:{id:'fixture'}});
 await mount(React.createElement(AuthContext.Provider,{value},routes),'/auth/callback');
 assert.match(host.textContent,/Admin destination/);
 if(root)await act(async()=>root.unmount());
 modules.adminIntent.setAdminAuthIntent(dom.window.sessionStorage,'/admin/orders?status=placed#history');
 await mount(React.createElement(AuthContext.Provider,{value},routes),'/auth/callback');
 assert.match(host.textContent,/Preserved admin destination/);
 assert.equal(modules.adminIntent.consumeAdminAuthIntent(dom.window.sessionStorage),null);
});

test('staging storefront callback neither consumes admin intent nor navigates to admin',async()=>{
 setHost('https://staging.lume.najbuilds.com/auth/callback');
 modules.adminIntent.setAdminAuthIntent(dom.window.sessionStorage,'/admin/orders');
 const {AuthCallback}=modules.customerRoutes;
 const {AuthContext}=modules.authContext;
 const routes=React.createElement(Routes,null,
  React.createElement(Route,{path:'/auth/callback',element:React.createElement(AuthCallback)}),
  React.createElement(Route,{path:'/admin/orders',element:'Unexpected admin destination'})
 );
 const value=authValue({user:{id:'customer'}});
 await mount(React.createElement(AuthContext.Provider,{value},routes),'/auth/callback');
 assert.match(host.textContent,/Customer Account/);
 assert.doesNotMatch(host.textContent,/Unexpected admin destination/);
 assert.equal(modules.adminIntent.consumeAdminAuthIntent(dom.window.sessionStorage),'/admin/orders');
});

async function mountGate(pathname){
 if(root)await act(async()=>root.unmount());
 root=createRoot(host);
 await act(async()=>root.render(React.createElement(MemoryRouter,{initialEntries:[pathname]},gateRoutes())));
}
function denied(){return /Administration is not available here/.test(host.textContent??'');}
function adminRendered(){return /Authorized Owner workspace/.test(host.textContent??'');}
function unavailable(){return /not configured for Lumé House/.test(host.textContent??'');}
function invitationRendered(){return /Invitation acceptance surface/.test(host.textContent??'');}

test('staging storefront serves customer routes, denies admin and links only to staging admin',async()=>{
 setHost('https://staging.lume.najbuilds.com/shop');
 await mountGate('/');
 assert.match(host.textContent,/Customer Storefront/);
 assert.equal(robotsMeta(),'noindex,nofollow');
 for(const path of ['/admin','/admin/orders?status=placed&access_token=secret#token=bad','/ADMIN/orders','/%61dmin/orders']){
  setHost('https://staging.lume.najbuilds.com'+path);
  await mountGate(path);
  assert.equal(denied(),true,path);
  assert.equal(adminRendered(),false,path);
  const href=host.querySelector('a.button')?.getAttribute('href')??'';
  assert.match(href,/^https:\/\/admin\.staging\.lume\.najbuilds\.com\/admin/);
  assert.doesNotMatch(href,/^https:\/\/admin\.lume\.najbuilds\.com/);
  assert.doesNotMatch(href,/access_token|token=bad|#/);
  assert.equal(robotsMeta(),'noindex,nofollow');
 }
});

test('staging admin mirrors administrative routing with staging-only storefront links',async()=>{
 setHost('https://admin.staging.lume.najbuilds.com/');
 await mountGate('/');
 assert.equal(adminRendered(),true);
 assert.equal(robotsMeta(),'noindex,nofollow');
 for(const path of ['/admin','/admin/orders?status=placed','/ADMIN/orders','/%61dmin/orders']){
  setHost('https://admin.staging.lume.najbuilds.com'+path);
  await mountGate(path);
  assert.equal(adminRendered(),true,path);
  assert.equal(denied(),false,path);
  assert.equal(robotsMeta(),'noindex,nofollow');
 }
 setHost('https://admin.staging.lume.najbuilds.com/account');
 await mountGate('/account');
 assert.match(host.textContent,/administration only/);
 const href=host.querySelector('a.button')?.getAttribute('href')??'';
 assert.equal(href,'https://staging.lume.najbuilds.com/');
 assert.doesNotMatch(href,/^https:\/\/lume\.najbuilds\.com/);
});

test('production and staging cross-environment redirect destinations never leak',async()=>{
 setHost('https://lume.najbuilds.com/admin/orders?status=placed');
 await mountGate('/admin/orders?status=placed');
 assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://admin.lume.najbuilds.com/admin/orders?status=placed');
 assert.doesNotMatch(host.querySelector('a.button')?.getAttribute('href')??'',/staging/);
 setHost('https://admin.lume.najbuilds.com/account');
 await mountGate('/account');
 assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://lume.najbuilds.com/');
 assert.doesNotMatch(host.querySelector('a.button')?.getAttribute('href')??'',/staging/);
 setHost('https://staging.lume.najbuilds.com/admin/orders?status=placed');
 await mountGate('/admin/orders?status=placed');
 assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://admin.staging.lume.najbuilds.com/admin/orders?status=placed');
 assert.doesNotMatch(host.querySelector('a.button')?.getAttribute('href')??'',/^https:\/\/admin\.lume\.najbuilds\.com/);
 setHost('https://admin.staging.lume.najbuilds.com/account');
 await mountGate('/account');
 assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://staging.lume.najbuilds.com/');
 assert.doesNotMatch(host.querySelector('a.button')?.getAttribute('href')??'',/^https:\/\/lume\.najbuilds\.com/);
});

test('staging invitation routes allow staging admin only and scrub restricted-host fragments',async()=>{
 const fragment='#invite=92000000-0000-4000-8000-000000000001.'+'a'.repeat(64);
 setHost('https://admin.staging.lume.najbuilds.com/invitation'+fragment);
 await mountGate('/invitation'+fragment);
 assert.equal(invitationRendered(),true);
 assert.equal(robotsMeta(),'noindex,nofollow');
 for(const path of ['/invitation','/INVITATION','/%69nvitation','/invitati%6Fn']){
  setHost('https://staging.lume.najbuilds.com'+path+fragment);
  await mountGate(path+fragment);
  assert.equal(invitationRendered(),false,path);
  assert.match(host.textContent,/Invitations are not available here/);
  assert.equal(dom.window.location.hash,'');
  assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://admin.staging.lume.najbuilds.com/invitation');
  assert.doesNotMatch(host.querySelector('a.button')?.getAttribute('href')??'',/^https:\/\/admin\.lume\.najbuilds\.com\/invitation/);
  assert.equal(robotsMeta(),'noindex,nofollow');
 }
});

test('invitation route stays inside the surface gate and honors admin/local host policy',async()=>{
 setHost('https://admin.lume.najbuilds.com/invitation');
 await mountGate('/invitation');
 assert.equal(invitationRendered(),true);
 assert.equal(robotsMeta(),'noindex,nofollow');

 setHost('http://localhost:5173/invitation');
 await mountGate('/invitation');
 assert.equal(invitationRendered(),true);
 assert.equal(robotsMeta(),null);

 setHost('https://lume.najbuilds.com/invitation');
 await mountGate('/invitation');
 assert.equal(invitationRendered(),false);
 assert.match(host.textContent,/Invitations are not available here/);
 assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://admin.lume.najbuilds.com/invitation');
 assert.equal(robotsMeta(),null);

 setHost('https://lume-house-delta.vercel.app/invitation');
 await mountGate('/invitation');
 assert.equal(invitationRendered(),false);
 assert.match(host.textContent,/Invitations are not available here/);
 assert.equal(host.querySelector('a.button'),null);

 setHost('https://evil.example/invitation');
 await mountGate('/invitation');
 assert.equal(invitationRendered(),false);
 assert.equal(unavailable(),true);
 assert.equal(host.querySelector('a.button'),null);
 assert.equal(robotsMeta(),'noindex,nofollow');
});

test('I3 invitation gate matches Router case, encoding and trailing slash semantics',async()=>{
 for(const path of ['/invitation','/invitation/','/INVITATION','/InViTaTiOn/','/%69nvitation','/invitati%6fn','/%49NVITATION/']){
  for(const origin of ['https://admin.lume.najbuilds.com','https://admin.staging.lume.najbuilds.com','http://localhost:5173','https://lume.najbuilds.com','https://staging.lume.najbuilds.com','https://lume-house-delta.vercel.app','https://evil.example']){
   const fragment='#invite=92000000-0000-4000-8000-000000000001.'+'a'.repeat(64);
   setHost(origin+path+fragment);
   // Mount with the fragment after modules have loaded: this models SPA entry
   // without relying on the initial main.tsx capture side effect.
   await mountGate(path+fragment);
   const allowed=origin.includes('admin.lume.')||origin.includes('admin.staging.lume.')||origin.includes('localhost');
   assert.equal(invitationRendered(),allowed,`${origin}${path}`);
   if(!allowed){
    assert.equal(dom.window.location.hash,'');
    assert.match(host.textContent,origin.includes('evil.example')?/not configured/:/Invitations are not available here/);
    assert.equal(host.querySelector('a.button')?.getAttribute('href')??null,origin==='https://lume.najbuilds.com'?'https://admin.lume.najbuilds.com/invitation':origin==='https://staging.lume.najbuilds.com'?'https://admin.staging.lume.najbuilds.com/invitation':null);
   }
  }
 }
});

const malformedAdminPath='/admin/%E0%A4%A';
async function assertMalformedPathOutcome(hostName,expected,mount=()=>mountGate(malformedAdminPath)){
 setHost(hostName+malformedAdminPath);
 await mount();
 assert.equal(denied(),expected.denied,`malformed path must ${expected.denied?'':'not '}deny on ${hostName}`);
 assert.equal(adminRendered(),expected.admin,`malformed path must ${expected.admin?'render':'not render'} admin on ${hostName}`);
 assert.equal(unavailable(),expected.unavailable,`malformed path must ${expected.unavailable?'':'not '}be unavailable on ${hostName}`);
 assert.equal(host.querySelector('a.button')?.getAttribute('href')??null,expected.trustedAdminHref,`malformed path must keep the expected trusted destination on ${hostName}`);
}

test('F01 gate blocks administrative route bypasses across case, encoding and malformed paths',async()=>{
 const storefrontBlocked=['/admin','/admin/orders','/ADMIN/orders','/Admin','/ADMIN','/%61dmin/orders','/%61dmin','/%41dmin/orders','/admin/orders?status=placed#history','/admin/orders?status=placed','/ADMIN/orders?status=placed','/%61dmin/orders?status=placed','/admin/%6Frders','/admin/./orders','/admin/orders/../orders'];
 for(const path of storefrontBlocked){
  setHost('https://lume.najbuilds.com'+path);
  await mountGate(path);
  assert.equal(denied(),true,`storefront should deny ${path}`);
  assert.equal(adminRendered(),false,`storefront should not render admin ${path}`);
  assert.match(host.querySelector('a.button')?.getAttribute('href')??'',/^https:\/\/admin\.lume\.najbuilds\.com\/admin/);
 }
 for(const path of storefrontBlocked){
  setHost('https://staging.lume.najbuilds.com'+path);
  await mountGate(path);
  assert.equal(denied(),true,`staging storefront should deny ${path}`);
  assert.equal(adminRendered(),false,`staging storefront should not render admin ${path}`);
  const href=host.querySelector('a.button')?.getAttribute('href')??'';
  assert.match(href,/^https:\/\/admin\.staging\.lume\.najbuilds\.com\/admin/);
  assert.doesNotMatch(href,/^https:\/\/admin\.lume\.najbuilds\.com/);
 }
 for(const hostName of ['https://lume-house-delta.vercel.app','https://evil.example']){
  for(const path of ['/ADMIN/orders','/%61dmin/orders']){
   setHost(hostName+path);await mountGate(path);
   if(hostName.includes('vercel.app')){assert.equal(denied(),true,`preview should deny ${path}`);assert.equal(host.querySelector('a.button'),null);}else{assert.equal(unavailable(),true,`unknown should deny ${path}`);}
   assert.equal(adminRendered(),false,`should not render admin ${path} on ${hostName}`);
  }
 }
 for(const hostName of ['https://admin.lume.najbuilds.com','https://admin.staging.lume.najbuilds.com']){
  for(const path of ['/admin','/admin/orders','/ADMIN/orders','/%61dmin/orders']){
   setHost(hostName+path);
   await mountGate(path);
   assert.equal(adminRendered(),true,`${hostName} should render ${path}`);
   assert.equal(denied(),false);
  }
 }
 setHost('http://localhost:5173/admin/orders');
 await mountGate('/admin/orders');
 assert.equal(adminRendered(),true);
});

test('F01 administrative lookalikes, traversal escapes and malformed representations fail safely',async()=>{
 setHost('https://lume.najbuilds.com/administrator');
 await mountGate('/administrator');
 assert.equal(denied(),false);
 assert.equal(adminRendered(),false);
 assert.match(host.textContent,/Customer 404/);

 for(const path of ['/admin/%2e%2e/account','/%61dmin/%2e%2e/account','/admin/orders/%2e%2e/%2e%2e/account']){
  setHost('https://lume.najbuilds.com'+path);
  await mountGate(path);
  assert.equal(adminRendered(),false,`traversal must not render admin ${path}`);
  // URL normalization may move it outside /admin; either customer 404 or denied is safe, never admin.
  assert.equal(denied()||/Customer 404/.test(host.textContent??''),true,`safe outcome required for ${path}`);
 }

 for(const path of ['/admin/%2Forders','/%61dmin/%2Forders']){
  setHost('https://lume.najbuilds.com'+path);
  await mountGate(path);
  assert.equal(adminRendered(),false,`encoded separator must not render admin ${path}`);
  assert.equal(denied()||/Customer 404|not configured/.test(host.textContent??''),true,`encoded separator must fail safely ${path}`);
 }

 for(const path of ['/%2561dmin/orders','/%252561dmin/orders','/admin/%252e%252e/account']){
  setHost('https://lume.najbuilds.com'+path);
  await mountGate(path);
  assert.equal(adminRendered(),false,`double/nested encoded must not render admin ${path}`);
  assert.equal(denied()||/Customer 404/.test(host.textContent??''),true,`double/nested encoded must fail safely ${path}`);
 }

 // Malformed percent encoding must produce the exact controlled outcome for each host.
 // No exception is accepted as success: an unexpected mount/render failure propagates and fails the test.
 const malformedCases=[
  ['https://lume.najbuilds.com',{denied:true,admin:false,unavailable:false,trustedAdminHref:'https://admin.lume.najbuilds.com/admin'}],
  ['https://staging.lume.najbuilds.com',{denied:true,admin:false,unavailable:false,trustedAdminHref:'https://admin.staging.lume.najbuilds.com/admin'}],
  ['https://lume-house-delta.vercel.app',{denied:true,admin:false,unavailable:false,trustedAdminHref:null}],
  ['https://evil.example',{denied:false,admin:false,unavailable:true,trustedAdminHref:null}],
  ['https://admin.lume.najbuilds.com',{denied:false,admin:true,unavailable:false,trustedAdminHref:null}],
  ['https://admin.staging.lume.najbuilds.com',{denied:false,admin:true,unavailable:false,trustedAdminHref:null}],
  ['http://localhost:5173',{denied:false,admin:true,unavailable:false,trustedAdminHref:null}],
 ];
 for(const [hostName,expected] of malformedCases)await assertMalformedPathOutcome(hostName,expected);
});

test('F07 rejects an unexpected application exception instead of treating it as route protection',async()=>{
 await assert.rejects(
  assertMalformedPathOutcome('https://lume.najbuilds.com',{denied:true,admin:false,unavailable:false,trustedAdminHref:'https://admin.lume.najbuilds.com/admin'},async()=>{throw new Error('arbitrary application crash');}),
  /arbitrary application crash/
 );
});

test('F02 storefront denial preserves validated admin deep link and strips unsafe params/fragments',async()=>{
 setHost('https://lume.najbuilds.com/admin/orders?status=placed&access_token=secret#token=bad');
 await mountGate('/admin/orders?status=placed&access_token=secret#token=bad');
 const href=host.querySelector('a.button')?.getAttribute('href');
 assert.equal(href,'https://admin.lume.najbuilds.com/admin/orders?status=placed');
 assert.doesNotMatch(href??'',/access_token|secret|token=bad|#/);

 setHost('https://lume.najbuilds.com/ADMIN/orders?query=test&code=oauth');
 await mountGate('/ADMIN/orders?query=test&code=oauth');
 assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://admin.lume.najbuilds.com/admin/orders?query=test');

 setHost('https://lume.najbuilds.com/admin/orders?status=placed');
 await mountGate('/admin/orders?status=placed');
 assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://admin.lume.najbuilds.com/admin/orders?status=placed');

 // Invalid/sensitive-only deep links fall back to admin root.
 setHost('https://lume.najbuilds.com/admin/orders?access_token=secret#refresh_token=bad');
 await mountGate('/admin/orders?access_token=secret#refresh_token=bad');
 assert.equal(host.querySelector('a.button')?.getAttribute('href'),'https://admin.lume.najbuilds.com/admin/orders');

 // Preview/unknown never receive a trusted admin destination.
 setHost('https://lume-house-delta.vercel.app/admin/orders?status=placed');
 await mountGate('/admin/orders?status=placed');
 assert.equal(host.querySelector('a.button'),null);

 // adminReturnPath validation rejects unsafe destinations.
 const {adminReturnPath}=modules.adminIntent;
 for(const bad of ['https://evil.example/admin','//evil.example/admin','/account','/administrator','/admin/../account','/%2e%2e/admin','/admin/%2Forders','\\admin','/admin/orders?token=secret&access_token=x&refresh_token=y&code=z&state=s&id_token=i','javascript:alert(1)']) {
  const out=adminReturnPath(bad);
  assert.equal(out===null||out==='/admin'||out.startsWith('/admin/')||out.startsWith('/admin?'),true,`bad path should be rejected or safely normalized: ${bad}`);
  if(out) assert.doesNotMatch(out,/token=|access_token|refresh_token|code=|state=|id_token/);
 }
 assert.equal(adminReturnPath('/admin/orders?status=placed&query=test&access_token=x'),'/admin/orders?status=placed&query=test');
 assert.equal(adminReturnPath('/admin/orders#access_token=x'),'/admin/orders');
});

test('F03 denial pages expose main landmark, heading, skip link and no customer navigation',async()=>{
 const cases=[
  ['https://lume.najbuilds.com/admin/orders','Administration is not available here.'],
  ['https://admin.lume.najbuilds.com/account','This address is for administration only.'],
  ['https://staging.lume.najbuilds.com/admin/orders','Administration is not available here.'],
  ['https://admin.staging.lume.najbuilds.com/account','This address is for administration only.'],
  ['https://evil.example/','This address is not configured for Lumé House.'],
 ];
 for(const [url,title] of cases){
  setHost(url);
  await mountGate(new URL(url).pathname);
  const mains=host.querySelectorAll('main');
  assert.equal(mains.length,1,`single main for ${url}`);
  assert.equal(mains[0].id,'main');
  assert.equal(mains[0].getAttribute('tabindex'),'-1');
  const h1=host.querySelector('h1');
  assert.equal(h1?.textContent,title);
  const skip=host.querySelector('a.skip-link');
  assert.equal(skip?.getAttribute('href'),'#main');
  assert.equal(skip?.textContent,'Skip to content');
  // No customer navigation/header on denial surfaces.
  assert.equal(host.querySelector('nav[aria-label="Main navigation"]'),null);
  assert.equal(host.querySelector('.site-header'),null);
  // Action links remain keyboard-accessible anchors/buttons.
  for(const a of host.querySelectorAll('a')) assert.ok(a.getAttribute('href'),`anchor missing href for ${url}`);
 }
});

test('F02-R01 local hosts retain shared customer and administrative routing',async()=>{
  const surface=modules.surface;
  for(const origin of ['http://localhost:5173','http://127.0.0.1:5173','http://[::1]:5173']){
    const local=surface.getSurfacePolicy(new URL(origin).hostname);
    assert.equal(surface.usesDedicatedAdminRoutingSurface(local),false,origin);
    assert.equal(surface.usesAdminAuthSurface(local),true,origin);
    assert.equal(surface.usesAdminDefaultSurface(local),false,origin);
    const cases=[
      ['/','Customer Storefront'],
      ['/account','Customer Account'],
      ['/products/example','Customer Product'],
      ['/admin','Authorized Owner workspace'],
      ['/admin/orders','Authorized Owner workspace'],
      ['/invitation','Invitation acceptance surface'],
    ];
    for(const [path,marker] of cases){
      setHost(origin+path);
      await mountGate(path);
      assert.match(host.textContent,new RegExp(marker),`${origin}${path}`);
      assert.doesNotMatch(host.textContent,/administration only|not configured for Lumé House|Administration is not available here/,`${origin}${path}`);
      assert.equal(host.querySelector('#surface-location-probe')?.getAttribute('data-pathname'),path,`${origin}${path} must not redirect`);
      assert.equal(robotsMeta(),null,`${origin}${path}`);
    }
  }
});
