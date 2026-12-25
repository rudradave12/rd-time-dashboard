import { Request, Response, NextFunction } from 'express';

export type UserRole = 'admin' | 'staff';

export interface RoleScopedRequest extends Request {
  /** Must only be populated by trusted server-side authentication middleware. */
  userRole?: UserRole;
  firebaseUid?: string;
  deviceSessionId?: string;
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
