import { sendInvitation, type InvitationMail } from './invitationEmail.ts';

export interface DeliveryClient { rpc(name: string, args: Record<string, unknown>): PromiseLike<{data: unknown; error: unknown}> }
export type DispatchConfig = {environment: string; project: string; origin: string; apiKey: string; sender: string};
export type DeliveryReceipt = {id: string; operation_id: string; delivery_state: string};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function deliveryReceipt(value: unknown): DeliveryReceipt {
 if(!value||typeof value!=='object')throw new Error('INVALID_RECEIPT');
 const row=value as Record<string,unknown>;
 if(typeof row.id!=='string'||!uuid.test(row.id)||typeof row.operation_id!=='string'||!uuid.test(row.operation_id)||!['queued','in_progress','provider_accepted','failed','unknown','cancelled'].includes(String(row.delivery_state)))throw new Error('INVALID_RECEIPT');
 return {id:row.id,operation_id:row.operation_id,delivery_state:String(row.delivery_state)};
}
export async function dispatchInvitationOperation(client: DeliveryClient, config: DispatchConfig, safe: DeliveryReceipt, key: string, version: string, provider: typeof sendInvitation = sendInvitation): Promise<DeliveryReceipt> {
 const unknown={...safe,delivery_state:'unknown'};
 const binding={p_environment:config.environment,p_project:config.project};
 const status=async()=>{
  try {const current=await client.rpc('invitation_delivery_status_v1',{p_operation:safe.operation_id,...binding});
   if(current.error||!current.data)return unknown;
   const row=deliveryReceipt(current.data);return row.id===safe.id&&row.operation_id===safe.operation_id?row:unknown;
  }catch{return unknown;}
 };
 try {
  const claimed=await client.rpc('claim_invitation_delivery_v1',{p_operation:safe.operation_id,p_key:key,p_key_version:version,...binding});
  if(claimed.error)return unknown;
  if(!claimed.data)return status();
  const mail=claimed.data as InvitationMail;
  if(mail.id!==safe.id||!uuid.test(mail.claim_id)||!Number.isFinite(Date.parse(mail.expires_at)))return unknown;
  const ready=await client.rpc('prepare_invitation_dispatch_v1',{p_operation:safe.operation_id,p_claim:mail.claim_id,...binding});
  if(ready.error)return unknown;
  if(ready.data!==true)return status();
  if(Date.parse(mail.expires_at)<=Date.now()+15000){
   await client.rpc('finish_invitation_delivery_v1',{p_operation:safe.operation_id,p_claim:mail.claim_id,p_outcome:'unknown',p_provider:null});return unknown;
  }
  let outcome: Awaited<ReturnType<typeof sendInvitation>>;
  try{outcome=await provider(config.apiKey,config.sender,safe.operation_id,mail,config.origin);}catch{outcome={state:'unknown',provider:null};}
  const finished=await client.rpc('finish_invitation_delivery_v1',{p_operation:safe.operation_id,p_claim:mail.claim_id,p_outcome:outcome.state,p_provider:outcome.provider});
  return finished.error||finished.data!==true?unknown:{...safe,delivery_state:outcome.state};
 }catch{return unknown;}
}

// Dependency-injected local worker. No runtime/scheduler/credentials are loaded.
// Missing retired keys leave queued work intact for operator action. Definite
// failures require an explicit Owner retry; unknown jobs are never inventoried.
export async function dispatchInvitationQueue(client: DeliveryClient, config: DispatchConfig, keys: Readonly<Record<string,string>>, provider: typeof sendInvitation = sendInvitation): Promise<{examined: number; processed: number; unavailableKeys: number}> {
 const list=await client.rpc('pending_invitation_delivery_v1',{p_environment:config.environment,p_project:config.project,p_limit:10});
 if(list.error||!Array.isArray(list.data)||list.data.length>10)throw new Error('QUEUE_UNAVAILABLE');
 let processed=0,unavailableKeys=0;
 for(const value of list.data){
  if(!value||typeof value!=='object')throw new Error('QUEUE_UNAVAILABLE');
  const row=value as Record<string,unknown>;
  if(typeof row.operation_id!=='string'||!uuid.test(row.operation_id)||typeof row.key_version!=='string'||!/^[a-z0-9_-]{1,32}$/.test(row.key_version))throw new Error('QUEUE_UNAVAILABLE');
  const key=keys[row.key_version];if(!key||key.length<32){unavailableKeys++;continue;}
  const current=await client.rpc('invitation_delivery_status_v1',{p_operation:row.operation_id,p_environment:config.environment,p_project:config.project});
  if(current.error||!current.data)continue;
  const safe=deliveryReceipt(current.data);if(safe.operation_id!==row.operation_id||safe.delivery_state!=='queued')continue;
  await dispatchInvitationOperation(client,config,safe,key,row.key_version,provider);processed++;
 }
 return {examined:list.data.length,processed,unavailableKeys};
}
