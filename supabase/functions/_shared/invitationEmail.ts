import { escapeHtml } from './email.ts';

export type InvitationMail = { id: string; token: string; email: string; role: 'admin'|'staff'; expires_at: string; claim_id: string };
export type DeliveryOutcome = { state: 'provider_accepted'|'failed'|'unknown'; provider: string|null };
export function invitationMessage(item: InvitationMail, origin: string) {
  const base = new URL(origin);
  if (base.origin !== origin || (base.protocol !== 'https:' && !['http://localhost:5173','http://127.0.0.1:5173'].includes(origin))) throw new Error('INVALID_INVITATION_ORIGIN');
  if (!/^[a-f0-9-]{36}$/.test(item.id) || !/^[a-f0-9]{64}$/.test(item.token) || !['admin','staff'].includes(item.role)) throw new Error('INVALID_INVITATION_MAIL');
  const link = `${origin}/invitation#invite=${item.id}.${item.token}`;
  const role = item.role === 'admin' ? 'Admin' : 'Staff';
  const lines = ['Lumé House', `You are invited to join as ${role}.`,
    `This invitation expires 72 hours after issuance, at ${item.expires_at}.`,
    'Sign in with the invited verified email address, then reopen this link and explicitly accept the invitation.',
    link, 'If you did not expect this invitation, ignore this email. No access is granted unless you accept.'];
  return { subject: `Lumé House — ${role} invitation`, text: lines.join('\n\n'),
    html: `<!doctype html><html lang="en"><head><meta name="referrer" content="no-referrer"></head><body><h1>Lumé House</h1>${lines.slice(1,4).map(line=>`<p>${escapeHtml(line)}</p>`).join('')}<p><a href="${escapeHtml(link)}" rel="noreferrer">Review invitation</a></p><p>${escapeHtml(lines[5])}</p></body></html>` };
}

// No tracking or redirect service is added. Before activation, domain-level
// Resend click tracking MUST be verified disabled (there is no assumed override).
export async function sendInvitation(apiKey: string, sender: string, operation: string, item: InvitationMail, origin: string, request: typeof fetch = fetch): Promise<DeliveryOutcome> {
  const message = invitationMessage(item,origin);
  try {
    const response = await request('https://api.resend.com/emails', {
      method:'POST', signal:AbortSignal.timeout(15000),
      headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json','Idempotency-Key':`lume-invitation-v1-${operation}`},
      body:JSON.stringify({from:sender,to:[item.email],...message}),
    });
    // Only explicit validation/auth/rate-limit rejections are safe to retry.
    // 408, 409, server errors and transport failures may have accepted the mail.
    if ([400,401,403,422,429].includes(response.status)) return {state:'failed',provider:null};
    if (!response.ok) return {state:'unknown',provider:null};
    const value: unknown = await response.json();
    if (value && typeof value==='object' && 'id' in value && typeof value.id==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value.id)) return {state:'provider_accepted',provider:value.id};
  } catch { /* Never retain token-bearing transport errors or response bodies. */ }
  return {state:'unknown',provider:null};
}
