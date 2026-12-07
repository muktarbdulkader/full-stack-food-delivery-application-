import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { User, IUser, UserRole } from '../models/User.model';
import { Admin } from '../models/Admin.model';
import { StaffInvitation } from '../models/StaffInvitation.model';
import { StaffRegistrationRequest } from '../models/StaffRegistrationRequest.model';
import { StaffSession } from '../models/StaffSession.model';
import { AuditLog } from '../models/AuditLog.model';
import { Organization } from '../models/Organization.model';
import { Branch } from '../models/Branch.model';
import { RestaurantTable } from '../models/RestaurantTable.model';
import { Account } from '../models/Account.model';
import { hashPassword, comparePassword } from '../utils/hash';
import { generateStaffAccessToken } from '../utils/jwt';
import { createError } from '../middlewares/error.middleware';
import { AuthRequest } from '../middlewares/auth.middleware';
import { generateSecureQRToken, generateTableQRCodeDataUrl } from '../services/qr.service';
import { sendEmail } from '../utils/email';
import { env } from '../config/env';

// Allowed staff roles
const STAFF_ROLES: UserRole[] = [
  'business_owner',
  'cashier',
  'waiter',
  'chef',
  'kitchen_staff' as any,
  'driver',
  'delivery_manager',
  'inventory_manager',
  'branch_manager',
  'restaurant_admin',
  'accountant',
  'hr_manager',
  'storekeeper',
  'admin',
  'super_admin',
];

export const getPortalForRole = (role: string): string => {
  switch (role) {
    case 'cashier':
      return '/cashier';
    case 'waiter':
      return '/waiter';
    case 'chef':
    case 'kitchen_staff':
      return '/kds';
    case 'driver':
    case 'delivery_manager':
      return '/delivery';
    case 'business_owner':
    case 'admin':
    case 'super_admin':
    case 'restaurant_admin':
    case 'branch_manager':
    case 'accountant':
    case 'inventory_manager':
    case 'hr_manager':
      return '/admin';
    default:
      return '/cashier';
  }
};

export interface WorkspaceOption {
  id: string;
  label: string;
  path: string;
  icon: string;
  desc: string;
}

