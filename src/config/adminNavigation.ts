export const adminNavigation = [
  { path: '/admin', title: 'Overview', summary: 'Your workspace', description: 'A clear place to manage the day-to-day work of Lumé House.' },
  { path: '/admin/orders', title: 'Orders', summary: 'Customer orders', description: 'Review orders and manage their fulfilment with trusted operations.' },
  { path: '/admin/products', title: 'Catalogue', summary: 'Products and variants', description: 'Manage products, variants and reviewed imagery for the storefront.' },
  { path: '/admin/inventory', title: 'Inventory', summary: 'Stock and adjustments', description: 'Review stock and record actual inventory changes.' },
  { path: '/admin/memberships', title: 'Access', summary: 'Admin memberships', description: 'Review administration memberships and their recorded history.' },
  { path: '/admin/profile', title: 'Profile', summary: 'Your admin account', description: 'Review your sign-in identity, administration access and account security.' },
] as const;

function decodePathname(pathname: string): string {
  try { return decodeURI(pathname); } catch { return pathname; }
}

export function isAdminRoute(pathname: string): boolean {
  const path = decodePathname(pathname).replace(/\/+$/, '') || '/';
  return /^\/admin(?:\/|$)/i.test(path);
}

export function adminSection(pathname: string) {
  const path = decodePathname(pathname).replace(/\/+$/, '') || '/';
  const normalized = /^\/admin(?:\/|$)/i.test(path) ? path.replace(/^\/admin/i, '/admin') : path;
  const comparable = normalized.toLowerCase();
  return adminNavigation.find(section => section.path === comparable || (section.path === '/admin/orders' && /^\/admin\/orders\/[^/]+$/i.test(normalized)));
}
