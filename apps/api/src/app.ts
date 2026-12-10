import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import type { DatabaseSync } from 'node:sqlite';
import type { SystemStatusDTO } from '@doculens/shared';
import type { AppConfig } from './config.js';
import { createAuthRouter } from './routes/auth.js';
import { createDocumentsRouter } from './routes/documents.js';
import { createChatRouter } from './routes/chat.js';

export function createApp(db: DatabaseSync, config: AppConfig) {
  const app = express();

  app.use(
    cors({
      origin: config.corsOrigin,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/system/status', (_req, res) => {
    const status: SystemStatusDTO = {
      provider: config.llmProvider,
      model:
        config.llmProvider === 'openai'
          ? config.openaiChatModel
          : config.llmProvider === 'gemini'
          ? config.geminiChatModel
          : 'extractive-grounded',
      embeddingsMode:
        config.llmProvider === 'openai'
          ? 'openai'
          : config.llmProvider === 'gemini'
          ? 'gemini'
          : 'local-lexical',
      hasExternalLlm: config.llmProvider !== 'extractive',
    };
    res.json(status);
  });

  app.use('/api/auth', createAuthRouter(db, config));
  app.use('/api/documents', createDocumentsRouter(db, config));
  app.use('/api/conversations', createChatRouter(db, config));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        error: `File exceeds maximum allowed size (${Math.round(config.maxUploadBytes / (1024 * 1024))} MB).`,
      });
      return;
    }
    console.error('Unhandled API error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
