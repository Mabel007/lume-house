import type { ReactNode } from "react";
import { Navigate, Outlet, useLocation, useMatch } from "react-router-dom";
import { browserSurfacePolicy, trustedAdminHref, trustedStorefrontHref } from "../config/hostSurface";
import { adminReturnPath } from "../features/auth/adminAuthIntent";

function SurfaceNotice({ eyebrow, title, children, href, label }: {
  eyebrow: string;
  title: string;
  children: ReactNode;
  href?: string;
  label?: string;
}) {
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <main id="main" tabIndex={-1} className="wrap page-section">
        <section className="empty-state">
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
          {children}
          {href && label && <a className="button" href={href}>{label}</a>}
        </section>
      </main>
    </>
  );
}

export function SurfaceRouteGate() {
  const policy = browserSurfacePolicy();
  const { pathname, search, hash } = useLocation();
  const path = pathname.replace(/\/+$/, "") || "/";
  const adminRoute = !!useMatch("/admin/*");
  const callbackRoute = path === "/auth/callback";

  if (!policy.allowStorefront && !policy.allowAdmin) {
    return (
      <SurfaceNotice eyebrow="Surface unavailable" title="This address is not configured for Lumé House.">
        <p>Use the established storefront address for shopping and account access.</p>
      </SurfaceNotice>
    );
  }

  if (policy.surface === "admin") {
    if (path === "/") return <Navigate to="/admin" replace />;
    if (adminRoute || callbackRoute) return <Outlet />;
    return (
      <SurfaceNotice
        eyebrow="Administration"
        title="This address is for administration only."
        href={trustedStorefrontHref(policy)}
        label="Visit the storefront"
      >
        <p>Administrative workspaces are available under /admin.</p>
      </SurfaceNotice>
    );
  }

  if (adminRoute && !policy.allowAdmin) {
    const safePath = adminReturnPath(pathname + search + hash) ?? "/admin";
    const href = trustedAdminHref(policy, safePath);
    return (
      <SurfaceNotice
        eyebrow="Administration"
        title="Administration is not available here."
        href={href ?? undefined}
        label={href ? "Go to administration" : undefined}
      >
        <p>Customer shopping and account services remain available on this storefront.</p>
      </SurfaceNotice>
    );
  }

  return <Outlet />;
}
