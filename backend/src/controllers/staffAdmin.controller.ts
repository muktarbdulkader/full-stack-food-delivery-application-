import { Response, NextFunction } from 'express';
import crypto from 'crypto';
import { User, UserRole } from '../models/User.model';
import { StaffInvitation } from '../models/StaffInvitation.model';
import { StaffRegistrationRequest } from '../models/StaffRegistrationRequest.model';
import { StaffSession } from '../models/StaffSession.model';
import { AuditLog } from '../models/AuditLog.model';
import { Branch } from '../models/Branch.model';
import { hashPassword } from '../utils/hash';
import { createError } from '../middlewares/error.middleware';
import { AuthRequest } from '../middlewares/auth.middleware';
import { sendEmail } from '../utils/email';
import { env } from '../config/env';

const resolveAdminOrgId = (req: AuthRequest): string => {
  const user = req.user as any;
  if (user.role === 'super_admin') {
    const requested =
      (req.headers['x-organization-id'] as string) ||
      req.body?.organizationId ||
      (req.query?.organizationId as string);
    return requested || user.organizationId?.toString();
  }
  if (!user.organizationId) {
    throw createError('Administrator account is not bound to any restaurant organization', 403);
  }
  return user.organizationId.toString();
};

const verifyBranchBelongsToOrg = async (
  branchId: string | undefined,
  organizationId: string
): Promise<string | undefined> => {
  if (!branchId) {
    const mainBranch = await Branch.findOne({ organizationId, isActive: true }).sort({
      isMainBranch: -1,
    });
    return mainBranch?._id?.toString();
  }
  const branch = await Branch.findOne({ _id: branchId, organizationId, isActive: true });
  if (!branch) {
    throw createError('Target branch does not belong to your restaurant organization', 403);
  }
  return branch._id.toString();
};

/**
 * List all staff members within the administrator's organization
 */
