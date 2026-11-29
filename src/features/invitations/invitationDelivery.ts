import { getSupabaseClient } from '../../lib/supabase/client';
import { InvitationError, deliveryLabels, type InvitationRole } from './invitationRepository';
export type InvitationSubmission = {operation_id: string; email: string; role: InvitationRole}|{operation_id: string; id: string; revision: number};
export type InvitationDeliveryReceipt = {id: string; operation_id: string; delivery_state: Exclude<keyof typeof deliveryLabels,'not_requested'>};
export interface InvitationDeliveryTransport {
 submit(bearer: string, input: InvitationSubmission): Promise<InvitationDeliveryReceipt>;
 status(bearer: string, operation: string): Promise<InvitationDeliveryReceipt>;
}
function parse(value: unknown, operation: string): InvitationDeliveryReceipt {
 if(!value||typeof value!=='object')throw new InvitationError('unknown');
 const row=value as Record<string,unknown>;
 if(row.operation_id!==operation||typeof row.id!=='string'||!/^[a-f0-9-]{36}$/.test(row.id)||typeof row.delivery_state!=='string'||row.delivery_state==='not_requested'||!Object.hasOwn(deliveryLabels,row.delivery_state))throw new InvitationError('unknown');
 return {id:row.id,operation_id:operation,delivery_state:row.delivery_state as InvitationDeliveryReceipt['delivery_state']};
}
async function invoke(bearer: string, input: InvitationSubmission|{action:'status';operation_id:string}) {
 try {
  const result=await getSupabaseClient().functions.invoke('invitation-delivery',{headers:{Authorization:`Bearer ${bearer}`},body:input});
  if(result.error){
   const status=result.error.context instanceof Response?result.error.context.status:0;
   throw new InvitationError(status===403?'denied':status===409?'stale':'unknown');
  }
  return parse(result.data,input.operation_id);
 }catch(cause){if(cause instanceof InvitationError)throw cause;throw new InvitationError('unknown');}
}
// No deployment flag: production builds and hosted project configurations have
// no delivery transport. Local UI tests inject an entirely fake provider path.
export function localInvitationDelivery(): InvitationDeliveryTransport|undefined {
 if(!import.meta.env.DEV||typeof window==='undefined'||!['localhost','127.0.0.1'].includes(window.location.hostname))return undefined;
 try {const url=new URL(import.meta.env.VITE_SUPABASE_URL);if(url.protocol!=='http:'||!['localhost','127.0.0.1'].includes(url.hostname))return undefined;}catch{return undefined;}
 return {submit:invoke,status:(bearer,operation_id)=>invoke(bearer,{action:'status',operation_id})};
}
