import { Request, Response, NextFunction } from 'express';
import type {
  StaffAccessPermissions,
  StaffOperationalModeKey,
  StaffOperationalPageKey,
} from '@rd-dashboard/shared';

export type UserRole = 'admin' | 'staff';

export interface RoleScopedRequest extends Request {
  /** Must only be populated by trusted server-side authentication middleware. */
  userRole?: UserRole;
  firebaseUid?: string;
  deviceSessionId?: string;
  staffPermissions?: StaffAccessPermissions;
}

/**
 * Enforces role-based authorization using a server-verified role on the request.
 * Never trusts client-supplied headers such as `x-user-role`, query params, or
 * request bodies. Fails closed when no verified role is present.
 */
export function requireRole(allowedRoles: UserRole[]) {
  return (req: RoleScopedRequest, res: Response, next: NextFunction) => {
    const role = req.userRole;
    if (role !== 'admin' && role !== 'staff') {
      return res.status(403).json({
        error: 'Access denied. A verified account role is required.',
        code: 'ROLE_REQUIRED',
      });
    }

    if (!allowedRoles.includes(role)) {
      return res.status(403).json({
        error: `Access denied. Action requires one of: ${allowedRoles.join(', ')}. Current role is '${role}'.`,
        code: 'ROLE_FORBIDDEN',
      });
    }
    next();
  };
}

/**
 * Enforces granular operating-mode permission for verified `staff` requests.
 * Administrators always retain full access. Fails closed for Staff when
 * `staffPermissions` does not include the resolved operational mode.
 */
export function requireStaffMode(
  modeOrResolver: StaffOperationalModeKey | ((req: RoleScopedRequest) => StaffOperationalModeKey),
) {
  return (req: RoleScopedRequest, res: Response, next: NextFunction) => {
    if (req.userRole === 'admin') {
      return next();
    }
    if (req.userRole !== 'staff') {
      return res.status(403).json({
        error: 'Access denied. A verified account role is required.',
        code: 'ROLE_REQUIRED',
      });
    }
    const mode = typeof modeOrResolver === 'function' ? modeOrResolver(req) : modeOrResolver;
    const allowedModes = req.staffPermissions?.allowedModes ?? [];
    if (!allowedModes.includes(mode)) {
      return res.status(403).json({
        error: `No Permission: Your Staff account is not permitted to perform '${mode}' operations.`,
        code: 'PERMISSION_DENIED',
      });
    }
    return next();
  };
}

/**
 * Enforces granular operational-page permission for verified `staff` requests.
 */
export function requireStaffPage(page: StaffOperationalPageKey) {
  return (req: RoleScopedRequest, res: Response, next: NextFunction) => {
    if (req.userRole === 'admin') {
      return next();
    }
    if (req.userRole !== 'staff') {
      return res.status(403).json({
        error: 'Access denied. A verified account role is required.',
        code: 'ROLE_REQUIRED',
      });
    }
    const allowedPages = req.staffPermissions?.allowedPages ?? [];
    if (!allowedPages.includes(page)) {
      return res.status(403).json({
        error: `No Permission: Your Staff account is not permitted to access '${page}'.`,
        code: 'PERMISSION_DENIED',
      });
    }
    return next();
  };
}