export const getStaffList = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { role, branchId, status, search, page = '1', limit = '50' } = req.query;
    const orgId = resolveAdminOrgId(req);

    const query: Record<string, any> = {
      role: { $nin: ['user', 'guest'] },
    };

    if (orgId) {
      query.organizationId = orgId;
    }
    if (role && role !== 'all') {
      query.role = role;
    }
    if (branchId) {
      query.branchId = branchId;
    }
    if (status) {
      query.registrationStatus = status;
    }
    if (search) {
      query.$or = [
        { name: { $regex: search as string, $options: 'i' } },
        { email: { $regex: search as string, $options: 'i' } },
        { employeeId: { $regex: search as string, $options: 'i' } },
      ];
    }

    const pageNum = parseInt(page as string, 10);
    const limitNum = parseInt(limit as string, 10);
    const skip = (pageNum - 1) * limitNum;

    const [staff, total] = await Promise.all([
      User.find(query)
        .select('-password')
        .populate('branchId', 'name code')
        .populate('organizationId', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum),
      User.countDocuments(query),
    ]);

    res.json({
      success: true,
      staff,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Invite staff member via email (never trusts frontend organizationId; validates branch ownership)
 */
export const inviteStaff = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email, name, role, branchId, permissions } = req.body;

    if (!email || !name || !role) {
      throw createError('Email, name, and role are required', 400);
    }

    if (role === 'super_admin' && req.user!.role !== 'super_admin') {
      throw createError('Cannot invite super_admin role', 403);
    }

    const orgId = resolveAdminOrgId(req);
    const verifiedBranchId = await verifyBranchBelongsToOrg(branchId, orgId);

    const cleanEmail = email.toLowerCase().trim();
    const existing = await User.findOne({ email: cleanEmail });
    if (existing && existing.isActive) {
      throw createError('An active account already exists with this email', 400);
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await StaffInvitation.updateMany(
      { invitedEmail: cleanEmail, organizationId: orgId, status: 'pending' },
      { status: 'revoked', revokedAt: new Date() }
    );

    const invitation = await StaffInvitation.create({
      invitedEmail: cleanEmail,
      invitedName: name.trim(),
      invitedBy: req.user!._id,
      role,
      branchId: verifiedBranchId,
      organizationId: orgId,
      permissions: Array.isArray(permissions) ? permissions : [],
      token: hashedToken,
      expiresAt,
      status: 'pending',
    });

    const inviteLink = `${env.frontendUrl}/staff/accept-invitation?token=${rawToken}`;
    const emailHtml = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
        <div style="background: linear-gradient(135deg, #10b981, #059669); padding: 24px; text-align: center; color: white;">
          <h1 style="margin: 0; font-size: 24px;">FoodHub ERP Invitation</h1>
          <p style="margin-top: 8px; opacity: 0.9;">Staff Portal Access</p>
        </div>
        <div style="padding: 28px; background: white; color: #374151;">
          <p>Hello <strong>${name}</strong>,</p>
          <p>You have been invited to join as <strong>${role.toUpperCase()}</strong>.</p>
          <div style="text-align: center; margin: 30px 0;">
            <a href="${inviteLink}" style="background-color: #10b981; color: white; padding: 12px 28px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">
              Accept Staff Invitation
            </a>
          </div>
          <p style="font-size: 13px; color: #6b7280;">This single-use invitation expires in 7 days.</p>
        </div>
      </div>
    `;

    await sendEmail(cleanEmail, 'Invitation to join FoodHub Staff Portal', emailHtml);

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: orgId as any,
      branchId: verifiedBranchId as any,
      action: 'STAFF_INVITED',
      entityType: 'StaffInvitation',
      entityId: invitation._id.toString(),
      details: { email: cleanEmail, role, branchId: verifiedBranchId },
    });

    res.status(201).json({
      success: true,
      message: `Invitation successfully sent to ${cleanEmail}`,
      invitationId: invitation._id,
      ...(env.nodeEnv !== 'production' ? { inviteLink } : {}),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Resend pending invitation (generates fresh single-use token & extends expiration)
 */
export const resendInvitation = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const orgId = resolveAdminOrgId(req);

    const inv = await StaffInvitation.findById(id);
    if (!inv) throw createError('Invitation not found', 404);

    if (req.user!.role !== 'super_admin' && inv.organizationId?.toString() !== orgId) {
      throw createError('Access denied: cross-tenant invitation modification blocked', 403);
    }

    if (inv.status !== 'pending') {
      throw createError(`Cannot resend invitation in '${inv.status}' status`, 400);
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    inv.token = crypto.createHash('sha256').update(rawToken).digest('hex');
    inv.expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await inv.save();

    const inviteLink = `${env.frontendUrl}/staff/accept-invitation?token=${rawToken}`;
    await sendEmail(
      inv.invitedEmail,
      'Reminder: Invitation to join FoodHub Staff Portal',
      `<p>Hello ${inv.invitedName}, click to accept your invitation: <a href="${inviteLink}">${inviteLink}</a></p>`
    );

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: inv.organizationId,
      branchId: inv.branchId,
      action: 'INVITATION_RESENT',
      entityType: 'StaffInvitation',
      entityId: inv._id.toString(),
      details: { email: inv.invitedEmail, role: inv.role },
    });

    res.json({
      success: true,
      message: `Invitation resent to ${inv.invitedEmail}`,
      ...(env.nodeEnv !== 'production' ? { inviteLink } : {}),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Direct staff creation by admin (strictly scoped to caller's organization)
 */
export const createStaffDirect = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { name, email, password, role, roles, branchId, permissions, phone } = req.body;

    if (!name || !email || !password || !role) {
      throw createError('Name, email, password, and role are required', 400);
    }

    if (role === 'super_admin' && req.user!.role !== 'super_admin') {
      throw createError('Cannot create super_admin user', 403);
    }

    const orgId = resolveAdminOrgId(req);
    const verifiedBranchId = await verifyBranchBelongsToOrg(branchId, orgId);

    const cleanEmail = email.toLowerCase().trim();
    const existing = await User.findOne({ email: cleanEmail });
    if (existing) {
      throw createError('An account with this email already exists', 400);
    }

    const hashedPassword = await hashPassword(password);
    const count = await User.countDocuments();
    const employeeId = `EMP-${1000 + count + 1}`;
    const roleList = Array.isArray(roles) && roles.length > 0 ? roles : [role];

    const newStaff = await User.create({
      name: name.trim(),
      email: cleanEmail,
      password: hashedPassword,
      role,
      roles: roleList,
      branchId: verifiedBranchId,
      assignedBranches: (verifiedBranchId ? [verifiedBranchId] : []) as any,
      organizationId: orgId,
      permissions: Array.isArray(permissions) ? permissions : [],
      phone,
      employeeId,
      registrationStatus: 'active',
      emailVerified: true,
      isActive: true,
      invitedBy: req.user!._id,
    });

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: orgId as any,
      branchId: verifiedBranchId as any,
      action: 'STAFF_CREATED_DIRECT',
      entityType: 'User',
      entityId: newStaff._id.toString(),
      details: { role, roles: roleList, employeeId, email: cleanEmail },
    });

    res.status(201).json({
      success: true,
      message: 'Staff member created successfully',
      staff: {
        _id: newStaff._id,
        employeeId: newStaff.employeeId,
        name: newStaff.name,
        email: newStaff.email,
        role: newStaff.role,
        roles: newStaff.roles,
        organizationId: newStaff.organizationId,
        branchId: newStaff.branchId,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Update staff member details / role / permissions / status (IDOR protected)
 */
export const updateStaffMember = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const {
      name,
      role,
      roles,
      branchId,
      permissions,
      phone,
      isActive,
      registrationStatus,
      employmentStatus,
      password,
    } = req.body;

    const orgId = resolveAdminOrgId(req);
    const user = await User.findById(id);
    if (!user) {
      throw createError('Staff member not found', 404);
    }

    if (req.user!.role !== 'super_admin' && user.organizationId?.toString() !== orgId) {
      throw createError('Access denied: cross-tenant employee modification blocked', 403);
    }

    if (role === 'super_admin' && req.user!.role !== 'super_admin') {
      throw createError('Cannot assign super_admin role', 403);
    }

    const prevRole = user.role;
    const prevPerms = [...(user.permissions || [])];
    const prevStatus = user.registrationStatus;

    if (name) user.name = name;
    if (role) {
      user.role = role;
      if (!roles) {
        user.roles = [role];
      }
    }
    if (Array.isArray(roles) && roles.length > 0) {
      user.roles = roles;
    }
    if (branchId !== undefined) {
      if (branchId) {
        const verifiedBranchId = await verifyBranchBelongsToOrg(branchId, orgId);
        user.branchId = verifiedBranchId as any;
        user.assignedBranches = [verifiedBranchId as any];
      } else {
        user.branchId = undefined;
      }
    }
    if (Array.isArray(permissions)) user.permissions = permissions;
    if (phone !== undefined) user.phone = phone;
    if (typeof isActive === 'boolean') user.isActive = isActive;
    if (registrationStatus) user.registrationStatus = registrationStatus;
    if (employmentStatus) user.employmentStatus = employmentStatus;
    if (password) {
      user.password = await hashPassword(password);
    }

    await user.save();

    // If employee is suspended or deactivated, immediately revoke all active sessions
    if (user.isActive === false || user.registrationStatus === 'suspended') {
      await StaffSession.updateMany(
        { userId: user._id, isActive: true },
        { isActive: false, revokedAt: new Date() }
      );
    }

    let action = 'STAFF_UPDATED';
    if (user.registrationStatus === 'suspended' && prevStatus !== 'suspended') {
      action = 'STAFF_SUSPENDED';
    } else if (user.registrationStatus === 'active' && prevStatus === 'suspended') {
      action = 'STAFF_REACTIVATED';
    } else if (role && role !== prevRole) {
      action = 'ROLE_CHANGED';
    } else if (permissions && JSON.stringify(prevPerms) !== JSON.stringify(user.permissions)) {
      action = 'PERMISSIONS_CHANGED';
    }

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: user.organizationId,
      branchId: user.branchId,
      action,
      entityType: 'User',
      entityId: user._id.toString(),
      details: {
        role: user.role,
        roles: user.roles,
        permissions: user.permissions,
        isActive: user.isActive,
        status: user.registrationStatus,
      },
    });

    const sanitized = user.toObject();
    delete (sanitized as any).password;

    res.json({
      success: true,
      message: 'Staff member updated successfully',
      staff: sanitized,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Revoke active sessions for a staff member (IDOR protected)
 */
export const revokeStaffSessions = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const orgId = resolveAdminOrgId(req);

    const target = await User.findById(id);
    if (!target) throw createError('Staff member not found', 404);

    if (req.user!.role !== 'super_admin' && target.organizationId?.toString() !== orgId) {
      throw createError('Access denied: cross-tenant session revocation blocked', 403);
    }

    await StaffSession.updateMany(
      { userId: id, isActive: true },
      { isActive: false, revokedAt: new Date() }
    );

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: target.organizationId,
      branchId: target.branchId,
      action: 'STAFF_SESSIONS_REVOKED',
      entityType: 'User',
      entityId: id,
    });

    res.json({ success: true, message: 'All active sessions revoked for this staff member' });
  } catch (error) {
    next(error);
  }
};

/**
 * List employee registration requests for the caller's organization
 */
export const getRegistrationRequests = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { status } = req.query;
    const orgId = resolveAdminOrgId(req);

    const filter: Record<string, any> = {
      requestedRole: { $ne: 'business_owner_pending' },
    };
    if (status && status !== 'all') {
      filter.status = status;
    }
    if (orgId) {
      filter.organizationId = orgId;
    }

    const requests = await StaffRegistrationRequest.find(filter)
      .select('-hashedPassword -verificationTokenHash -verificationCodeHash')
      .populate('requestedBranchId', 'name code')
      .populate('reviewedBy', 'name email')
      .sort({ createdAt: -1 });

    res.json({ success: true, requests });
  } catch (error) {
    next(error);
  }
};

/**
 * Approve registration request (IDOR protected, prevents self-approval, validates branch belongs to org)
 */
export const approveRegistrationRequest = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const { assignedRole, assignedBranchId, permissions } = req.body;
    const orgId = resolveAdminOrgId(req);

    const request = await StaffRegistrationRequest.findById(id);
    if (!request || request.requestedRole === 'business_owner_pending') {
      throw createError('Registration request not found', 404);
    }

    if (req.user!.role !== 'super_admin' && request.organizationId?.toString() !== orgId) {
      throw createError('Access denied: cross-tenant registration approval blocked', 403);
    }

    if (request.status !== 'pending') {
      throw createError(`Request is already ${request.status}`, 400);
    }

    if (req.user && req.user.email === request.email) {
      throw createError('Self-approval is forbidden by security policy', 403);
    }

    const roleToAssign = (assignedRole || request.requestedRole) as UserRole;
    if (roleToAssign === 'super_admin' && req.user!.role !== 'super_admin') {
      throw createError('Cannot grant super_admin role', 403);
    }

    const effectiveOrgId = request.organizationId?.toString() || orgId;
    const branchToAssign = await verifyBranchBelongsToOrg(
      assignedBranchId || request.requestedBranchId?.toString(),
      effectiveOrgId
    );

    const count = await User.countDocuments();
    const employeeId = `EMP-${1000 + count + 1}`;

    const user = await User.create({
      name: request.name,
      email: request.email,
      phone: request.phone,
      password: request.hashedPassword,
      role: roleToAssign,
      roles: [roleToAssign],
      branchId: branchToAssign,
      assignedBranches: (branchToAssign ? [branchToAssign] : []) as any,
      organizationId: effectiveOrgId,
      permissions: Array.isArray(permissions) ? permissions : [],
      employeeId,
      registrationStatus: 'active',
      emailVerified: true,
      isActive: true,
    });

    request.status = 'approved';
    request.reviewedBy = req.user!._id;
    request.reviewedAt = new Date();
    await request.save();

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: user.organizationId,
      branchId: user.branchId,
      action: 'REGISTRATION_APPROVED',
      entityType: 'StaffRegistrationRequest',
      entityId: request._id.toString(),
      details: {
        assignedRole: roleToAssign,
        assignedBranchId: branchToAssign,
        createdUserId: user._id.toString(),
      },
    });

    res.json({
      success: true,
      message: 'Registration request approved and staff account activated',
      user: {
        _id: user._id,
        employeeId: user.employeeId,
        name: user.name,
        email: user.email,
        role: user.role,
        roles: user.roles,
        organizationId: user.organizationId,
        branchId: user.branchId,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Reject registration request (IDOR protected)
 */
export const rejectRegistrationRequest = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    const orgId = resolveAdminOrgId(req);

    const request = await StaffRegistrationRequest.findById(id);
    if (!request || request.requestedRole === 'business_owner_pending') {
      throw createError('Registration request not found', 404);
    }

    if (req.user!.role !== 'super_admin' && request.organizationId?.toString() !== orgId) {
      throw createError('Access denied: cross-tenant registration rejection blocked', 403);
    }

    if (req.user && req.user.email === request.email) {
      throw createError('Action not permitted on own request', 403);
    }

    request.status = 'rejected';
    request.reviewedBy = req.user!._id;
    request.reviewedAt = new Date();
    request.rejectionReason = reason || 'Declined by administrator';
    await request.save();

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: request.organizationId,
      branchId: request.requestedBranchId,
      action: 'REGISTRATION_REJECTED',
      entityType: 'StaffRegistrationRequest',
      entityId: request._id.toString(),
      details: { reason },
    });

    res.json({ success: true, message: 'Registration request rejected' });
  } catch (error) {
    next(error);
  }
};

/**
 * List sent invitations for the caller's organization
 */
export const getInvitations = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const orgId = resolveAdminOrgId(req);
    const filter: Record<string, any> = {};
    if (orgId) {
      filter.organizationId = orgId;
    }

    const invitations = await StaffInvitation.find(filter)
      .populate('invitedBy', 'name email')
      .populate('branchId', 'name code')
      .sort({ createdAt: -1 });

    res.json({ success: true, invitations });
  } catch (error) {
    next(error);
  }
};

/**
 * Revoke invitation (IDOR protected)
 */
export const revokeInvitation = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const orgId = resolveAdminOrgId(req);

    const inv = await StaffInvitation.findById(id);
    if (!inv) throw createError('Invitation not found', 404);

    if (req.user!.role !== 'super_admin' && inv.organizationId?.toString() !== orgId) {
      throw createError('Access denied: cross-tenant invitation revocation blocked', 403);
    }

    inv.status = 'revoked';
    inv.revokedAt = new Date();
    await inv.save();

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: inv.organizationId,
      branchId: inv.branchId,
      action: 'INVITATION_REVOKED',
      entityType: 'StaffInvitation',
      entityId: inv._id.toString(),
      details: { invitedEmail: inv.invitedEmail },
    });

    res.json({ success: true, message: 'Invitation revoked' });
  } catch (error) {
    next(error);
  }
};

/**
 * Get Staff Audit Activity Logs for caller's organization
 */
export const getStaffActivityLogs = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { userId, action, limit = '100' } = req.query;
    const orgId = resolveAdminOrgId(req);

    const query: Record<string, any> = {};
    if (userId) query.userId = userId;
    if (action) query.action = action;
    if (orgId) query.organizationId = orgId;

    const logs = await AuditLog.find(query)
      .sort({ createdAt: -1 })
      .limit(parseInt(limit as string, 10));

    res.json({ success: true, logs });
  } catch (error) {
    next(error);
  }
};
