import { Router } from 'express';
import {
  getOrganizationProfile,
  createBranch,
  getBranches,
  getBranchDashboardStats,
} from '../controllers/organization.controller';
import { protect, adminOnly, optionalProtect } from '../middlewares/auth.middleware';
import { enforceTenantIsolation } from '../middlewares/tenant.middleware';

const router = Router();

router.get('/branches', optionalProtect, getBranches);
router.get('/profile', protect, enforceTenantIsolation, getOrganizationProfile);
router.post('/branches', protect, adminOnly, enforceTenantIsolation, createBranch);
router.get('/branches/:branchId/stats', protect, enforceTenantIsolation, getBranchDashboardStats);

export default router;
