import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type {
  AnswerConfidence,
  ChatMessageDTO,
  CitationDTO,
  ConversationDTO,
  ConversationDetailDTO,
} from '@doculens/shared';
import { type AuthenticatedRequest, createAuthMiddleware } from '../auth/middleware.js';
import type { AppConfig } from '../config.js';
import { answerQuestionWithRag } from '../rag/generator.js';

const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  scopedDocumentIds: z.array(z.string()).optional(),
});

const updateConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  scopedDocumentIds: z.array(z.string()).optional(),
});

const sendMessageSchema = z.object({
  content: z.string().trim().min(1).max(4000),
  scopedDocumentIds: z.array(z.string()).optional(),
});

function validateOwnedDocumentIds(
  db: DatabaseSync,
  userId: string,
  requestedIds: string[]
): string[] {
  if (requestedIds.length === 0) return [];
  const unique = [...new Set(requestedIds)];
  const placeholders = unique.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT id FROM documents WHERE user_id = ? AND id IN (${placeholders})`)
    .all(userId, ...unique) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

function mapConversation(row: Record<string, unknown>): ConversationDTO {
  return {
    id: String(row.id),
    title: String(row.title),
    scopedDocumentIds: JSON.parse(String(row.scoped_document_ids_json ?? '[]')) as string[],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMessage(row: Record<string, unknown>): ChatMessageDTO {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    role: String(row.role) === 'user' ? 'user' : 'assistant',
    content: String(row.content),
    citations: JSON.parse(String(row.citations_json ?? '[]')) as CitationDTO[],
    confidence: (row.confidence ? String(row.confidence) : null) as AnswerConfidence | null,
    abstained: Number(row.abstained) === 1,
    providerUsed: row.provider_used ? String(row.provider_used) : null,
    createdAt: String(row.created_at),
  };
}

export function createChatRouter(db: DatabaseSync, config: AppConfig): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(db, config.sessionSecret);

  router.use(requireAuth);

  router.get('/', (req: AuthenticatedRequest, res) => {
    const rows = db
      .prepare('SELECT * FROM conversations WHERE user_id = ? ORDER BY updated_at DESC')
      .all(req.user!.id) as Array<Record<string, unknown>>;
    res.json({ conversations: rows.map(mapConversation) });
  });

  router.post('/', (req: AuthenticatedRequest, res) => {
    const parsed = createConversationSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid conversation payload' });
      return;
    }

    const userId = req.user!.id;
    const scopedIds = validateOwnedDocumentIds(db, userId, parsed.data.scopedDocumentIds ?? []);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const title = parsed.data.title || 'New Chat';

    db.prepare(
      'INSERT INTO conversations (id, user_id, title, scoped_document_ids_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, userId, title, JSON.stringify(scopedIds), now, now);

    res.status(201).json({
      conversation: {
        id,
        title,
        scopedDocumentIds: scopedIds,
        createdAt: now,
        updatedAt: now,
      },
    });
  });

  router.get('/:id', (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const convoId = String(req.params.id);

    const row = db
      .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
      .get(convoId, userId) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }

    const msgRows = db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC')
      .all(convoId, userId) as Array<Record<string, unknown>>;

    const detail: ConversationDetailDTO = {
      ...mapConversation(row),
      messages: msgRows.map(mapMessage),
    };

    res.json({ conversation: detail });
  });

  router.patch('/:id', (req: AuthenticatedRequest, res) => {
    const parsed = updateConversationSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid update payload' });
      return;
    }

    const userId = req.user!.id;
    const convoId = String(req.params.id);
    const existing = db
      .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
      .get(convoId, userId) as Record<string, unknown> | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }

    const nextTitle = parsed.data.title ?? String(existing.title);
    const nextScope = parsed.data.scopedDocumentIds
      ? validateOwnedDocumentIds(db, userId, parsed.data.scopedDocumentIds)
      : (JSON.parse(String(existing.scoped_document_ids_json ?? '[]')) as string[]);
    const now = new Date().toISOString();

    db.prepare(
      'UPDATE conversations SET title = ?, scoped_document_ids_json = ?, updated_at = ? WHERE id = ? AND user_id = ?'
    ).run(nextTitle, JSON.stringify(nextScope), now, convoId, userId);

    res.json({
      conversation: {
        id: convoId,
        title: nextTitle,
        scopedDocumentIds: nextScope,
        createdAt: String(existing.created_at),
        updatedAt: now,
      },
    });
  });

  router.delete('/:id', (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const convoId = String(req.params.id);
    const result = db
      .prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?')
      .run(convoId, userId);

    if (result.changes === 0) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/:id/messages', async (req: AuthenticatedRequest, res) => {
    const parsed = sendMessageSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Message content cannot be empty' });
      return;
    }

    const userId = req.user!.id;
    const convoId = String(req.params.id);
    const convo = db
      .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
      .get(convoId, userId) as Record<string, unknown> | undefined;

    if (!convo) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }

    const scopedIds = parsed.data.scopedDocumentIds
      ? validateOwnedDocumentIds(db, userId, parsed.data.scopedDocumentIds)
      : (JSON.parse(String(convo.scoped_document_ids_json ?? '[]')) as string[]);

    const historyRows = db
      .prepare(
        'SELECT role, content FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 6'
      )
      .all(convoId, userId) as Array<{ role: 'user' | 'assistant'; content: string }>;
    const history = [...historyRows].reverse();

    const userMsgId = crypto.randomUUID();
    const userNow = new Date().toISOString();

    db.prepare(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, citations_json, confidence, abstained, provider_used, created_at)
       VALUES (?, ?, ?, 'user', ?, '[]', NULL, 0, NULL, ?)`
    ).run(userMsgId, convoId, userId, parsed.data.content, userNow);

    const ragAnswer = await answerQuestionWithRag(db, config, {
      userId,
      query: parsed.data.content,
      scopedDocumentIds: scopedIds,
      history,
    });

    const assistantMsgId = crypto.randomUUID();
    const assistantNow = new Date(Date.now() + 1).toISOString();

    db.prepare(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, citations_json, confidence, abstained, provider_used, created_at)
       VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?)`
    ).run(
      assistantMsgId,
      convoId,
      userId,
      ragAnswer.content,
      JSON.stringify(ragAnswer.citations),
      ragAnswer.confidence,
      ragAnswer.abstained ? 1 : 0,
      ragAnswer.providerUsed,
      assistantNow
    );

    const nextTitle =
      String(convo.title) === 'New Chat'
        ? parsed.data.content.slice(0, 60) + (parsed.data.content.length > 60 ? '...' : '')
        : String(convo.title);

    db.prepare(
      'UPDATE conversations SET title = ?, scoped_document_ids_json = ?, updated_at = ? WHERE id = ? AND user_id = ?'
    ).run(nextTitle, JSON.stringify(scopedIds), assistantNow, convoId, userId);

    const userMessage: ChatMessageDTO = {
      id: userMsgId,
      conversationId: convoId,
      role: 'user',
      content: parsed.data.content,
      citations: [],
      confidence: null,
      abstained: false,
      providerUsed: null,
      createdAt: userNow,
    };

    const assistantMessage: ChatMessageDTO = {
      id: assistantMsgId,
      conversationId: convoId,
      role: 'assistant',
      content: ragAnswer.content,
      citations: ragAnswer.citations,
      confidence: ragAnswer.confidence,
      abstained: ragAnswer.abstained,
      providerUsed: ragAnswer.providerUsed,
      createdAt: assistantNow,
    };

    res.status(201).json({
      userMessage,
      assistantMessage,
      conversationTitle: nextTitle,
    });
  });

  return router;
}
