import { Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from './auth.middleware';
import { createError } from './error.middleware';
import { Branch } from '../models/Branch.model';

export interface TenantScopedRequest extends AuthRequest {
  tenantScope?: {
    organizationId?: mongoose.Types.ObjectId;
    branchId?: mongoose.Types.ObjectId;
  };
}

/**
 * Enforces strict multi-tenant isolation.
 * Guarantees that a user from Restaurant A can NEVER view or mutate records from Restaurant B.
 * Never trusts frontend-supplied organizationId to grant access.
 */
export const enforceTenantIsolation = async (
  req: TenantScopedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user) {
      return next(createError('Authentication required', 401));
    }

    const user = req.user as any;
    const effectiveRoles: string[] = Array.from(
      new Set([user.role, ...(Array.isArray(user.roles) ? user.roles : [])])
    );

    // Super Admin has platform-wide override capability when explicitly passing x-organization-id
    if (effectiveRoles.includes('super_admin')) {
      const targetOrg = (req.headers['x-organization-id'] as string) || (req.query?.organizationId as string);
      const targetBranch = (req.headers['x-branch-id'] as string) || (req.query?.branchId as string);
      req.tenantScope = {
        organizationId:
          targetOrg && mongoose.Types.ObjectId.isValid(targetOrg)
            ? new mongoose.Types.ObjectId(targetOrg)
            : user.organizationId,
        branchId:
          targetBranch && mongoose.Types.ObjectId.isValid(targetBranch)
            ? new mongoose.Types.ObjectId(targetBranch)
            : user.branchId,
      };
      return next();
    }

    // Every tenant user MUST belong to an organization
    if (!user.organizationId) {
      return next(createError('Access denied: user is not bound to a restaurant organization', 403));
    }

    const userOrgId = user.organizationId.toString();

    // IDOR Protection: reject if client attempts to pass a foreign organizationId in body, query, or header
    const requestedOrg =
      req.body?.organizationId ||
      (req.query?.organizationId as string) ||
      (req.headers['x-organization-id'] as string);

    if (requestedOrg && requestedOrg.toString() !== userOrgId) {
      return next(
        createError('Access denied: cross-tenant organization access violation', 403)
      );
    }

    const isOrgAdmin = effectiveRoles.some((r) =>
      ['business_owner', 'restaurant_admin', 'admin'].includes(r)
    );
    const assignedBranchIds: string[] = Array.isArray(user.assignedBranches)
      ? user.assignedBranches.map((b: any) => b.toString())
      : [];

    let resolvedBranchId: mongoose.Types.ObjectId | undefined = user.branchId;

    const requestedBranch =
      (req.headers['x-branch-id'] as string) ||
      (req.query?.branchId as string) ||
      req.body?.branchId;

    if (requestedBranch && requestedBranch !== 'all') {
      if (!mongoose.Types.ObjectId.isValid(requestedBranch)) {
        return next(createError('Invalid branch identifier', 400));
      }

      // Verify requested branch belongs to the caller's organization
      const branchDoc = await Branch.findOne({
        _id: requestedBranch,
        organizationId: user.organizationId,
      })
        .select('_id')
        .lean();

      if (!branchDoc) {
        return next(
          createError('Access denied: target branch does not belong to your organization', 403)
        );
      }

      if (isOrgAdmin || assignedBranchIds.includes(requestedBranch)) {
        resolvedBranchId = branchDoc._id;
      } else if (user.branchId && user.branchId.toString() !== requestedBranch) {
        return next(
          createError('Access denied: you are not authorized for this branch', 403)
        );
      } else {
        resolvedBranchId = branchDoc._id;
      }
    } else if (isOrgAdmin && (req.headers['x-branch-id'] === 'all' || req.query?.branchId === 'all')) {
      resolvedBranchId = undefined;
    }

    req.tenantScope = {
      organizationId: user.organizationId,
      branchId: resolvedBranchId,
    };

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Helper to verify a fetched database record belongs to the caller's tenant organization.
 */
export const assertTenantRecord = (
  req: TenantScopedRequest,
  recordOrgId: any,
  resourceName = 'Record'
): void => {
  const user = req.user as any;
  if (!user) throw createError('Authentication required', 401);
  if (user.role === 'super_admin') return;

  const tenantOrgId = req.tenantScope?.organizationId?.toString() || user.organizationId?.toString();
  if (!tenantOrgId || !recordOrgId || recordOrgId.toString() !== tenantOrgId) {
    throw createError(`Access denied: ${resourceName} belongs to another restaurant organization`, 403);
  }
};

/**
 * Helper to build safe MongoDB query filter with strict organizationId scoping
 */
export const getTenantFilter = (
  req: TenantScopedRequest,
  includeBranch = false
): Record<string, any> => {
  const filter: Record<string, any> = {};

  if (req.tenantScope?.organizationId) {
    filter.organizationId = req.tenantScope.organizationId;
  } else if ((req.user as any)?.organizationId) {
    filter.organizationId = (req.user as any).organizationId;
  }

  if (includeBranch && req.tenantScope?.branchId) {
    filter.branchId = req.tenantScope.branchId;
  }

  return filter;
};
