import type { AuthChangeEvent, Session, SupabaseClient } from "@supabase/supabase-js";
import type { SurfaceKind } from "../../config/hostSurface";
export function watchSession(client: SupabaseClient, receive: (event: AuthChangeEvent, session: Session | null) => void, failed: () => void) {
  let active = true;
  let observed = false;
  const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
    observed = true;
    if (active) receive(event, session);
  });
  void client.auth.getSession().then(({ data, error }) => {
    if (!active) return;
    if (error) failed();
    else if (!observed) receive("INITIAL_SESSION", data.session);
  }).catch(() => { if (active) failed(); });
  return () => { active = false; subscription.unsubscribe(); };
}
export function authRedirect(origin: string, configured?: string, surface?: SurfaceKind) {
  let candidate = configured;
  // A storefront-scoped configured callback must not pull an admin or preview
  // sign-in back to another origin; those surfaces always use their own origin.
  if (candidate && (surface === "admin" || surface === "preview")) {
    try {
      const configuredUrl = new URL(candidate, origin);
      if (configuredUrl.origin !== origin || !["http:", "https:"].includes(configuredUrl.protocol)) candidate = undefined;
    } catch {
      candidate = undefined;
    }
  }
  const url = new URL(candidate || "/auth/callback", origin);
  if (url.origin !== origin || !["http:", "https:"].includes(url.protocol)) throw new Error("Invalid sign-in redirect configuration.");
  return url.href;
}
export async function startGoogleSignIn(client: SupabaseClient, redirectTo: string) {
  const { error } = await client.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
  if (error) throw new Error("Google sign-in could not start. Please try again.");
}
