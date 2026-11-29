import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { RecordTime } from '../../components/RecordTime';
import { checkBusinessAccess } from '../admin/businessAccess';
import { getSupabaseClient } from '../../lib/supabase/client';
import { captureInvitationLink, clearInitialInvitationLink, initialInvitationLink, type InvitationLink } from './invitationLink';
import { inspectInvitation, InvitationError, rolePermissions, type InvitationContext } from './invitationRepository';
import './invitations.css';

const recovery='Sign in with the intended Google account, then reopen the original invitation link. For privacy, this page does not keep the link through sign-in or an account change.';
export function InvitationPage(){
  const auth=useAuth();
  const [link,setLink]=useState(()=>initialInvitationLink()??captureInvitationLink());
  const forget=useCallback(()=>setLink(null),[]);
  useEffect(()=>{clearInitialInvitationLink();const discard=()=>setLink(null);window.addEventListener('pagehide',discard);return()=>{window.removeEventListener('pagehide',discard);};},[]);
  return <div className="invitation-page"><a className="skip-link" href="#invitation-main" onClick={event=>{event.preventDefault();document.getElementById('invitation-main')?.focus();}}>Skip to invitation</a><header className="invitation-masthead"><Link to="/" className="brand">Lumé House<span aria-hidden="true">✳</span></Link><span>Business invitation</span></header><main id="invitation-main" tabIndex={-1}><p className="eyebrow">An invitation to work together</p><h1>Your place at Lumé House</h1>{auth.loading?<p role="status">Restoring your session…</p>:<InvitationSession initialLink={link} forget={forget}/>}</main></div>;
}
function InvitationSession({initialLink,forget}:{initialLink:InvitationLink|null;forget:()=>void}){
  const {session,signIn,signOut,error}=useAuth();const identity=session?.user.id??null;
  const [context,setContext]=useState(()=>({link:initialLink,identity}));
  const [starting,setStarting]=useState(false);const [switching,setSwitching]=useState(false);
  const authBusy=useRef(false);
  useEffect(()=>{forget();},[forget]);
  useEffect(()=>{if(context.identity!==identity)queueMicrotask(()=>setContext({link:null,identity}));},[context.identity,identity]);
  useEffect(()=>{
    const discard=()=>{clearInitialInvitationLink();setContext({link:null,identity});};
    const reopen=()=>setContext({link:captureInvitationLink(),identity});
    window.addEventListener('pagehide',discard);window.addEventListener('hashchange',reopen);window.addEventListener('popstate',reopen);
    return()=>{window.removeEventListener('pagehide',discard);window.removeEventListener('hashchange',reopen);window.removeEventListener('popstate',reopen);};
  },[identity]);
  const validIdentity=context.identity===identity;
  async function login(){if(authBusy.current)return;authBusy.current=true;setContext({link:null,identity});setStarting(true);try{await signIn();}finally{authBusy.current=false;setStarting(false);}}
  async function switchAccount(){if(authBusy.current)return;authBusy.current=true;setContext({link:null,identity});setSwitching(false);setStarting(true);try{await signOut();}finally{authBusy.current=false;setStarting(false);}}
  return <><p className="invitation-recovery">{recovery}</p>{session?<p>Signed in as <strong>{session.user.email??'your Google account'}</strong>.</p>:<p>Sign in to check this invitation. Opening a link does not grant business access.</p>}
    {!validIdentity||!context.link?<p role="status">Invitation context is unavailable on this page. Reopen the original link after sign-in. Browser Back or a page reload cannot restore it.</p>:session?<RecipientInvitation key={`${identity}:${context.link.id}`} link={context.link} bearer={session.access_token}/>:null}
    {!session?<button className="button" type="button" disabled={starting} onClick={()=>void login()}>{starting?'Opening Google…':'Sign in with Google'}</button>:<button className="button secondary" type="button" disabled={starting} onClick={()=>setSwitching(true)}>Use another Google account</button>}
    {error&&<p role="alert">{error}</p>}{switching&&<ConfirmDialog title="Use another Google account?" description="Your invitation context will be cleared. Sign in with the intended account, then reopen the original invitation link." confirmLabel="Sign out" onCancel={()=>setSwitching(false)} onConfirm={()=>void switchAccount()}/>}</>;
}
function RecipientInvitation({link,bearer}:{link:InvitationLink;bearer:string}){
  const navigate=useNavigate();const [revision,setRevision]=useState(0);
  const [state,setState]=useState<{bearer:string;phase:'loading'|'ready'|'denied'|'error'|'unknown'|'checking';context?:InvitationContext}>({bearer,phase:'loading'});
  const [confirm,setConfirm]=useState(false);const submitting=useRef(false);const generation=useRef(0);const status=useRef<HTMLDivElement>(null);
  useEffect(()=>{let active=true;const sequence=generation;const request=++sequence.current;void inspectInvitation(bearer,link).then(context=>{if(active&&request===sequence.current)setState({bearer,phase:'ready',context});}).catch(cause=>{if(active&&request===sequence.current)setState({bearer,phase:cause instanceof InvitationError&&cause.kind==='denied'?'denied':'error'});});return()=>{active=false;sequence.current++;};},[bearer,link,revision]);
  useEffect(()=>{if(state.phase!=='loading')status.current?.focus();},[state.phase]);
  const phase=state.bearer===bearer?state.phase:'loading';
  function retry(){setConfirm(false);setState({bearer,phase:'loading'});setRevision(v=>v+1);}
  async function proceed(accept:boolean){
    if(submitting.current||phase!=='ready'||!state.context)return;submitting.current=true;setConfirm(false);const request=++generation.current;setState({bearer,phase:'checking'});
    try{
      if(accept)await inspectInvitation(bearer,link,true);
      if(request!==generation.current)return;
      const access=await checkBusinessAccess(getSupabaseClient(),bearer);
      if(request!==generation.current)return;
      if(access!=='admin'&&access!=='staff'){setState({bearer,phase:'denied'});return;}
      void navigate('/admin',{replace:true});
    }catch(cause){if(request===generation.current)setState({bearer,phase:cause instanceof InvitationError&&cause.kind==='denied'?'denied':accept?'unknown':'error'});}
    finally{submitting.current=false;}
  }
  return <div ref={status} tabIndex={-1} className="invitation-context" aria-live="polite">
    {phase==='loading'||phase==='checking'?<p role="status">{phase==='checking'?'Confirming acceptance and current access…':'Checking your invitation…'}</p>:phase==='denied'?<><h2>Invitation unavailable</h2><p>This link may be invalid, expired or revoked, or this Google account may not match its intended recipient. A confirmed email and current business access are required. No new access is confirmed here.</p><button type="button" className="button secondary" onClick={retry}>Check again</button></>:phase==='error'||phase==='unknown'?<><h2>{phase==='unknown'?'Acceptance outcome unknown':'Invitation check unavailable'}</h2><p>{phase==='unknown'?'The acceptance response was not confirmed. Check invitation status before any retry. We will not assume that access was granted.':'A network or session problem prevented verification. Retry after your session is restored.'}</p><button type="button" className="button secondary" onClick={retry}>{phase==='unknown'?'Check acceptance status':'Retry invitation check'}</button></>:state.context?<><p className="eyebrow">Lumé House / Business</p><h2>{state.context.state==='accepted'?'Invitation already accepted':`You’re invited as ${state.context.role==='admin'?'an Admin':'Staff'}`}</h2><p>{rolePermissions[state.context.role]}</p>{state.context.expires_at&&<p>Valid until <RecordTime value={state.context.expires_at}/></p>}<p>{state.context.state==='accepted'?'Acceptance is recorded. Current access will be checked before entering the workspace.':'Accepting enables the role shown above for your signed-in account.'}</p><button className="button" type="button" onClick={()=>state.context?.state==='accepted'?void proceed(false):setConfirm(true)}>{state.context.state==='accepted'?'Check access and continue':'Review and accept invitation'}</button></>:null}
    {confirm&&phase==='ready'&&<ConfirmDialog title="Accept this invitation?" description={`Accept ${state.context?.role==='admin'?'Admin':'Staff'} access at Lumé House for your currently signed-in account.`} confirmLabel="Accept invitation" onCancel={()=>setConfirm(false)} onConfirm={()=>void proceed(true)}/>}
  </div>;
}
