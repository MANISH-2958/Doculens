import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { UserDTO } from '@doculens/shared';
import { verifySessionToken } from './crypto.js';

export const SESSION_COOKIE_NAME = 'doculens_session';

export interface AuthenticatedRequest extends Request {
  user?: UserDTO;
}

export function createAuthMiddleware(db: DatabaseSync, sessionSecret: string) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;

    const token = bearerToken || cookieToken;
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const payload = verifySessionToken(token, sessionSecret);
    if (!payload) {
      res.status(401).json({ error: 'Invalid or expired session' });
      return;
    }

    const row = db
      .prepare('SELECT id, email, name, created_at FROM users WHERE id = ?')
      .get(payload.userId) as
      | { id: string; email: string; name: string; created_at: string }
      | undefined;

    if (!row) {
      res.status(401).json({ error: 'Account not found' });
      return;
    }

    req.user = {
      id: row.id,
      email: row.email,
      name: row.name,
      createdAt: row.created_at,
    };
    next();
  };
}
