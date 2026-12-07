import { Router } from 'express';
import {
  getDeliveries,
  getAvailableDrivers,
  assignDriver,
  updateDeliveryStatus,
} from '../controllers/deliveryDispatch.controller';
import { protect } from '../middlewares/auth.middleware';
import { authorizeRoles } from '../middlewares/rbac.middleware';
import { enforceTenantIsolation } from '../middlewares/tenant.middleware';

const router = Router();

router.use(protect);
router.use(enforceTenantIsolation);
router.use(
  authorizeRoles(
    'driver',
    'delivery_manager',
    'branch_manager',
    'restaurant_admin',
    'business_owner',
    'admin',
    'super_admin'
  )
);

router.get('/', getDeliveries);
router.get(
  '/drivers',
  authorizeRoles(
    'delivery_manager',
    'branch_manager',
    'restaurant_admin',
    'business_owner',
    'admin',
    'super_admin'
  ),
  getAvailableDrivers
);
router.post(
  '/assign',
  authorizeRoles(
    'delivery_manager',
    'branch_manager',
    'restaurant_admin',
    'business_owner',
    'admin',
    'super_admin'
  ),
  assignDriver
);
router.put('/:id/status', updateDeliveryStatus);

export default router;
