import { Response, NextFunction } from 'express';
import { AuthRequest } from './auth.middleware';
import { createError } from './error.middleware';
import { UserRole } from '../models/User.model';

const getEffectiveRoles = (user: any): string[] => {
  const set = new Set<string>();
  if (user?.role) set.add(user.role);
  if (Array.isArray(user?.roles)) {
    user.roles.forEach((r: string) => {
      if (r) set.add(r);
    });
  }
  return Array.from(set);
};

export const authorizeRoles = (...allowedRoles: (UserRole | string)[]) => {
  return (req: AuthRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(createError('Authentication required', 401));
    }

    const userRoles = getEffectiveRoles(req.user);

    // Super admin or platform admin has access (tenant middleware still scopes organizationId)
    if (userRoles.includes('super_admin')) {
      return next();
    }

    // Business owner & restaurant_admin can access restaurant-admin endpoints
    if (
      (userRoles.includes('business_owner') || userRoles.includes('restaurant_admin')) &&
      allowedRoles.some((r) =>
        ['admin', 'business_owner', 'restaurant_admin', 'branch_manager'].includes(r as string)
      )
    ) {
      return next();
    }

    // Legacy 'admin' role retains access when 'admin' is allowed (and must still pass tenant isolation)
    if (userRoles.includes('admin') && allowedRoles.includes('admin')) {
      return next();
    }

    const hasAllowedRole = userRoles.some((role) => allowedRoles.includes(role));
    if (hasAllowedRole) {
      return next();
    }

    return next(
      createError(
        `Access denied: role '${req.user.role}' is not authorized for this resource`,
        403
      )
    );
  };
};

export const authorizePermissions = (...requiredPermissions: string[]) => {
  return (req: AuthRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(createError('Authentication required', 401));
    }

    const userRoles = getEffectiveRoles(req.user);
    if (
      userRoles.includes('super_admin') ||
      userRoles.includes('business_owner') ||
      userRoles.includes('restaurant_admin')
    ) {
      return next();
    }

    const userPermissions = (req.user as any).permissions || [];
    if (userPermissions.includes('all')) {
      return next();
    }

    const hasAll = requiredPermissions.every((perm) => userPermissions.includes(perm));
    if (hasAll) {
      return next();
    }

    return next(createError('Access denied: insufficient permission privileges', 403));
  };
};

export const scopeToBranch = (req: AuthRequest, _res: Response, next: NextFunction): void => {
  const branchHeader = req.headers['x-branch-id'] as string;
  const orgHeader = req.headers['x-organization-id'] as string;

  if (branchHeader) {
    (req as any).targetBranchId = branchHeader;
  }
  if (orgHeader) {
    (req as any).targetOrganizationId = orgHeader;
  }

  if (req.user && (req.user as any).branchId) {
    const userRoles = getEffectiveRoles(req.user);
    if (
      !userRoles.includes('super_admin') &&
      !userRoles.includes('business_owner') &&
      !userRoles.includes('restaurant_admin')
    ) {
      (req as any).targetBranchId = (req.user as any).branchId.toString();
    }
  }

  next();
};
