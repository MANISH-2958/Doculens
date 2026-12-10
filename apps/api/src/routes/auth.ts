import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { hashPassword, signSessionToken, verifyPassword } from '../auth/crypto.js';
import {
  SESSION_COOKIE_NAME,
  type AuthenticatedRequest,
  createAuthMiddleware,
} from '../auth/middleware.js';
import type { AppConfig } from '../config.js';
import { runInTransaction } from '../db/schema.js';

const signupSchema = z.object({
  email: z.string().email().max(254),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(128),
});

export function createAuthRouter(db: DatabaseSync, config: AppConfig): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(db, config.sessionSecret);

  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 1000 * 60 * 60 * 24 * 7,
  };

  router.post('/signup', (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid signup details', details: parsed.error.flatten() });
      return;
    }

    const email = parsed.data.email.toLowerCase().trim();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      res.status(409).json({ error: 'An account with that email already exists' });
      return;
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const passwordHash = hashPassword(parsed.data.password);

    db.prepare(
      'INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(id, email, parsed.data.name, passwordHash, now);

    const token = signSessionToken(id, config.sessionSecret);
    res.cookie(SESSION_COOKIE_NAME, token, cookieOptions);
    res.status(201).json({
      user: { id, email, name: parsed.data.name, createdAt: now },
      token,
    });
  });

  router.post('/login', (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid credentials format' });
      return;
    }

    const email = parsed.data.email.toLowerCase().trim();
    const row = db
      .prepare('SELECT id, email, name, password_hash, created_at FROM users WHERE email = ?')
      .get(email) as
      | { id: string; email: string; name: string; password_hash: string; created_at: string }
      | undefined;

    if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const token = signSessionToken(row.id, config.sessionSecret);
    res.cookie(SESSION_COOKIE_NAME, token, cookieOptions);
    res.json({
      user: { id: row.id, email: row.email, name: row.name, createdAt: row.created_at },
      token,
    });
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  router.delete('/account', requireAuth, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const userUploadDir = path.join(config.uploadsDir, userId);

    runInTransaction(db, () => {
      db.prepare('DELETE FROM chunks_fts WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    });

    if (fs.existsSync(userUploadDir)) {
      fs.rmSync(userUploadDir, { recursive: true, force: true });
    }

    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  return router;
}
