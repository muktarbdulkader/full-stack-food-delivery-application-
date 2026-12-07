import { Router } from 'express';
import {
  getWaiterRequests,
  updateWaiterRequestStatus,
  getWaiterReadyOrders,
  getWaiterActiveOrders,
  markOrderServedByWaiter,
  getWaiterTableTab,
  waiterRequestTableBill,
  transferTableSession,
} from '../controllers/waiter-request.controller';
import { protect } from '../middlewares/auth.middleware';
import { authorizeRoles } from '../middlewares/rbac.middleware';
import { enforceTenantIsolation } from '../middlewares/tenant.middleware';

const router = Router();

const WAITER_AND_SUPERVISOR_ROLES = [
  'waiter',
  'cashier',
  'branch_manager',
  'restaurant_admin',
  'business_owner',
  'admin',
  'super_admin',
];

router.use(protect);
router.use(enforceTenantIsolation);
router.use(authorizeRoles(...WAITER_AND_SUPERVISOR_ROLES));

// Service requests & buzzers
router.get('/', getWaiterRequests);
router.patch('/:id/status', updateWaiterRequestStatus);

// Waiter ready-food & floor order endpoints (isolated from KDS admin/cook endpoints)
router.get('/ready-orders', getWaiterReadyOrders);
router.get('/active-orders', getWaiterActiveOrders);
router.patch('/orders/:id/serve', markOrderServedByWaiter);

// Table session, billing & authorized transfer
router.get('/tables/:tableId/tab', getWaiterTableTab);
router.post('/tables/:tableId/request-bill', waiterRequestTableBill);
router.post('/tables/transfer', transferTableSession);

export default router;
