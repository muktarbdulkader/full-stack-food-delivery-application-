import { Router } from 'express';
import {
  getActiveRegister,
  openRegister,
  closeRegister,
  getRegisterHistory,
  recordCashMovement,
} from '../controllers/cashRegister.controller';
import { protect } from '../middlewares/auth.middleware';
import { authorizeRoles } from '../middlewares/rbac.middleware';
import { enforceTenantIsolation } from '../middlewares/tenant.middleware';

const router = Router();

router.use(protect);
router.use(
  authorizeRoles(
    'cashier',
    'branch_manager',
    'restaurant_admin',
    'business_owner',
    'admin',
    'super_admin'
  )
);
router.use(enforceTenantIsolation);

router.get('/active', getActiveRegister);
router.post('/open', openRegister);
router.post('/:id/cash-movement', recordCashMovement);
router.post('/:id/close', closeRegister);
router.get('/history', getRegisterHistory);

export default router;
