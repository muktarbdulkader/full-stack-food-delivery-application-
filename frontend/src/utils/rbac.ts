export const ADMIN_PORTAL_ROLES = [
  'super_admin',
  'business_owner',
  'restaurant_admin',
  'branch_manager',
  'admin',
  'accountant',
  'inventory_manager',
  'hr_manager',
];

export const PORTAL_ROLE_MATRIX: Record<string, string[]> = {
  '/admin': ADMIN_PORTAL_ROLES,
  '/waiter': ['waiter', 'cashier', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin', 'super_admin'],
  '/cashier': ['cashier', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin', 'super_admin'],
  '/pos': ['cashier', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin', 'super_admin'],
  '/kds': ['chef', 'kitchen_staff', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin', 'super_admin'],
  '/delivery': ['driver', 'delivery_manager', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin', 'super_admin'],
};

export const getDefaultPortalForRole = (role?: string): string => {
  switch (role) {
    case 'waiter':
      return '/waiter';
    case 'cashier':
      return '/cashier';
    case 'chef':
    case 'kitchen_staff':
      return '/kds';
    case 'driver':
    case 'delivery_manager':
      return '/delivery';
    case 'business_owner':
    case 'restaurant_admin':
    case 'branch_manager':
    case 'admin':
    case 'super_admin':
    case 'accountant':
    case 'inventory_manager':
    case 'hr_manager':
      return '/admin';
    default:
      return '/staff/login';
  }
};

export const normalizePortalKey = (pathname: string): string => {
  if (pathname.startsWith('/waiter')) return '/waiter';
  if (pathname.startsWith('/cashier')) return '/cashier';
  if (pathname.startsWith('/kds')) return '/kds';
  if (pathname.startsWith('/delivery')) return '/delivery';
  if (pathname.startsWith('/pos')) return '/pos';
  if (pathname.startsWith('/admin')) return '/admin';
  return pathname;
};

export const canAccessPortal = (roles: string[], pathname: string): boolean => {
  if (!Array.isArray(roles) || roles.length === 0) return false;
  const portalKey = normalizePortalKey(pathname);
  const allowed = PORTAL_ROLE_MATRIX[portalKey];
  if (!allowed) return false;
  return roles.some((r) => allowed.includes(r));
};
