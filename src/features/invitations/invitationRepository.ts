import { getSupabaseClient } from '../../lib/supabase/client';
import { adminDate, adminInteger, adminRecord, adminText, parseAdminRows } from '../admin/adminValidation';
import type { InvitationLink } from './invitationLink';
export type InvitationRole = 'admin' | 'staff';
export const deliveryLabels = {not_requested:'Email not requested',queued:'Email queued',in_progress:'Email request in progress',provider_accepted:'Provider accepted request — inbox delivery unconfirmed',failed:'Email request failed',unknown:'Email outcome unknown — review required',cancelled:'Email request cancelled'} as const;
export type Invitation = { id: string; email: string; role: InvitationRole; state: 'pending'|'accepted'|'revoked'|'expired'; revision: number; expires_at: string; created_at: string; delivery_state: keyof typeof deliveryLabels };
export type InvitationContext = { id: string; role: InvitationRole; state: 'pending'|'accepted'; expires_at?: string; accepted_at?: string };
export class InvitationError extends Error {
  constructor(public readonly kind: 'denied'|'stale'|'unknown') { super('Invitation request could not be confirmed.'); }
}
async function rpc(bearer: string, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  try {
    const {data,error} = await getSupabaseClient().rpc(name,args).setHeader('Authorization',`Bearer ${bearer}`);
    if (error) throw new InvitationError(error.code==='42501'?'denied':error.code==='PT409'?'stale':'unknown');
    return data;
  } catch (cause) { if (cause instanceof InvitationError) throw cause; throw new InvitationError('unknown'); }
}
function role(value: unknown): InvitationRole { if(value!=='admin'&&value!=='staff')throw new InvitationError('unknown');return value; }
export async function listInvitations(bearer: string): Promise<Invitation[]> {
  return parseAdminRows(await rpc(bearer,'owner_list_invitations_v1'),value=>{
    const row=adminRecord(value);
    if(!['pending','accepted','revoked','expired'].includes(row.state as string))throw new InvitationError('unknown');
    const delivery=row.delivery_state??'not_requested';
    if(typeof delivery!=='string'||!Object.hasOwn(deliveryLabels,delivery))throw new InvitationError('unknown');
    return {id:adminText(row.id,36),email:adminText(row.email,254),role:role(row.role),state:row.state as Invitation['state'],revision:adminInteger(row.revision),expires_at:adminDate(row.expires_at),created_at:adminDate(row.created_at),delivery_state:delivery as Invitation['delivery_state']};
  },row=>row.id);
}
export async function cancelInvitation(bearer: string, item: Invitation): Promise<void> {
  const row=adminRecord(await rpc(bearer,'owner_change_invitation_v1',{p_id:item.id,p_revision:item.revision,p_action:'revoke'}));
  if(row.id!==item.id||row.state!=='revoked'||row.revision!==item.revision+1||(row.token!==undefined&&row.token!==null))throw new InvitationError('unknown');
}
export async function inspectInvitation(bearer: string, link: InvitationLink, accept = false): Promise<InvitationContext> {
  const row=adminRecord(await rpc(bearer,'recipient_invitation_v1',{p_id:link.id,p_token:link.token,p_accept:accept}));
  if(row.id!==link.id||(row.state!=='pending'&&row.state!=='accepted')||(accept&&row.state!=='accepted'))throw new InvitationError('unknown');
  return {id:link.id,role:role(row.role),state:row.state,...(row.state==='pending'?{expires_at:adminDate(row.expires_at)}:{accepted_at:adminDate(row.accepted_at)})};
}
export const rolePermissions: Record<InvitationRole,string> = {
  admin:'Manage catalogue, inventory, orders, fulfilment and operational reports. No membership, role or invitation management.',
  staff:'Own profile, restricted dashboard and read-only order summaries. No operational changes, exports or Access management.',
};
