import { Router } from 'express';
import {
  createPosSale,
  getPosSales,
  getPosStats,
  processRefund,
  getPOSTables,
  getUnpaidBills,
  settleOrderPayment,
} from '../controllers/pos.controller';
import { protect as authenticate } from '../middlewares/auth.middleware';
import { authorizeRoles } from '../middlewares/rbac.middleware';
import { enforceTenantIsolation } from '../middlewares/tenant.middleware';

const router = Router();

router.use(authenticate);
router.use(enforceTenantIsolation);

// Order creation & table viewing (Cashier + Waiter + Managers)
router.post(
  '/sale',
  authorizeRoles('super_admin', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin', 'cashier', 'waiter'),
  createPosSale
);
router.get(
  '/tables',
  authorizeRoles('super_admin', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin', 'cashier', 'waiter'),
  getPOSTables
);

// Financial & Cashier operations (Kitchen & Waiter excluded from settlement/refunds)
router.get(
  '/unpaid',
  authorizeRoles('super_admin', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin', 'cashier'),
  getUnpaidBills
);
router.post(
  '/orders/:id/pay',
  authorizeRoles('super_admin', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin', 'cashier'),
  settleOrderPayment
);
router.get(
  '/sales',
  authorizeRoles('super_admin', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin', 'cashier'),
  getPosSales
);
router.get(
  '/stats',
  authorizeRoles('super_admin', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin', 'cashier', 'accountant'),
  getPosStats
);
router.patch(
  '/sales/:id/refund',
  authorizeRoles('super_admin', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin', 'cashier'),
  processRefund
);

export default router;
