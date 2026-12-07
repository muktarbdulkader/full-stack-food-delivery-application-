import { Request, Response, NextFunction } from 'express';
import { verifyToken } from '../utils/jwt';
import { User, IUser } from '../models/User.model';
import { Admin, IAdmin } from '../models/Admin.model';
import { StaffSession } from '../models/StaffSession.model';
import { createError } from './error.middleware';

export interface AuthRequest extends Request {
  user?: IUser | IAdmin;
  sessionId?: string;
}

const ADMIN_EQUIVALENT_ROLES = [
  'admin',
  'super_admin',
  'business_owner',
  'restaurant_admin',
  'branch_manager',
];

export const protect = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw createError('Not authorized, no token provided', 401);
    }

    const token = authHeader.split(' ')[1];
    const decoded = verifyToken(token);

    // Primary unified lookup in User collection
    let user: IUser | IAdmin | null = await User.findById(decoded.userId).select('-password');

    // Legacy fallback to Admin collection (preserving existing seeded admins if any)
    if (!user) {
      user = await Admin.findById(decoded.userId).select('-password');
    }

    if (!user) {
      throw createError('User not found', 401);
    }

    // Immediate rejection for suspended, inactive, pending, or rejected accounts (even with valid JWT)
    const regStatus = (user as any).registrationStatus;
    if (
      user.isActive === false ||
      regStatus === 'suspended' ||
      regStatus === 'rejected' ||
      regStatus === 'pending'
    ) {
      throw createError('Account is suspended or inactive. Access denied.', 403);
    }

    // If token is bound to a StaffSession, verify session is active and not revoked
    if (decoded.sessionId) {
      const activeSession = await StaffSession.findOne({
        _id: decoded.sessionId,
        userId: user._id,
        isActive: true,
        expiresAt: { $gt: new Date() },
      }).lean();

      if (!activeSession) {
        throw createError('Session has been revoked or expired. Please sign in again.', 401);
      }
      req.sessionId = decoded.sessionId;
    }

    req.user = user;
    next();
  } catch (error) {
    if (error instanceof Error && error.name === 'JsonWebTokenError') {
      next(createError('Invalid token', 401));
    } else if (error instanceof Error && error.name === 'TokenExpiredError') {
      next(createError('Token expired', 401));
    } else {
      next(error);
    }
  }
};

export const adminOnly = (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    return next(createError('Authentication required', 401));
  }

  const userRoles = new Set<string>([
    req.user.role,
    ...((req.user as any).roles || []),
  ]);

  const isAuthorizedAdmin = Array.from(userRoles).some((r) =>
    ADMIN_EQUIVALENT_ROLES.includes(r)
  );

  if (isAuthorizedAdmin) {
    next();
  } else {
    next(createError('Access denied. Restaurant administrator role required.', 403));
  }
};

export const optionalProtect = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next();
    }
    const token = authHeader.split(' ')[1];
    const decoded = verifyToken(token);
    let user: IUser | IAdmin | null = await User.findById(decoded.userId).select('-password');
    if (!user) {
      user = await Admin.findById(decoded.userId).select('-password');
    }
    if (user && user.isActive !== false && (user as any).registrationStatus !== 'suspended') {
      req.user = user;
    }
    next();
  } catch {
    next();
  }
};
