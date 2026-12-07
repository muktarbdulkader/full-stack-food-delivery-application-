import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { User, IUser } from '../models/User.model';
import { Admin, IAdmin } from '../models/Admin.model';
import { StaffSession } from '../models/StaffSession.model';
import { AuditLog } from '../models/AuditLog.model';
import { hashPassword, comparePassword } from '../utils/hash';
import { generateToken, generateStaffAccessToken } from '../utils/jwt';
import { createError } from '../middlewares/error.middleware';

interface AuthRequest extends Request {
  user?: IUser | IAdmin;
}

const ADMIN_ROLES = ['super_admin', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin'];

export const register = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { name, email, password, address, phone } = req.body;

    if (!name || !email || !password) {
      throw createError('Name, email, and password are required', 400);
    }

    const cleanEmail = email.toLowerCase().trim();
    const existingUser = await User.findOne({ email: cleanEmail });
    if (existingUser) {
      throw createError('User already exists with this email', 400);
    }

    const hashedPassword = await hashPassword(password);

    // Public registration strictly creates a customer account ('user') only
    const user = await User.create({
      name: name.trim(),
      email: cleanEmail,
      password: hashedPassword,
      role: 'user',
      address,
      phone,
      isActive: true,
      registrationStatus: 'active',
    });

    const token = generateToken({
      userId: user._id.toString(),
      role: user.role,
    });

    res.status(201).json({
      status: 'success',
      data: {
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
        token,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Public admin registration using static secret code is disabled for multi-tenant security.
// Owners must register a new restaurant organization via POST /api/staff/register-restaurant.
export const registerAdmin = async (
  _req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  next(
    createError(
      'Public administrator registration is disabled. Please create a restaurant organization account or request an invitation from an existing administrator.',
      403
    )
  );
};

export const login = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      throw createError('Please provide email and password', 400);
    }

    const cleanEmail = email.toLowerCase().trim();
    let user: IUser | IAdmin | null = await User.findOne({ email: cleanEmail });
    let isLegacyAdmin = false;

    if (!user) {
      const admin = await Admin.findOne({ email: cleanEmail });
      if (admin) {
        user = admin;
        isLegacyAdmin = true;
      }
    }

    if (!user) {
      throw createError('Invalid credentials', 401);
    }

    const regStatus = (user as any).registrationStatus;
    if (user.isActive === false || regStatus === 'suspended' || regStatus === 'rejected') {
      throw createError('Account has been suspended or deactivated.', 403);
    }
    if (regStatus === 'pending') {
      throw createError('Account is pending administrator approval.', 403);
    }

    if (!isLegacyAdmin && (user as IUser).lockUntil && (user as IUser).lockUntil! > new Date()) {
      const waitMinutes = Math.ceil(((user as IUser).lockUntil!.getTime() - Date.now()) / 60000);
      throw createError(`Account temporarily locked. Try again in ${waitMinutes} minute(s).`, 423);
    }

    const isMatch = await comparePassword(password, user.password);
    if (!isMatch) {
      if (!isLegacyAdmin) {
        const u = user as IUser;
        u.loginAttempts = (u.loginAttempts || 0) + 1;
        if (u.loginAttempts >= 5) {
          u.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
        }
        await u.save();
      }
      throw createError('Invalid credentials', 401);
    }

    if (!isLegacyAdmin) {
      const u = user as IUser;
      if (u.loginAttempts || u.lockUntil) {
        u.loginAttempts = 0;
        u.lockUntil = undefined;
      }
      u.lastLoginAt = new Date();
      await u.save();
    }

    const token = generateToken({
      userId: user._id.toString(),
      role: isLegacyAdmin ? 'admin' : user.role,
      organizationId: user.organizationId?.toString(),
      branchId: user.branchId?.toString(),
    });

    res.status(200).json({
      status: 'success',
      data: {
        user: {
          id: user._id,
          _id: user._id,
          name: user.name,
          email: user.email,
          role: isLegacyAdmin ? 'admin' : user.role,
          organizationId: user.organizationId,
          branchId: user.branchId,
        },
        token,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getMe = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const user = req.user;
    res.status(200).json({
      status: 'success',
      data: {
        user: {
          id: user?._id,
          _id: user?._id,
          name: user?.name,
          email: user?.email,
          role: user?.role,
          roles: (user as any)?.roles || [user?.role],
          organizationId: user?.organizationId,
          branchId: user?.branchId,
          permissions: (user as any)?.permissions || [],
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// Unified Admin Login - authenticates centralized User admins/owners first, with legacy Admin fallback
export const adminLogin = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      throw createError('Please provide email and password', 400);
    }

    const cleanEmail = email.toLowerCase().trim();
    const staffAdmin = await User.findOne({ email: cleanEmail });

    if (staffAdmin) {
      const effectiveRoles = [staffAdmin.role, ...(staffAdmin.roles || [])];
      const hasAdminRole = effectiveRoles.some((r) => ADMIN_ROLES.includes(r));
      if (!hasAdminRole) {
        throw createError('Access denied. This portal is for restaurant administrators and owners.', 403);
      }

      if (staffAdmin.lockUntil && staffAdmin.lockUntil > new Date()) {
        const waitMinutes = Math.ceil((staffAdmin.lockUntil.getTime() - Date.now()) / 60000);
        throw createError(`Account temporarily locked. Try again in ${waitMinutes} minute(s).`, 423);
      }

      if (staffAdmin.isActive === false || staffAdmin.registrationStatus === 'suspended') {
        throw createError('Your administrator account is suspended.', 403);
      }
      if (staffAdmin.registrationStatus === 'pending' || staffAdmin.registrationStatus === 'rejected') {
        throw createError('Your account is not active.', 403);
      }

      const isMatch = await comparePassword(password, staffAdmin.password);
      if (!isMatch) {
        staffAdmin.loginAttempts = (staffAdmin.loginAttempts || 0) + 1;
        if (staffAdmin.loginAttempts >= 5) {
          staffAdmin.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
        }
        await staffAdmin.save();
        throw createError('Invalid admin credentials', 401);
      }

      staffAdmin.loginAttempts = 0;
      staffAdmin.lockUntil = undefined;
      staffAdmin.lastLoginAt = new Date();
      await staffAdmin.save();

      const rawRefreshToken = crypto.randomBytes(40).toString('hex');
      const hashedRefresh = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');

      const session = await StaffSession.create({
        userId: staffAdmin._id,
        refreshToken: hashedRefresh,
        deviceInfo: req.headers['user-agent'] || 'unknown',
        ipAddress: req.ip || req.socket.remoteAddress,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        isActive: true,
      });

      const token = generateStaffAccessToken({
        userId: staffAdmin._id.toString(),
        role: staffAdmin.role,
        roles: staffAdmin.roles,
        organizationId: staffAdmin.organizationId?.toString(),
        branchId: staffAdmin.branchId?.toString(),
        sessionId: session._id.toString(),
      });

      await AuditLog.create({
        userId: staffAdmin._id,
        userName: staffAdmin.name,
        userRole: staffAdmin.role,
        action: 'ADMIN_LOGIN',
        entityType: 'User',
        entityId: staffAdmin._id.toString(),
        organizationId: staffAdmin.organizationId,
        branchId: staffAdmin.branchId,
        ipAddress: req.ip,
      });

      res.status(200).json({
        status: 'success',
        data: {
          user: {
            id: staffAdmin._id,
            _id: staffAdmin._id,
            name: staffAdmin.name,
            email: staffAdmin.email,
            role: staffAdmin.role,
            roles: staffAdmin.roles || [staffAdmin.role],
            organizationId: staffAdmin.organizationId,
            branchId: staffAdmin.branchId,
            assignedBranches: staffAdmin.assignedBranches || [],
            permissions: staffAdmin.permissions || [],
          },
          token,
          refreshToken: rawRefreshToken,
        },
      });
      return;
    }

    // Legacy Admin collection fallback
    const admin = await Admin.findOne({ email: cleanEmail });
    if (!admin) {
      throw createError('Invalid admin credentials', 401);
    }
    if (admin.isActive === false) {
      throw createError('Administrator account is suspended.', 403);
    }

    const isMatch = await comparePassword(password, admin.password);
    if (!isMatch) {
      throw createError('Invalid admin credentials', 401);
    }

    const token = generateToken({
      userId: admin._id.toString(),
      role: admin.role || 'admin',
      organizationId: admin.organizationId?.toString(),
      branchId: admin.branchId?.toString(),
    });

    res.status(200).json({
      status: 'success',
      data: {
        user: {
          id: admin._id,
          _id: admin._id,
          name: admin.name,
          email: admin.email,
          role: admin.role || 'admin',
          organizationId: admin.organizationId,
          branchId: admin.branchId,
        },
        token,
      },
    });
  } catch (error) {
    next(error);
  }
};
