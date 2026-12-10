import { createClient } from '@supabase/supabase-js';
import { sendInvitation } from './invitationEmail.ts';
import { dispatchInvitationOperation, deliveryReceipt } from './invitationDispatcher.ts';

export type InvitationDeliveryConfig = { enabled: boolean; url: string; anonKey: string; serviceKey: string; encryptionKey: string; keyVersion?: string; environment: string; project: string; origin: string; apiKey: string; sender: string };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function invitationDeliveryHandler(config: InvitationDeliveryConfig, factory: typeof createClient = createClient, provider: typeof sendInvitation = sendInvitation) {
  return async (request: Request): Promise<Response> => {
    const origin=request.headers.get('Origin');
    const headers={'Content-Type':'application/json','Cache-Control':'no-store',Vary:'Origin',...(origin===config.origin?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info','Access-Control-Allow-Methods':'POST,OPTIONS'}:{})};
    const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
    if(origin&&origin!==config.origin)return reply({error:'ORIGIN_NOT_ALLOWED'},403);
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
    if(request.method!=='POST')return reply({error:'METHOD_NOT_ALLOWED'},405);
    // No hosted or real-email activation in this local slice. Runtime entrypoint
    // is hard-disabled; dependency-injected local tests exercise enabled paths.
    if(!config.enabled)return reply({error:'DELIVERY_UNAVAILABLE'},503);
    try {
      if(config.encryptionKey.length<32||!config.apiKey||!config.sender) return reply({error:'DELIVERY_UNAVAILABLE'},503);
      const expectedUrl=config.environment==='local'? /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(config.url):config.url===`https://${config.project}.supabase.co`;
      if(!expectedUrl||!['local','staging','production'].includes(config.environment))return reply({error:'DELIVERY_UNAVAILABLE'},503);
      const authorization=request.headers.get('Authorization')??'';
      if(!/^Bearer .+/i.test(authorization))return reply({error:'AUTH_REQUIRED'},401);
      const options={auth:{persistSession:false,autoRefreshToken:false}};
      const caller=factory(config.url,config.anonKey,{...options,global:{headers:{Authorization:authorization}}});
      const identity=await caller.auth.getUser(authorization.slice(7));
      if(identity.error||!identity.data.user)return reply({error:'AUTH_REQUIRED'},401);
      // Calls the actual v3 guard before crossing the privileged boundary.
      const authorized=await caller.rpc('owner_invitation_delivery_v1');
      if(authorized.error)return reply({error:'OWNER_REQUIRED'},403);
      if(Number(request.headers.get('Content-Length'))>2048)return reply({error:'INVALID_REQUEST'},400);
      const reader=request.body?.getReader();if(!reader)return reply({error:'INVALID_REQUEST'},400);
      const chunks:Uint8Array[]=[];let bytes=0;
      for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>2048){await reader.cancel();return reply({error:'INVALID_REQUEST'},400);}chunks.push(part.value);}
      const input=new Uint8Array(bytes);let offset=0;for(const chunk of chunks){input.set(chunk,offset);offset+=chunk.length;}
      const raw=new TextDecoder().decode(input);
      let body:Record<string,unknown>;
      try {const parsed:unknown=JSON.parse(raw);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error();body=parsed as Record<string,unknown>;}catch{return reply({error:'INVALID_REQUEST'},400);}
      // Exact input allowlist rejects forged actors/authority and secret fields.
      if(Object.keys(body).some(key=>!['action','operation_id','email','role','id','revision'].includes(key))||typeof body.operation_id!=='string'||!uuid.test(body.operation_id))return reply({error:'INVALID_REQUEST'},400);
      if(body.action!==undefined){
        if(body.action!=='status'||Object.keys(body).length!==2)return reply({error:'INVALID_REQUEST'},400);
        const admin=factory(config.url,config.serviceKey,options);
        const current=await admin.rpc('invitation_delivery_status_v1',{p_operation:body.operation_id,p_environment:config.environment,p_project:config.project});
        if(current.error||!current.data)return reply({error:'DELIVERY_UNCONFIRMED'},503);
        const safe=deliveryReceipt(current.data);if(safe.operation_id!==body.operation_id)return reply({error:'DELIVERY_UNCONFIRMED'},503);
        return reply(safe);
      }
      if(body.id===undefined){if(typeof body.email!=='string'||body.email.trim().length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())||!['admin','staff'].includes(String(body.role))||body.revision!==undefined)return reply({error:'INVALID_REQUEST'},400);}
      else if(typeof body.id!=='string'||!uuid.test(body.id)||!Number.isSafeInteger(body.revision)||Number(body.revision)<1||body.email!==undefined||body.role!==undefined)return reply({error:'INVALID_REQUEST'},400);
      const admin=factory(config.url,config.serviceKey,options);
      const queued=await admin.rpc('queue_invitation_delivery_v1',{p_actor:identity.data.user.id,p_environment:config.environment,p_project:config.project,p_operation:body.operation_id,p_email:body.email??null,p_role:body.role??null,p_id:body.id??null,p_revision:body.revision??null,p_key:config.encryptionKey,p_key_version:config.keyVersion??'v1'});
      if(queued.error)return reply({error:queued.error.code==='42501'?'OWNER_REQUIRED':queued.error.code==='PT409'?'INVITATION_CONFLICT':'INVITATION_UNAVAILABLE'},queued.error.code==='42501'?403:queued.error.code==='PT409'?409:503);
      const safe=deliveryReceipt(queued.data);
      // One attempt per explicit request. Repeating an operation cannot create
      // another job, rotate again or retry an ambiguous/successful provider call.
      return reply(await dispatchInvitationOperation(admin,config,safe,config.encryptionKey,config.keyVersion??'v1',provider));
    } catch {return reply({error:'DELIVERY_UNCONFIRMED'},503);}
  };
}
