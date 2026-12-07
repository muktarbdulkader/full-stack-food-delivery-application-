import { Router } from 'express';
import { register, registerAdmin, login, adminLogin, getMe } from '../controllers/auth.controller';
import { protect } from '../middlewares/auth.middleware';
import { loginRateLimiter, authSensitiveRateLimiter } from '../middlewares/rateLimit.middleware';

const router = Router();

router.post('/register', authSensitiveRateLimiter, register);
router.post('/register-admin', authSensitiveRateLimiter, registerAdmin);
router.post('/login', loginRateLimiter, login);
router.post('/admin-login', loginRateLimiter, adminLogin);
router.get('/me', protect, getMe);

export default router;
