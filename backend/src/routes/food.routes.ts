import { Router } from 'express';
import {
  getAllFoods,
  getFoodById,
  createFood,
  updateFood,
  deleteFood,
} from '../controllers/food.controller';
import { protect, adminOnly, optionalProtect } from '../middlewares/auth.middleware';
import { enforceTenantIsolation } from '../middlewares/tenant.middleware';

const router = Router();

router.get('/', optionalProtect, getAllFoods);
router.get('/:id', optionalProtect, getFoodById);
router.post('/', protect, adminOnly, enforceTenantIsolation, createFood);
router.put('/:id', protect, adminOnly, enforceTenantIsolation, updateFood);
router.delete('/:id', protect, adminOnly, enforceTenantIsolation, deleteFood);

export default router;
