import { Router } from 'express';
import {
  getAllTables,
  getTableById,
  createTable,
  updateTable,
  deleteTable,
  regenerateQRCode,
} from '../controllers/table.controller';
import { protect, adminOnly } from '../middlewares/auth.middleware';
import { authorizeRoles } from '../middlewares/rbac.middleware';
import { enforceTenantIsolation } from '../middlewares/tenant.middleware';

const router = Router();

router.use(protect);
router.use(enforceTenantIsolation);

router.get('/', getAllTables);
router.get('/:id', getTableById);
router.post('/', adminOnly, createTable);
router.put('/:id', adminOnly, updateTable);
// Operational table status update allowed for waiters, cashiers, and managers
router.patch(
  '/:id/status',
  authorizeRoles('waiter', 'cashier', 'branch_manager', 'restaurant_admin', 'business_owner', 'admin'),
  updateTable
);
router.delete('/:id', adminOnly, deleteTable);
router.post('/:id/regenerate-qr', adminOnly, regenerateQRCode);

export default router;
