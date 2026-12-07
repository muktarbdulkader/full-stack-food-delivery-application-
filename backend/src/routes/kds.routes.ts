import { Router } from 'express';
import {
  getKitchenOrders,
  getKitchenOrder,
  acceptKitchenOrder,
  startPreparation,
  markItemReady,
  markOrderReady,
  cancelKitchenOrder,
  getKitchenStats,
} from '../controllers/kds.controller';
import { protect as authenticate } from '../middlewares/auth.middleware';
import { authorizeRoles } from '../middlewares/rbac.middleware';
import { enforceTenantIsolation } from '../middlewares/tenant.middleware';

const router = Router();

// Strictly scoped to kitchen & management roles (waiters must use /api/waiters/*)
router.use(authenticate);
router.use(
  authorizeRoles(
    'super_admin',
    'business_owner',
    'restaurant_admin',
    'branch_manager',
    'admin',
    'chef',
    'kitchen_staff'
  )
);
router.use(enforceTenantIsolation);

router.get('/orders', getKitchenOrders);
router.get('/stats', getKitchenStats);
router.get('/orders/:id', getKitchenOrder);

router.patch('/orders/:id/accept', acceptKitchenOrder);
router.patch('/orders/:id/start', startPreparation);
router.patch('/orders/:id/ready', markOrderReady);
router.patch('/orders/:id/cancel', cancelKitchenOrder);
router.patch('/orders/:id/items/:itemIndex/ready', markItemReady);

export default router;
