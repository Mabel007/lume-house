import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {createServer} from './helpers/vite.mjs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {crc32,validateProductPng,MAX_IMAGE_BYTES,boundedImageBody} from '../supabase/functions/_shared/productImage.ts';
import {productMediaHandler} from '../supabase/functions/_shared/productMediaHandler.ts';
import {parseProductGallery,moveGalleryImage,resolveProductMedia} from '../src/features/products/productMedia.ts';
import {loadProducts} from '../src/features/products/productRepository.ts';
import {createClient} from '@supabase/supabase-js';
const key='10000000-0000-4000-8000-000000000001.png';
function chunk(type,data){const length=Buffer.alloc(4);length.writeUInt32BE(data.length);const body=Buffer.concat([Buffer.from(type),data]);const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(body));return Buffer.concat([length,body,crc]);}
function png({width=1,height=1,type=6,pixels=Buffer.from([0,10,20,30,255]),extra=false}={}){const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=type;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),...(extra?[chunk('tEXt',Buffer.from('private metadata'))]:[]),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);}
test('PNG validates actual pixels and strips optional metadata',async()=>{const valid=await validateProductPng(png({extra:true}),'image/png');assert.equal(valid.width,1);assert.equal(valid.height,1);assert.deepEqual(Buffer.from(valid.bytes),png());});
test('PNG rejects MIME forgery, corrupt bytes, empty and oversized files',async()=>{for(const [bytes,mime] of [[png(),'image/jpeg'],[Buffer.from('<svg/>'),'image/png'],[Buffer.alloc(0),'image/png'],[Buffer.alloc(MAX_IMAGE_BYTES+1),'image/png'],[png().subarray(0,40),'image/png']])await assert.rejects(validateProductPng(bytes,mime));const corrupt=png();corrupt[40]^=1;await assert.rejects(validateProductPng(corrupt,'image/png'));});
test('PNG bounds decompression, dimensions, filters and supported encodings',async()=>{for(const options of [{width:4097},{width:4000,height:4000},{type:3},{pixels:Buffer.from([5,1,2,3,4])},{pixels:Buffer.alloc(100)},{pixels:Buffer.alloc(1)}])await assert.rejects(validateProductPng(png(options),'image/png'));});
test('bounded body rejects oversized streamed requests without trusting content-length',async()=>{await assert.rejects(boundedImageBody(new Request('https://fixture.invalid',{method:'POST',body:new Uint8Array(MAX_IMAGE_BYTES+1)})));assert.deepEqual(Buffer.from(await boundedImageBody(new Request('https://fixture.invalid',{method:'POST',body:png()}))),png());});
function fixture(options={}){
 const calls=[],removed=[];let checks=0,uploads=0,uploadedKey=null;
 const factory=(_url,credential)=>({
  auth:{getUser:async()=>({data:{user:options.invalidJwt?null:{id:'synthetic-unit-only'}},error:null})},
  rpc:async(name,args)=>{
   calls.push(name);
   if(name==='is_business_admin'){
    checks++;
    if(options.revokedAfterUpload&&checks===3)return {data:false,error:null};
    if(options.recheckError&&checks===3)return {data:null,error:{code:'transport'}};
    return {data:options.denied?false:options.revoked?checks===1:options.expiredDuringUpload||options.revokedAfterUpload?checks<=2:true,error:null};
   }
   if(name==='catalogue_media_visible_v1')return {data:options.visible??true,error:null};
   assert.equal(credential,'fixture-service');
   return {data:null,error:options.registryFail?{code:'fixture'}:null,args};
  },
  storage:{from:bucket=>{
   assert.equal(bucket,'product-media');
   return {
    upload:async(path,bytes,settings)=>{
     calls.push('upload');uploadedKey=path;
     assert.match(path,/^[0-9a-f-]+\.png$/);
     assert.equal(settings.upsert,false);
     assert.deepEqual(Buffer.from(bytes),png());
     return {error:options.failOnce&&uploads++===0?{code:'fixture'}:null};
    },
    remove:async(keys)=>{
     calls.push('remove');removed.push(...keys);
     if(options.cleanupError)return {error:{code:'fixture'}};
     if(options.cleanupThrows)throw new Error('cleanup crash');
     return {error:null};
    },
    download:async()=>{calls.push('download');return {data:new Blob([png()]),error:null};}
   };
  }}
 });
 const handler=productMediaHandler({url:'https://fixture.invalid',anonKey:'fixture-public',serviceKey:'fixture-service',origins:['https://web.invalid']},factory);
 return {handler,calls,removed,uploadedKey:()=>uploadedKey};
}
const uploadRequest=(headers={})=>new Request('https://fixture.invalid/product-media?filename=../../evil.svg',{method:'POST',headers:{Authorization:'Bearer synthetic-unit-only','Content-Type':'image/png',...headers},body:png()});
test('upload denies anonymous, invalid identity, non-admin and revoked membership before Storage',async()=>{for(const options of [{invalidJwt:true},{denied:true},{revoked:true}]){const {handler,calls,removed}=fixture(options);assert.ok([401,403].includes((await handler(uploadRequest())).status));assert.ok(!calls.includes('upload'));assert.deepEqual(removed,[]);}const {handler,calls,removed}=fixture();assert.equal((await handler(uploadRequest({Authorization:''}))).status,401);assert.deepEqual(calls,[]);assert.deepEqual(removed,[]);});
test('upload ignores filenames, validates content and registers only server-generated keys',async()=>{const {handler,calls,removed}=fixture();const response=await handler(uploadRequest());assert.equal(response.status,201);assert.match((await response.json()).path,/^[0-9a-f-]+\.png$/);assert.deepEqual(calls,['is_business_admin','is_business_admin','upload','is_business_admin','register_product_image_v1']);assert.deepEqual(removed,[]);assert.equal((await handler(uploadRequest({'Content-Type':'image/svg+xml'}))).status,400);});
test('upload failure permits explicit retry; unconfirmed registry never publishes',async()=>{const {handler,removed}=fixture({failOnce:true});assert.equal((await handler(uploadRequest())).status,503);assert.deepEqual(removed,[]);assert.equal((await handler(uploadRequest())).status,201);assert.deepEqual(removed,[]);const failure=fixture({registryFail:true});assert.equal((await failure.handler(uploadRequest())).status,503);assert.ok(!failure.calls.includes('download'));assert.deepEqual(failure.removed,[]);assert.ok(!failure.calls.includes('remove'));});
test('public serving requires visible active-product reference; traversal and deletion denied',async()=>{const missing=fixture({visible:false});assert.equal((await missing.handler(new Request('https://fixture.invalid/product-media?key='+key))).status,404);assert.ok(!missing.calls.includes('download'));const {handler}=fixture();assert.equal((await handler(new Request('https://fixture.invalid/product-media?key=../evil.png'))).status,404);assert.equal((await handler(new Request('https://fixture.invalid/product-media',{method:'DELETE'}))).status,405);const image=await handler(new Request('https://fixture.invalid/product-media?key='+key));assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/png');assert.equal(image.headers.get('cache-control'),'no-store');assert.deepEqual(Buffer.from(await image.arrayBuffer()),png());});
test('gallery validates ordering and makes primary selection deterministic',()=>{const rows=parseProductGallery([{source:'storage',path:key,position:1},{source:'static',path:'/images/mug.svg',position:0}]);const moved=moveGalleryImage(rows,1,0);assert.equal(moved[0].path,key);assert.equal(rows[0].path,'/images/mug.svg');assert.deepEqual(moved.map(row=>row.position),[0,1]);assert.throws(()=>parseProductGallery([{...rows[0],position:1}]));assert.throws(()=>parseProductGallery([{...rows[0],path:'/images/../evil.svg'}]));assert.throws(()=>parseProductGallery([rows[0],{...rows[0],position:1}]));});
test('mobile resolver produces absolute static and uploaded URLs without privileged credentials',()=>{assert.equal(resolveProductMedia({source:'static',path:'/images/mug.svg',position:0},'https://api.invalid','https://web.invalid'), 'https://web.invalid/images/mug.svg');assert.equal(resolveProductMedia({source:'storage',path:key,position:0},'https://api.invalid','https://web.invalid'), 'https://api.invalid/functions/v1/product-media?key='+key);assert.throws(()=>resolveProductMedia({source:'static',path:'/images/mug.svg',position:0},'https://api.invalid','http://unsafe.invalid'));});
test('catalogue uses gallery primary on cards and retains legacy fallback before migration',async()=>{
 const row={id:'fixture',name:'Test piece',description:'Product description',category:'Home',price_cents:100,currency:'NLE',image_path:'/images/mug.svg',background_color:'#ffffff',active:true};
 let fallback=false,requests=0;
 const client=createClient('https://api.invalid','synthetic-public-unit-key',{auth:{persistSession:false},global:{fetch:async(input)=>{const url=new URL(String(input));if(url.pathname.endsWith('product_variants'))return new Response(JSON.stringify({code:'PGRST205'}),{status:404,headers:{'Content-Type':'application/json'}});requests++;if(fallback&&url.searchParams.get('select').includes('product_images'))return new Response(JSON.stringify({code:'PGRST200'}),{status:400,headers:{'Content-Type':'application/json'}});return new Response(JSON.stringify([{...row,...(!fallback?{product_images:[{source:'storage',path:key,position:0},{source:'static',path:'/images/mug.svg',position:1}]}:{})}]),{headers:{'Content-Type':'application/json'}});}}});
 const [product]=await loadProducts(client,'NLE',new AbortController().signal);assert.equal(product.image,'https://api.invalid/functions/v1/product-media?key='+key);assert.equal(product.gallery[1],row.image_path);
 fallback=true;requests=0;const [legacy]=await loadProducts(client,'NLE',new AbortController().signal);assert.equal(legacy.image,row.image_path);assert.equal(legacy.gallery,undefined);assert.equal(requests,2);
});
let server;
before(async()=>{server=await createServer({configFile:false,envDir:false,server:{middlewareMode:true,hmr:false}});});
after(async()=>server.close());
test('gallery renders accessible primary controls and legacy fallback',async()=>{const {ProductGallery}=await server.ssrLoadModule('/src/features/products/ProductGallery.tsx');const product={name:'Test piece',image:'/images/mug.svg',color:'#ffffff'};const legacy=renderToStaticMarkup(React.createElement(ProductGallery,{product}));assert.match(legacy,/src="\/images\/mug.svg"/);assert.doesNotMatch(legacy,/aria-pressed/);const gallery=renderToStaticMarkup(React.createElement(ProductGallery,{product:{...product,gallery:['/images/mug.svg','/images/arch-vase.webp']}}));assert.match(gallery,/aria-pressed="true"/);assert.match(gallery,/View image 2 of 2/);assert.match(gallery,/Primary/);});

test('expiry during upload cleans only the generated object and prevents registration and success',async()=>{const {handler,calls,removed,uploadedKey}=fixture({expiredDuringUpload:true});assert.equal((await handler(uploadRequest())).status,403);assert.ok(calls.includes('upload'));assert.ok(!calls.includes('register_product_image_v1'));assert.ok(!calls.includes('download'));assert.deepEqual(removed,[uploadedKey()]);assert.equal(calls.filter(name=>name==='remove').length,1);});
test('post-upload revocation, recheck errors and cleanup failures preserve denial without registry mutation',async()=>{
 for(const options of [{revokedAfterUpload:true},{recheckError:true},{revokedAfterUpload:true,cleanupError:true},{revokedAfterUpload:true,cleanupThrows:true}]){
  const {handler,calls,removed,uploadedKey}=fixture(options);
  const response=await handler(uploadRequest());
  assert.equal(response.status,403);
  assert.equal((await response.json()).error,'ADMIN_REQUIRED');
  assert.deepEqual(removed,[uploadedKey()]);
  assert.equal(calls.filter(name=>name==='remove').length,1);
  assert.ok(!calls.includes('register_product_image_v1'));
  assert.ok(!calls.includes('download'));
 }
});
