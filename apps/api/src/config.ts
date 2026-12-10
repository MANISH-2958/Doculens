import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';

// Load root .env if present (never committed to repo)
const rootEnv = path.resolve(process.cwd(), '.env');
const parentRootEnv = path.resolve(process.cwd(), '../../.env');
if (fs.existsSync(rootEnv)) {
  dotenv.config({ path: rootEnv });
} else if (fs.existsSync(parentRootEnv)) {
  dotenv.config({ path: parentRootEnv });
}

export type LlmProviderMode = 'openai' | 'gemini' | 'extractive';

export interface AppConfig {
  apiPort: number;
  corsOrigin: string;
  dataDir: string;
  dbPath: string;
  uploadsDir: string;
  sessionSecret: string;
  llmProvider: LlmProviderMode;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiChatModel: string;
  openaiEmbedModel: string;
  geminiApiKey: string;
  geminiChatModel: string;
  geminiEmbedModel: string;
  maxUploadBytes: number;
}

function resolveDataDir(): string {
  if (process.env.DATA_DIR && process.env.DATA_DIR.trim().length > 0) {
    return path.resolve(process.env.DATA_DIR.trim());
  }
  // Default to <repo-root>/data when invoked from apps/api or root
  const cwd = process.cwd();
  if (cwd.endsWith(path.join('apps', 'api'))) {
    return path.resolve(cwd, '../../data');
  }
  return path.resolve(cwd, 'data');
}

function resolveSessionSecret(dataDir: string): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
    return process.env.SESSION_SECRET.trim();
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const secretFile = path.join(dataDir, '.session_secret');
  if (fs.existsSync(secretFile)) {
    return fs.readFileSync(secretFile, 'utf8').trim();
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretFile, generated, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

function resolveProvider(): LlmProviderMode {
  const requested = (process.env.LLM_PROVIDER ?? 'auto').toLowerCase().trim();
  const hasOpenAi = Boolean(process.env.OPENAI_API_KEY?.trim());
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());

  if (requested === 'openai' && hasOpenAi) return 'openai';
  if (requested === 'gemini' && hasGemini) return 'gemini';
  if (requested === 'extractive') return 'extractive';
  if (requested === 'auto') {
    if (hasOpenAi) return 'openai';
    if (hasGemini) return 'gemini';
  }
  return 'extractive';
}

export function loadConfig(): AppConfig {
  const dataDir = resolveDataDir();
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  return {
    apiPort: Number(process.env.API_PORT ?? 4000),
    corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
    dataDir,
    dbPath: path.join(dataDir, 'doculens.sqlite'),
    uploadsDir,
    sessionSecret: resolveSessionSecret(dataDir),
    llmProvider: resolveProvider(),
    openaiApiKey: process.env.OPENAI_API_KEY?.trim() ?? '',
    openaiBaseUrl: (process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    openaiChatModel: process.env.OPENAI_CHAT_MODEL?.trim() || 'gpt-4o-mini',
    openaiEmbedModel: process.env.OPENAI_EMBED_MODEL?.trim() || 'text-embedding-3-small',
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() ?? '',
    geminiChatModel: process.env.GEMINI_CHAT_MODEL?.trim() || 'gemini-3.5-flash',
    geminiEmbedModel: process.env.GEMINI_EMBED_MODEL?.trim() || 'gemini-embedding-001',
    maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES ?? 25 * 1024 * 1024),
  };
}
