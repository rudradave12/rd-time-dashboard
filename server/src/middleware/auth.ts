import { Request, Response, NextFunction } from 'express';

export type UserRole = 'admin' | 'staff';

export interface RoleScopedRequest extends Request {
  /** Must only be populated by trusted server-side authentication middleware. */
  userRole?: UserRole;
}

/**
 * Enforces role-based authorization using a server-verified role on the request.
 * Never trusts client-supplied headers such as `x-user-role`.
 */
export function requireRole(allowedRoles: UserRole[]) {
  return (req: RoleScopedRequest, res: Response, next: NextFunction) => {
    const role: UserRole = req.userRole === 'admin' ? 'admin' : 'staff';
    req.userRole = role;

    if (!allowedRoles.includes(role)) {
      return res.status(403).json({
        error: `Access denied. Action requires one of: ${allowedRoles.join(', ')}. Current role is '${role}'.`,
        code: 'ROLE_FORBIDDEN',
      });
    }
    next();
  };
}
