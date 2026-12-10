import { matchRoutes } from 'react-router-dom';
import { browserSurfacePolicy } from '../../config/hostSurface';

export type InvitationLink = { id: string; token: string };
export const INVITATION_PATH = '/invitation';
const invitationRoutes = [{ path: INVITATION_PATH }];
const pattern = /^#invite=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{64})$/i;

// Use the Router's matcher for both bootstrap and the surface gate. Reject
// malformed/nested encoding before matching; never decode a path repeatedly.
export function isInvitationRoute(pathname: string): boolean {
  try {
    if (decodeURIComponent(pathname).includes('%')) return false;
  } catch { return false; }
  return matchRoutes(invitationRoutes, { pathname }) !== null;
}

// Browser memory only. Scrub before the router or Supabase client is created.
export function captureInvitationLink(): InvitationLink | null {
  const { pathname, search, hash } = window.location;
  const invitation = isInvitationRoute(pathname);
  // Discard misplaced capabilities too, without turning lookalikes or malformed
  // paths into an invitation route. Ordinary customer fragments are unaffected.
  if (!invitation && !/^#invite=/i.test(hash)) return null;
  const match = invitation && !search && pattern.exec(hash);
  const clean = new URL(window.location.href);
  if (invitation) clean.pathname = INVITATION_PATH;
  clean.search = '';
  clean.hash = '';
  // An absolute same-origin URL also handles paths beginning with // without
  // interpreting them as a cross-origin, protocol-relative destination.
  window.history.replaceState(window.history.state, '', clean.href);
  if (!browserSurfacePolicy().allowAdmin) return null;
  return match ? { id: match[1].toLowerCase(), token: match[2].toLowerCase() } : null;
}
let initialLink = typeof window === 'undefined' ? null : captureInvitationLink();
export function initialInvitationLink() { return initialLink; }
export function clearInitialInvitationLink() { initialLink = null; }
