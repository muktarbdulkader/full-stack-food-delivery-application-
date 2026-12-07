import { Router } from 'express';
import {
  staffLogin,
  submitRegistrationRequest,
  acceptInvitation,
  staffLogout,
  refreshAccessToken,
  getStaffMe,
  registerRestaurantOwner,
  verifyOwnerEmail,
  resendOwnerVerification,
  getPublicOrganizations,
  forgotPassword,
  resetPassword,
} from '../controllers/staffAuth.controller';
import { protect } from '../middlewares/auth.middleware';
import { loginRateLimiter, authSensitiveRateLimiter } from '../middlewares/rateLimit.middleware';

const router = Router();

// Public staff auth & registration endpoints
router.post('/login', loginRateLimiter, staffLogin);
router.post('/register-restaurant', authSensitiveRateLimiter, registerRestaurantOwner);
router.post('/verify-owner-email', authSensitiveRateLimiter, verifyOwnerEmail);
router.post('/verify-email', authSensitiveRateLimiter, verifyOwnerEmail);
router.post('/resend-owner-verification', authSensitiveRateLimiter, resendOwnerVerification);
router.get('/organizations', getPublicOrganizations);
router.post('/register-request', authSensitiveRateLimiter, submitRegistrationRequest);
router.post('/accept-invitation', authSensitiveRateLimiter, acceptInvitation);
router.post('/refresh', refreshAccessToken);
router.post('/forgot-password', authSensitiveRateLimiter, forgotPassword);
router.post('/reset-password', authSensitiveRateLimiter, resetPassword);

// Protected staff profile & logout
router.get('/me', protect, getStaffMe);
router.post('/logout', protect, staffLogout);

export default router;
