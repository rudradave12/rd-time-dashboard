import { Request, Response, NextFunction } from 'express';

export type UserRole = 'admin' | 'staff';

export function requireRole(allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const roleHeader = (req.headers['x-user-role'] as string || 'staff').toLowerCase();
    const role: UserRole = roleHeader === 'admin' ? 'admin' : 'staff';
    (req as any).userRole = role;

    if (!allowedRoles.includes(role)) {
      return res.status(403).json({
        error: `Access denied. Action requires one of: ${allowedRoles.join(', ')}. Current role is '${role}'.`
      });
    }
    next();
  };
}
