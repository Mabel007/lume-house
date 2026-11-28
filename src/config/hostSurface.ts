export const STOREFRONT_HOST = "lume.najbuilds.com";
export const ADMIN_HOST = "admin.lume.najbuilds.com";
export const STOREFRONT_ORIGIN = `https://${STOREFRONT_HOST}`;
export const ADMIN_ORIGIN = `https://${ADMIN_HOST}`;

export type SurfaceKind = "storefront" | "admin" | "local" | "preview" | "unknown";

export type HostSurfacePolicy = {
  surface: SurfaceKind;
  hostname: string;
  allowStorefront: boolean;
  allowAdmin: boolean;
  noindex: boolean;
};

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const PREVIEW_HOSTNAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.vercel\.app$/;
const POLICY_ORIGIN = "https://surface.invalid";

export function normalizeHostname(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    return new URL(`http://${trimmed}`).hostname.toLowerCase();
  } catch {
    return trimmed;
  }
}

function isLocalHostname(hostname: string): boolean {
  return LOCAL_HOSTNAMES.has(hostname);
}

function isPreviewHostname(hostname: string): boolean {
  return PREVIEW_HOSTNAME.test(hostname);
}

export function getSurfacePolicy(hostname: string): HostSurfacePolicy {
  const normalized = normalizeHostname(hostname);
  if (normalized === STOREFRONT_HOST) {
    return { surface: "storefront", hostname: normalized, allowStorefront: true, allowAdmin: false, noindex: false };
  }
  if (normalized === ADMIN_HOST) {
    return { surface: "admin", hostname: normalized, allowStorefront: false, allowAdmin: true, noindex: true };
  }
  if (isLocalHostname(normalized)) {
    return { surface: "local", hostname: normalized, allowStorefront: true, allowAdmin: true, noindex: false };
  }
  if (isPreviewHostname(normalized)) {
    return { surface: "preview", hostname: normalized, allowStorefront: true, allowAdmin: false, noindex: true };
  }
  return { surface: "unknown", hostname: normalized, allowStorefront: false, allowAdmin: false, noindex: true };
}

export function browserSurfacePolicy(): HostSurfacePolicy {
  // Static/server renders have no browser host; use the shared local policy so
  // existing admin and catalogue tests keep exercising both surfaces.
  if (typeof window === "undefined" || !window.location) return getSurfacePolicy("localhost");
  return getSurfacePolicy(window.location.hostname);
}

/** Local development shares one origin between both surfaces, so admin intent remains valid there. */
export function usesAdminAuthSurface(policy: HostSurfacePolicy): boolean {
  return policy.surface === "admin" || policy.surface === "local";
}

function trustedRelativePath(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  try {
    const url = new URL(value, POLICY_ORIGIN);
    if (url.origin !== POLICY_ORIGIN || !["http:", "https:"].includes(url.protocol)) return "/";
    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
}

export function trustedStorefrontHref(policy: HostSurfacePolicy, path = "/"): string {
  const target = trustedRelativePath(path);
  return policy.surface === "admin" ? `${STOREFRONT_ORIGIN}${target}` : target;
}

export function trustedAdminHref(policy: HostSurfacePolicy, path = "/admin"): string | null {
  const target = trustedRelativePath(path);
  if (policy.allowAdmin) return target;
  if (policy.surface === "storefront") return `${ADMIN_ORIGIN}${target}`;
  return null;
}
