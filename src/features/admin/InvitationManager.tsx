import { useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { RecordTime } from '../../components/RecordTime';
import { cancelInvitation, deliveryLabels, InvitationError, listInvitations, rolePermissions, type Invitation, type InvitationRole } from '../invitations/invitationRepository';
import '../invitations/invitations.css';
import { localInvitationDelivery, type InvitationDeliveryTransport, type InvitationSubmission } from '../invitations/invitationDelivery';

export function InvitationManager({token,delivery=localInvitationDelivery()}:{token:string;delivery?:InvitationDeliveryTransport}) {
  return <InvitationManagerSession key={token} token={token} delivery={delivery}/>;
}
function InvitationManagerSession({token,delivery}:{token:string;delivery?:InvitationDeliveryTransport}) {
  const [revision,setRevision]=useState(0);
  const [state,setState]=useState<{status:'loading'|'ready'|'error';items:Invitation[];message?:string}>({status:'loading',items:[]});
  const [review,setReview]=useState<Invitation|null>(null);
  const [resend,setResend]=useState<Invitation|null>(null);
  const [recovery,setRecovery]=useState<InvitationSubmission|null>(null);
  const form=useRef<HTMLFormElement>(null);
  const [busy,setBusy]=useState(false);const submitting=useRef(false);const live=useRef(true);
  const [notice,setNotice]=useState('');const [targetRole,setTargetRole]=useState<InvitationRole>('staff');
  const status=useRef<HTMLParagraphElement>(null);
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  useEffect(()=>{let active=true;void listInvitations(token).then(items=>{if(active)setState({status:'ready',items});}).catch(cause=>{if(active)setState({status:'error',items:[],message:cause instanceof InvitationError&&cause.kind==='denied'?'Owner invitation access is unavailable. Private records are hidden.':'Invitations could not be loaded. Retry to check current records.'});});return()=>{active=false;};},[token,revision]);
  useEffect(()=>{if(notice)status.current?.focus();},[notice]);
  function reload(){setReview(null);setResend(null);setState({status:'loading',items:[]});setRevision(v=>v+1);}
  async function submit(input:InvitationSubmission){
    if(!delivery||submitting.current||state.status!=='ready')return;
    submitting.current=true;setBusy(true);setResend(null);setNotice('');setRecovery(input);
    try {
      const result=await delivery.submit(token,input);if(!live.current)return;
      setNotice(`${deliveryLabels[result.delivery_state]}. Recipient acceptance remains separate.`);
      if(['provider_accepted','cancelled','failed'].includes(result.delivery_state)){setRecovery(null);form.current?.reset();}
      reload();
    }catch(cause){if(live.current){
      const kind=cause instanceof InvitationError?cause.kind:'unknown';
      if(kind!=='unknown')setRecovery(null);
      setNotice(kind==='stale'?'This invitation changed. Reload and review before resending.':kind==='denied'?'Owner access was denied. Reload to check your access.':'Submission outcome unknown. Check this operation before another request.');
      setState({status:'error',items:[],message:'Reload invitations to review current records.'});
    }}finally{if(live.current)setBusy(false);submitting.current=false;}
  }
  async function reconcile(){
    if(!delivery||!recovery||submitting.current)return;
    submitting.current=true;setBusy(true);
    try{const result=await delivery.status(token,recovery.operation_id);if(!live.current)return;
      setNotice(`${deliveryLabels[result.delivery_state]}. This check sends no email.`);
      if(['provider_accepted','cancelled','failed'].includes(result.delivery_state))setRecovery(null);
      reload();
    }catch{if(live.current)setNotice('Operation outcome remains unknown. No email was retried. Keep this page open and ask the operator to review.');}
    finally{if(live.current)setBusy(false);submitting.current=false;}
  }
  async function cancel(item:Invitation){
    if(submitting.current)return;submitting.current=true;setBusy(true);setReview(null);setNotice('');
    try{await cancelInvitation(token,item);if(live.current){setNotice('Invitation cancellation confirmed.');reload();}}
    catch(cause){if(live.current){setNotice(cause instanceof InvitationError&&cause.kind==='stale'?'This invitation changed. Reload and review before trying again.':cause instanceof InvitationError&&cause.kind==='denied'?'Owner access was denied. Reload to check your access.':'Cancellation was not confirmed. Reload and review its status before retrying.');setState({status:'error',items:[],message:'Review current invitations before another action.'});}}
    finally{if(live.current)setBusy(false);submitting.current=false;}
  }
  return <section className="invitation-panel" aria-labelledby="invitations-title">
    {state.status==='ready'&&<div className="invitation-owner-note"><h2>Protected business Owner</h2><p>Your Owner identity cannot be invited, replaced or revoked here. Only the protected Owner manages Access.</p></div>}
    <div className="invitation-section-heading"><div><p className="eyebrow">Owner access</p><h2 id="invitations-title">Invitations</h2><p>Access begins only after the intended recipient signs in and explicitly accepts.</p></div><span className="status-pill">72-hour validity</span></div>
    <form ref={form} className="invitation-compose" onSubmit={event=>{event.preventDefault();if(!delivery||recovery)return;const email=String(new FormData(event.currentTarget).get('email')??'').trim();if(email)void submit({operation_id:crypto.randomUUID(),email,role:targetRole});}} aria-describedby="delivery-unavailable">
      <h3>Invite a colleague</h3><label htmlFor="invite-email">Recipient email</label><input id="invite-email" name="email" type="email" required autoComplete="off" maxLength={254} placeholder="colleague@example.com" disabled={!delivery||busy||state.status!=='ready'||!!recovery} aria-describedby="delivery-unavailable"/>
      <label htmlFor="invite-role">Invitation role</label><select id="invite-role" value={targetRole} onChange={event=>setTargetRole(event.target.value as InvitationRole)}><option value="staff">Staff</option><option value="admin">Admin</option></select>
      <p className="invitation-permissions" aria-live="polite">{rolePermissions[targetRole]}</p><button type="submit" className="button" disabled={!delivery||busy||state.status!=='ready'||!!recovery} aria-describedby="delivery-unavailable">Invite {targetRole==='admin'?'Admin':'Staff'}{!delivery?' — unavailable':busy?' — submitting…':''}</button>
      <p id="delivery-unavailable" className="admin-field-help">{delivery?'Local invitation submission is connected. Queued or provider-accepted requests do not prove inbox delivery or recipient acceptance.':'Secure invitation email delivery is not available yet. Creating and resending invitations are disabled until delivery is connected. No email will be sent.'}</p>
    </form>
    <div className="invitation-section-heading"><h3>Invitation records</h3><button type="button" className="button secondary" disabled={busy||state.status==='loading'} onClick={reload}>Refresh invitations</button></div>
    {notice&&<p ref={status} tabIndex={-1} role="status" className="admin-save-notice">{notice}</p>}
    {recovery&&<p role="status">An operation needs review. <button type="button" disabled={busy} onClick={()=>void reconcile()}>Check submission status</button> No automatic retry will occur. If this page is closed, review invitation records and contact the operator before issuing another request.</p>}
    {state.status==='loading'?<p role="status">Loading invitations…</p>:state.status==='error'?<p role="alert">{state.message} <button type="button" disabled={busy} onClick={reload}>Retry invitations</button></p>:state.items.length===0?<p className="invitation-empty">No invitations yet. Existing memberships remain below.</p>:<table className="invitation-table"><caption>Current and previous invitations</caption><thead><tr><th>Recipient</th><th>Role</th><th>Status</th><th>Expires</th><th>Actions</th></tr></thead><tbody>{state.items.map(item=><tr key={item.id}><td data-label="Recipient">{item.email}</td><td data-label="Role">{item.role==='admin'?'Admin':'Staff'}</td><td data-label="Status"><span className="status-pill">{item.state.charAt(0).toUpperCase()+item.state.slice(1)}</span><p>{deliveryLabels[item.delivery_state]}</p></td><td data-label="Expires"><RecordTime value={item.expires_at}/></td><td data-label="Actions">{item.state==='pending'?<div className="invitation-actions"><button type="button" className="button secondary" disabled={busy} onClick={()=>setReview(item)}>Cancel invitation<span className="sr-only"> for {item.email}</span></button><button type="button" className="button secondary" disabled={!delivery||busy||!!recovery||item.delivery_state==='in_progress'||item.delivery_state==='unknown'} aria-describedby="delivery-unavailable" onClick={()=>setResend(item)}>Prepare / resend</button></div>:<span>No pending actions</span>}</td></tr>)}</tbody></table>}
    {review&&<ConfirmDialog title="Cancel this invitation?" description={`Cancel the ${review.role==='admin'?'Admin':'Staff'} invitation for ${review.email}. Its link will no longer grant access.`} confirmLabel="Cancel invitation" onCancel={()=>setReview(null)} onConfirm={()=>void cancel(review)}/>}
    {resend&&<ConfirmDialog title="Resend this invitation?" description={`Create a new link for ${resend.email}. The previous link will stop granting access. Provider acceptance does not confirm inbox delivery.`} confirmLabel="Confirm resend" onCancel={()=>setResend(null)} onConfirm={()=>void submit({operation_id:crypto.randomUUID(),id:resend.id,revision:resend.revision})}/>}
  </section>;
}