export const getWorkspacesForUser = (user: IUser): WorkspaceOption[] => {
  const effectiveRoles = Array.from(new Set([user.role, ...(user.roles || [])]));
  const isOwnerOrAdmin = effectiveRoles.some((r) =>
    ['super_admin', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin'].includes(r)
  );

  const all: Record<string, WorkspaceOption> = {
    admin: {
      id: 'admin',
      label: 'Restaurant Administration',
      path: '/admin',
      icon: '🏢',
      desc: 'Organization, branches, staff, menu, tables & financial ledger',
    },
    waiter: {
      id: 'waiter',
      label: 'Waiter Station',
      path: '/waiter',
      icon: '🛎️',
      desc: 'Table occupancy, QR orders, food ordering & service requests',
    },
    cashier: {
      id: 'cashier',
      label: 'Cashier Desk',
      path: '/cashier',
      icon: '💰',
      desc: 'Cash register sessions, unpaid bills, payments & receipts',
    },
    kds: {
      id: 'kds',
      label: 'Kitchen Display System (KDS)',
      path: '/kds',
      icon: '🍳',
      desc: 'Live kitchen tickets, item preparation & ready alerts',
    },
    delivery: {
      id: 'delivery',
      label: 'Delivery & Dispatch',
      path: '/delivery',
      icon: '🛵',
      desc: 'Dispatcher queue, driver assignments & delivery transit',
    },
  };

  if (isOwnerOrAdmin) {
    return [all.admin, all.waiter, all.cashier, all.kds, all.delivery];
  }

  const paths = new Set<string>();
  const workspaces: WorkspaceOption[] = [];

  for (const r of effectiveRoles) {
    const portal = getPortalForRole(r);
    const key = portal.replace('/', '');
    if (all[key] && !paths.has(portal)) {
      paths.add(portal);
      workspaces.push(all[key]);
    }
  }

  return workspaces;
};

/**
 * Staff Login with lockout protection, multi-role workspace resolution & bound session tracking
 */
export const staffLogin = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      throw createError('Email and password are required', 400);
    }

    const cleanEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: cleanEmail });
    if (!user) {
      throw createError('Invalid staff credentials', 401);
    }

    const effectiveRoles = Array.from(new Set([user.role, ...(user.roles || [])]));
    if (!effectiveRoles.some((r) => STAFF_ROLES.includes(r as UserRole))) {
      throw createError('Access denied: not an authorized staff account', 403);
    }

    if (user.lockUntil && user.lockUntil > new Date()) {
      const waitMinutes = Math.ceil((user.lockUntil.getTime() - Date.now()) / 60000);
      throw createError(
        `Account temporarily locked due to failed attempts. Try again in ${waitMinutes} minute(s).`,
        423
      );
    }

    if (user.registrationStatus === 'suspended' || user.isActive === false) {
      throw createError('Your staff account is suspended. Contact administration.', 403);
    }
    if (user.registrationStatus === 'pending') {
      throw createError('Your staff registration request is still pending administrator approval.', 403);
    }
    if (user.registrationStatus === 'rejected') {
      throw createError('Your staff account registration was rejected.', 403);
    }

    const isMatch = await comparePassword(password, user.password);
    if (!isMatch) {
      user.loginAttempts = (user.loginAttempts || 0) + 1;
      if (user.loginAttempts >= 5) {
        user.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
      }
      await user.save();
      throw createError('Invalid staff credentials', 401);
    }

    user.loginAttempts = 0;
    user.lockUntil = undefined;
    user.lastLoginAt = new Date();
    await user.save();

    const rawRefreshToken = crypto.randomBytes(40).toString('hex');
    const hashedRefresh = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');

    const session = await StaffSession.create({
      userId: user._id,
      refreshToken: hashedRefresh,
      deviceInfo: req.headers['user-agent'] || 'unknown',
      ipAddress: req.ip || req.socket.remoteAddress,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      isActive: true,
    });

    const token = generateStaffAccessToken({
      userId: user._id.toString(),
      role: user.role,
      roles: effectiveRoles,
      organizationId: user.organizationId?.toString(),
      branchId: user.branchId?.toString(),
      sessionId: session._id.toString(),
    });

    await AuditLog.create({
      userId: user._id,
      userName: user.name,
      userRole: user.role,
      action: 'STAFF_LOGIN',
      entityType: 'User',
      entityId: user._id.toString(),
      branchId: user.branchId,
      organizationId: user.organizationId,
      ipAddress: req.ip,
      details: { role: user.role, roles: effectiveRoles, portal: getPortalForRole(user.role) },
    });

    const workspaces = getWorkspacesForUser(user);

    res.json({
      success: true,
      token,
      refreshToken: rawRefreshToken,
      user: {
        _id: user._id,
        employeeId: user.employeeId,
        name: user.name,
        email: user.email,
        role: user.role,
        roles: effectiveRoles,
        branchId: user.branchId,
        organizationId: user.organizationId,
        permissions: user.permissions || [],
        assignedBranches: user.assignedBranches || [],
        portal: getPortalForRole(user.role),
        workspaces,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Submit Staff Self-Registration Request (Join Existing Restaurant)
 * Always resolves and locks organizationId from verified Branch/Organization.
 */
export const submitRegistrationRequest = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const {
      name,
      email,
      phone,
      requestedRole,
      requestedBranchId,
      organizationId,
      password,
    } = req.body;

    if (!name || !email || !password || !requestedRole) {
      throw createError('Name, email, password and requested role are required', 400);
    }

    if (password.length < 6) {
      throw createError('Password must be at least 6 characters', 400);
    }

    // Disallow self-requesting administrative privileges
    if (
      ['admin', 'super_admin', 'business_owner', 'restaurant_admin', 'business_owner_pending'].includes(
        requestedRole
      )
    ) {
      throw createError('Administrative roles cannot be self-requested', 400);
    }

    const cleanEmail = email.toLowerCase().trim();

    const existingUser = await User.findOne({ email: cleanEmail });
    if (existingUser) {
      throw createError('An account with this email already exists', 400);
    }

    const existingRequest = await StaffRegistrationRequest.findOne({
      email: cleanEmail,
      status: 'pending',
    });
    if (existingRequest) {
      throw createError('A registration request for this email is already awaiting approval', 400);
    }

    // Resolve and validate organizationId & branchId strictly on backend
    let resolvedOrgId: any = undefined;
    let resolvedBranchId: any = undefined;

    if (requestedBranchId) {
      const branch = await Branch.findOne({ _id: requestedBranchId, isActive: true });
      if (!branch) {
        throw createError('Selected restaurant branch not found or inactive', 404);
      }
      if (organizationId && branch.organizationId.toString() !== organizationId.toString()) {
        throw createError('Selected branch does not belong to the chosen restaurant organization', 400);
      }
      resolvedBranchId = branch._id;
      resolvedOrgId = branch.organizationId;
    } else if (organizationId) {
      const org = await Organization.findOne({ _id: organizationId, isActive: true });
      if (!org) {
        throw createError('Selected restaurant organization not found or inactive', 404);
      }
      resolvedOrgId = org._id;
      const defaultBranch = await Branch.findOne({ organizationId: org._id, isActive: true }).sort({
        isMainBranch: -1,
      });
      if (defaultBranch) {
        resolvedBranchId = defaultBranch._id;
      }
    } else {
      throw createError('Please select a restaurant organization and branch to join', 400);
    }

    const hashedPassword = await hashPassword(password);

    const request = await StaffRegistrationRequest.create({
      name: name.trim(),
      email: cleanEmail,
      phone: phone?.trim(),
      hashedPassword,
      requestedRole,
      requestedBranchId: resolvedBranchId,
      organizationId: resolvedOrgId,
      status: 'pending',
    });

    res.status(201).json({
      success: true,
      message:
        'Registration request submitted successfully. An administrator of the selected restaurant must approve your account.',
      requestId: request._id,
      organizationId: resolvedOrgId,
      branchId: resolvedBranchId,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Step 1 of Owner Registration:
 * Validates details and sends email verification token & 6-digit OTP.
 * Does NOT create Organization or Owner account until email verification succeeds.
 */
export const registerRestaurantOwner = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const {
      ownerName,
      email,
      password,
      restaurantName,
      phone,
      contactPhone,
      businessType = 'restaurant',
      city = 'Addis Ababa',
      country = 'Ethiopia',
      street,
      currency = 'ETB',
      taxIdentificationNumber = '',
    } = req.body;

    const cleanPhone = (phone || contactPhone || '').trim();
    if (!ownerName || !email || !password || !restaurantName) {
      throw createError('Owner name, email, password, and restaurant name are required', 400);
    }

    if (password.length < 6) {
      throw createError('Password must be at least 6 characters', 400);
    }

    const cleanEmail = email.toLowerCase().trim();

    const [existingUser, existingAdmin] = await Promise.all([
      User.findOne({ email: cleanEmail }),
      Admin.findOne({ email: cleanEmail }),
    ]);
    if (existingUser || existingAdmin) {
      throw createError('An account with this email already exists', 409);
    }

    // Replace any unverified pending owner registration for this same email
    await StaffRegistrationRequest.deleteMany({
      email: cleanEmail,
      requestedRole: 'business_owner_pending',
      status: 'pending',
    });

    const hashedPassword = await hashPassword(password);
    const rawToken = crypto.randomBytes(32).toString('hex');
    const verificationTokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

    const otpCode = String(crypto.randomInt(100000, 999999));
    const verificationCodeHash = crypto.createHash('sha256').update(otpCode).digest('hex');
    const verificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h

    await StaffRegistrationRequest.create({
      name: ownerName.trim(),
      email: cleanEmail,
      phone: cleanPhone || '+251 911 000 000',
      hashedPassword,
      requestedRole: 'business_owner_pending',
      status: 'pending',
      verificationTokenHash,
      verificationCodeHash,
      verificationExpiresAt,
      organizationPayload: {
        restaurantName: restaurantName.trim(),
        businessType,
        city,
        country,
        street: street || 'Central District',
        currency,
        taxIdentificationNumber,
        phone: cleanPhone || '+251 911 000 000',
      },
    });

    const verifyUrl = `${env.frontendUrl}/restaurant/register?token=${rawToken}&email=${encodeURIComponent(
      cleanEmail
    )}`;

    await sendEmail(
      cleanEmail,
      'Verify Your Email — FoodHub Restaurant ERP',
      `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2>Welcome to FoodHub ERP, ${ownerName.trim()}!</h2>
        <p>Please verify your email address to provision <strong>${restaurantName.trim()}</strong>.</p>
        <p style="font-size: 24px; font-weight: bold; letter-spacing: 4px; color: #10b981;">${otpCode}</p>
        <p>Or verify directly via link: <a href="${verifyUrl}">Verify Email & Launch ERP</a></p>
        <p>This code expires in 24 hours.</p>
      </div>`
    );

    const isNonProd = env.nodeEnv !== 'production';

    res.status(201).json({
      success: true,
      requiresEmailVerification: true,
      email: cleanEmail,
      message: 'Verification code sent to your email. Please verify to complete restaurant setup.',
      ...(isNonProd
        ? {
            devVerificationToken: rawToken,
            devVerificationCode: otpCode,
          }
        : {}),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Step 2 of Owner Registration:
 * Verifies owner email via OTP code or token, then atomically creates
 * Organization, first Branch, Owner User (business_owner), Tables, Chart of Accounts & Audit Log.
 */
export const verifyOwnerEmail = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email, code, token } = req.body;

    if (!token && (!email || !code)) {
      throw createError('Verification code and email (or verification token) are required', 400);
    }

    let pending: any = null;
    if (token) {
      const tokenHash = crypto.createHash('sha256').update(String(token).trim()).digest('hex');
      pending = await StaffRegistrationRequest.findOne({
        requestedRole: 'business_owner_pending',
        status: 'pending',
        verificationTokenHash: tokenHash,
        verificationExpiresAt: { $gt: new Date() },
      });
    } else {
      const cleanEmail = String(email).toLowerCase().trim();
      const codeHash = crypto.createHash('sha256').update(String(code).trim()).digest('hex');
      pending = await StaffRegistrationRequest.findOne({
        email: cleanEmail,
        requestedRole: 'business_owner_pending',
        status: 'pending',
        verificationCodeHash: codeHash,
        verificationExpiresAt: { $gt: new Date() },
      });
    }

    if (!pending) {
      throw createError('Invalid or expired email verification code/token', 400);
    }

    const existingUser = await User.findOne({ email: pending.email });
    if (existingUser) {
      throw createError('An account with this email already exists', 409);
    }

    const payload = pending.organizationPayload || {};
    const restaurantName = payload.restaurantName || 'My Restaurant';

    // Generate unique slug
    let baseSlug = restaurantName
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)+/g, '');
    if (!baseSlug) baseSlug = 'restaurant';
    let slug = baseSlug;
    let count = 1;
    while (await Organization.findOne({ slug })) {
      slug = `${baseSlug}-${count++}`;
    }

    // 1. Create Organization
    const organization = await Organization.create({
      name: restaurantName,
      slug,
      businessType: payload.businessType || 'restaurant',
      contactEmail: pending.email,
      contactPhone: payload.phone || pending.phone || '+251 911 000 000',
      taxIdentificationNumber: payload.taxIdentificationNumber || '',
      address: {
        street: payload.street || 'Central District',
        city: payload.city || 'Addis Ababa',
        country: payload.country || 'Ethiopia',
      },
      settings: {
        taxRate: 0.15,
        serviceChargeRate: 0.05,
        currency: payload.currency || 'ETB',
        allowGuestOrdering: true,
        autoAcceptOrders: true,
        kdsEnabled: true,
      },
      isActive: true,
    });

    // 2. Create First Branch
    const branchCode = `${baseSlug.substring(0, 3).toUpperCase()}-01`;
    const branch = await Branch.create({
      organizationId: organization._id,
      name: 'Main Branch',
      code: branchCode,
      phone: payload.phone || pending.phone || '+251 911 000 000',
      email: pending.email,
      address: {
        street: payload.street || 'Main Boulevard',
        city: payload.city || 'Addis Ababa',
        country: payload.country || 'Ethiopia',
      },
      operatingHours: {
        openTime: '07:00',
        closeTime: '23:00',
        daysOpen: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
      },
      diningAreas: ['Main Dining Hall', 'Outdoor Patio', 'VIP Lounge'],
      isMainBranch: true,
      isActive: true,
    });

    // 3. Create Owner User (OWNER role = business_owner)
    const ownerUser = await User.create({
      name: pending.name,
      email: pending.email,
      password: pending.hashedPassword,
      role: 'business_owner',
      roles: ['business_owner'],
      organizationId: organization._id,
      branchId: branch._id,
      assignedBranches: [branch._id],
      permissions: ['all'],
      phone: pending.phone || '',
      registrationStatus: 'active',
      employmentStatus: 'active',
      isActive: true,
      emailVerified: true,
    });

    branch.managerId = ownerUser._id;
    await branch.save();

    // 4. Create Initial Tables (01-05) with QR tokens
    const tableConfigs = [
      { number: '01', name: 'Table 01 - Main Hall', area: 'Main Dining Hall', cap: 4 },
      { number: '02', name: 'Table 02 - Intimate Booth', area: 'Main Dining Hall', cap: 2 },
      { number: '03', name: 'Table 03 - Window View', area: 'Main Dining Hall', cap: 4 },
      { number: '04', name: 'Table 04 - Garden Patio', area: 'Outdoor Patio', cap: 6 },
      { number: '05', name: 'Table 05 - Presidential Suite', area: 'VIP Lounge', cap: 8 },
    ];

    for (const t of tableConfigs) {
      const qrToken = generateSecureQRToken();
      const qrCodeUrl = await generateTableQRCodeDataUrl(qrToken);
      await RestaurantTable.create({
        organizationId: organization._id,
        branchId: branch._id,
        tableNumber: t.number,
        name: t.name,
        diningArea: t.area,
        capacity: t.cap,
        status: 'available',
        qrToken,
        qrCodeUrl,
        isActive: true,
      });
    }

    // 5. Initialize Chart of Accounts
    const defaultAccounts = [
      { code: '1010', name: 'Cash on Hand', category: 'asset' as const, balance: 0 },
      { code: '1020', name: 'Bank & Mobile Money (Telebirr/CBE)', category: 'asset' as const, balance: 0 },
      { code: '1030', name: 'Raw Material Inventory Asset', category: 'asset' as const, balance: 0 },
      { code: '2010', name: 'Accounts Payable (Vendors)', category: 'liability' as const, balance: 0 },
      { code: '4010', name: 'Food & Beverage Dine-In Revenue', category: 'revenue' as const, balance: 0 },
      { code: '5010', name: 'Cost of Goods Sold (Ingredients)', category: 'expense' as const, balance: 0 },
      { code: '5020', name: 'Staff Salaries & Wages', category: 'expense' as const, balance: 0 },
    ];
    for (const acc of defaultAccounts) {
      await Account.create({
        ...acc,
        organizationId: organization._id,
        branchId: branch._id,
        currency: organization.settings.currency,
        isSystemAccount: true,
      });
    }

    // Mark pending verification record approved
    pending.status = 'approved';
    pending.organizationId = organization._id;
    pending.requestedBranchId = branch._id;
    pending.reviewedAt = new Date();
    pending.verificationTokenHash = undefined;
    pending.verificationCodeHash = undefined;
    await pending.save();

    // 6. Audit Log
    await AuditLog.create({
      userId: ownerUser._id,
      userName: ownerUser.name,
      userRole: ownerUser.role,
      action: 'ORGANIZATION_REGISTERED',
      entityType: 'Organization',
      entityId: organization._id.toString(),
      branchId: branch._id,
      organizationId: organization._id,
      ipAddress: req.ip,
      details: {
        organizationName: organization.name,
        slug: organization.slug,
        primaryBranch: branch.name,
        emailVerified: true,
      },
    });

    // 7. Create bound session & access token
    const rawRefreshToken = crypto.randomBytes(40).toString('hex');
    const hashedRefresh = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');

    const session = await StaffSession.create({
      userId: ownerUser._id,
      refreshToken: hashedRefresh,
      deviceInfo: req.headers['user-agent'] || 'unknown',
      ipAddress: req.ip || req.socket.remoteAddress,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      isActive: true,
    });

    const authToken = generateStaffAccessToken({
      userId: ownerUser._id.toString(),
      role: ownerUser.role,
      roles: ownerUser.roles,
      organizationId: organization._id.toString(),
      branchId: branch._id.toString(),
      sessionId: session._id.toString(),
    });

    res.status(201).json({
      success: true,
      message: `Email verified! Restaurant '${organization.name}' has been provisioned.`,
      token: authToken,
      refreshToken: rawRefreshToken,
      user: {
        _id: ownerUser._id,
        name: ownerUser.name,
        email: ownerUser.email,
        role: ownerUser.role,
        roles: ownerUser.roles,
        organizationId: organization._id,
        branchId: branch._id,
        assignedBranches: [branch._id],
        permissions: ['all'],
        portal: '/admin',
        workspaces: getWorkspacesForUser(ownerUser),
      },
      organization: {
        _id: organization._id,
        name: organization.name,
        slug: organization.slug,
        settings: organization.settings,
      },
      branch: {
        _id: branch._id,
        name: branch.name,
        code: branch.code,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Resend owner verification OTP/link
 */
export const resendOwnerVerification = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email } = req.body;
    if (!email) throw createError('Email is required', 400);

    const cleanEmail = email.toLowerCase().trim();
    const pending = await StaffRegistrationRequest.findOne({
      email: cleanEmail,
      requestedRole: 'business_owner_pending',
      status: 'pending',
    });

    if (!pending) {
      throw createError('No pending restaurant registration found for this email', 404);
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const otpCode = String(crypto.randomInt(100000, 999999));

    pending.verificationTokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    pending.verificationCodeHash = crypto.createHash('sha256').update(otpCode).digest('hex');
    pending.verificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await pending.save();

    await sendEmail(
      cleanEmail,
      'New Verification Code — FoodHub Restaurant ERP',
      `<p>Your new verification code is: <strong>${otpCode}</strong></p>`
    );

    const isNonProd = env.nodeEnv !== 'production';
    res.json({
      success: true,
      message: 'A new verification code has been sent.',
      ...(isNonProd ? { devVerificationToken: rawToken, devVerificationCode: otpCode } : {}),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get Public List of Active Organizations and Branches for Staff Registration
 */
export const getPublicOrganizations = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const organizations = await Organization.find({ isActive: true })
      .select('_id name slug businessType')
      .lean();

    const orgIds = organizations.map((o) => o._id);
    const branches = await Branch.find({ organizationId: { $in: orgIds }, isActive: true })
      .select('_id organizationId name code diningAreas')
      .lean();

    const result = organizations.map((org) => ({
      ...org,
      branches: branches.filter((b) => b.organizationId.toString() === org._id.toString()),
    }));

    res.json({
      success: true,
      organizations: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Accept Admin Invitation and Set Password
 */
export const acceptInvitation = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { token, password, name, phone } = req.body;

    if (!token || !password) {
      throw createError('Token and password are required', 400);
    }

    if (password.length < 6) {
      throw createError('Password must be at least 6 characters', 400);
    }

    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

    const invitation = await StaffInvitation.findOne({
      token: hashedToken,
      status: 'pending',
      expiresAt: { $gt: new Date() },
    });

    if (!invitation) {
      throw createError('Invitation link is invalid, expired, or has already been used', 400);
    }

    const hashedPassword = await hashPassword(password);
    let user = await User.findOne({ email: invitation.invitedEmail });

    if (user) {
      user.password = hashedPassword;
      user.role = invitation.role as UserRole;
      user.roles = [invitation.role as UserRole];
      user.branchId = invitation.branchId;
      user.assignedBranches = invitation.branchId ? [invitation.branchId] : [];
      user.organizationId = invitation.organizationId;
      user.permissions = invitation.permissions;
      user.registrationStatus = 'active';
      user.emailVerified = true;
      user.isActive = true;
      if (name) user.name = name;
      if (phone) user.phone = phone;
      await user.save();
    } else {
      const empCount = await User.countDocuments();
      const employeeId = `EMP-${1000 + empCount + 1}`;

      user = await User.create({
        name: name || invitation.invitedName,
        email: invitation.invitedEmail,
        password: hashedPassword,
        role: invitation.role,
        roles: [invitation.role as UserRole],
        branchId: invitation.branchId,
        assignedBranches: invitation.branchId ? [invitation.branchId] : [],
        organizationId: invitation.organizationId,
        permissions: invitation.permissions,
        employeeId,
        phone,
        registrationStatus: 'active',
        emailVerified: true,
        isActive: true,
        invitedBy: invitation.invitedBy,
      });
    }

    invitation.status = 'accepted';
    invitation.usedAt = new Date();
    await invitation.save();

    await AuditLog.create({
      userId: user._id,
      userName: user.name,
      userRole: user.role,
      action: 'INVITATION_ACCEPTED',
      entityType: 'User',
      entityId: user._id.toString(),
      branchId: user.branchId,
      organizationId: user.organizationId,
      details: { role: user.role },
    });

    const rawRefreshToken = crypto.randomBytes(40).toString('hex');
    const hashedRefresh = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');

    const session = await StaffSession.create({
      userId: user._id,
      refreshToken: hashedRefresh,
      deviceInfo: req.headers['user-agent'] || 'unknown',
      ipAddress: req.ip || req.socket.remoteAddress,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      isActive: true,
    });

    const authToken = generateStaffAccessToken({
      userId: user._id.toString(),
      role: user.role,
      roles: user.roles,
      organizationId: user.organizationId?.toString(),
      branchId: user.branchId?.toString(),
      sessionId: session._id.toString(),
    });

    res.json({
      success: true,
      message: 'Account activated successfully. Welcome to FoodHub Staff!',
      token: authToken,
      refreshToken: rawRefreshToken,
      user: {
        _id: user._id,
        employeeId: user.employeeId,
        name: user.name,
        email: user.email,
        role: user.role,
        roles: user.roles,
        organizationId: user.organizationId,
        branchId: user.branchId,
        assignedBranches: user.assignedBranches,
        permissions: user.permissions,
        portal: getPortalForRole(user.role),
        workspaces: getWorkspacesForUser(user),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Staff Logout - Revoke Session (via refreshToken or bound sessionId)
 */
export const staffLogout = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { refreshToken } = req.body;
    if (refreshToken) {
      const hashedRefresh = crypto.createHash('sha256').update(refreshToken).digest('hex');
      await StaffSession.updateOne(
        { refreshToken: hashedRefresh },
        { isActive: false, revokedAt: new Date() }
      );
    }
    if (req.sessionId) {
      await StaffSession.updateOne(
        { _id: req.sessionId },
        { isActive: false, revokedAt: new Date() }
      );
    }

    if (req.user) {
      await AuditLog.create({
        userId: req.user._id,
        userName: req.user.name,
        userRole: req.user.role,
        organizationId: req.user.organizationId,
        branchId: req.user.branchId,
        action: 'STAFF_LOGOUT',
        entityType: 'User',
        entityId: req.user._id.toString(),
      });
    }

    res.json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    next(error);
  }
};

/**
 * Refresh Access Token with Refresh Token Rotation
 */
export const refreshAccessToken = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) {
      throw createError('Refresh token required', 400);
    }

    const hashed = crypto.createHash('sha256').update(refreshToken).digest('hex');
    const session = await StaffSession.findOne({
      refreshToken: hashed,
      isActive: true,
      expiresAt: { $gt: new Date() },
    }).populate('userId');

    if (!session || !session.userId) {
      throw createError('Invalid or expired refresh token', 401);
    }

    const user = session.userId as any as IUser;
    if (!user.isActive || user.registrationStatus === 'suspended' || user.registrationStatus === 'rejected') {
      session.isActive = false;
      session.revokedAt = new Date();
      await session.save();
      throw createError('Staff account has been suspended', 403);
    }

    // Rotate refresh token
    const newRawRefresh = crypto.randomBytes(40).toString('hex');
    session.refreshToken = crypto.createHash('sha256').update(newRawRefresh).digest('hex');
    session.expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await session.save();

    const effectiveRoles = Array.from(new Set([user.role, ...(user.roles || [])]));
    const token = generateStaffAccessToken({
      userId: user._id.toString(),
      role: user.role,
      roles: effectiveRoles,
      organizationId: user.organizationId?.toString(),
      branchId: user.branchId?.toString(),
      sessionId: session._id.toString(),
    });

    res.json({
      success: true,
      token,
      refreshToken: newRawRefresh,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Request Password Reset
 */
export const forgotPassword = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email } = req.body;
    if (!email) throw createError('Email is required', 400);

    const cleanEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: cleanEmail });

    // Always respond cleanly to avoid email enumeration in production
    if (!user) {
      res.json({
        success: true,
        message: 'If an account exists for that email, a password reset link has been sent.',
      });
      return;
    }

    const rawResetToken = crypto.randomBytes(32).toString('hex');
    user.passwordResetToken = crypto.createHash('sha256').update(rawResetToken).digest('hex');
    user.passwordResetExpiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
    await user.save();

    const resetUrl = `${env.frontendUrl}/staff/login?resetToken=${rawResetToken}`;
    await sendEmail(
      cleanEmail,
      'Password Reset Request — FoodHub ERP',
      `<p>Hello ${user.name},</p>
       <p>Click to reset your password (valid for 1 hour): <a href="${resetUrl}">Reset Password</a></p>`
    );

    await AuditLog.create({
      userId: user._id,
      userName: user.name,
      userRole: user.role,
      organizationId: user.organizationId,
      branchId: user.branchId,
      action: 'PASSWORD_RESET_REQUESTED',
      entityType: 'User',
      entityId: user._id.toString(),
      ipAddress: req.ip,
    });

    res.json({
      success: true,
      message: 'If an account exists for that email, a password reset link has been sent.',
      ...(env.nodeEnv !== 'production' ? { devResetToken: rawResetToken } : {}),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Complete Password Reset & Revoke All Existing Sessions
 */
export const resetPassword = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { token, newPassword } = req.body;
    if (!token || !newPassword) {
      throw createError('Reset token and new password are required', 400);
    }
    if (newPassword.length < 6) {
      throw createError('Password must be at least 6 characters', 400);
    }

    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
    const user = await User.findOne({
      passwordResetToken: hashedToken,
      passwordResetExpiry: { $gt: new Date() },
    });

    if (!user) {
      throw createError('Invalid or expired password reset token', 400);
    }

    user.password = await hashPassword(newPassword);
    user.passwordResetToken = undefined;
    user.passwordResetExpiry = undefined;
    user.loginAttempts = 0;
    user.lockUntil = undefined;
    await user.save();

    // Revoke all active sessions after password reset
    await StaffSession.updateMany(
      { userId: user._id, isActive: true },
      { isActive: false, revokedAt: new Date() }
    );

    await AuditLog.create({
      userId: user._id,
      userName: user.name,
      userRole: user.role,
      organizationId: user.organizationId,
      branchId: user.branchId,
      action: 'PASSWORD_RESET_COMPLETED',
      entityType: 'User',
      entityId: user._id.toString(),
      ipAddress: req.ip,
    });

    res.json({
      success: true,
      message: 'Password updated successfully. Please log in with your new password.',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get current staff profile, memberships, roles & authorized workspaces
 */
export const getStaffMe = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user) {
      throw createError('Not authorized', 401);
    }

    const user = await User.findById(req.user._id)
      .select('-password')
      .populate('branchId', 'name address code')
      .populate('organizationId', 'name slug settings')
      .populate('assignedBranches', 'name code');

    if (!user) {
      throw createError('Staff user not found', 404);
    }

    const effectiveRoles = Array.from(new Set([user.role, ...(user.roles || [])]));

    res.json({
      success: true,
      user: {
        ...user.toObject(),
        roles: effectiveRoles,
        portal: getPortalForRole(user.role),
        workspaces: getWorkspacesForUser(user),
      },
    });
  } catch (error) {
    next(error);
  }
};
