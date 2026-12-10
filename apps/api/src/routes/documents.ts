import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import type { DatabaseSync } from 'node:sqlite';
import type { ChunkPreviewDTO, DocumentDTO, DocumentDetailDTO } from '@doculens/shared';
import { type AuthenticatedRequest, createAuthMiddleware } from '../auth/middleware.js';
import type { AppConfig } from '../config.js';
import { runInTransaction } from '../db/schema.js';
import { IngestionError, ingestDocumentUpload, mapVersionRow } from '../rag/ingest.js';

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.csv', '.tsv', '.md', '.markdown', '.txt', '.json']);

export function createDocumentsRouter(db: DatabaseSync, config: AppConfig): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(db, config.sessionSecret);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadBytes },
  });

  router.use(requireAuth);

  router.get('/', (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const docs = db
      .prepare(
        `
        SELECT
          d.*,
          (SELECT COUNT(*) FROM document_versions dv_cnt WHERE dv_cnt.document_id = d.id) AS version_count
        FROM documents d
        WHERE d.user_id = ?
        ORDER BY d.updated_at DESC
      `
      )
      .all(userId) as Array<Record<string, unknown>>;

    const result: DocumentDTO[] = docs.map((d) => {
      const activeRow = d.active_version_id
        ? (db
            .prepare('SELECT * FROM document_versions WHERE id = ? AND user_id = ?')
            .get(String(d.active_version_id), userId) as Record<string, unknown> | undefined)
        : undefined;

      return {
        id: String(d.id),
        title: String(d.title),
        normalizedName: String(d.normalized_name),
        activeVersionId: d.active_version_id ? String(d.active_version_id) : null,
        createdAt: String(d.created_at),
        updatedAt: String(d.updated_at),
        activeVersion: activeRow ? mapVersionRow(activeRow) : null,
        versionCount: Number(d.version_count ?? 0),
      };
    });

    res.json({ documents: result });
  });

  router.post('/', upload.single('file'), async (req: AuthenticatedRequest, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please attach a file to upload.' });
      return;
    }

    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      res.status(400).json({
        error: `Unsupported file type "${ext || 'unknown'}". Supported formats: PDF, DOCX, CSV, TSV, Markdown, TXT.`,
      });
      return;
    }

    try {
      const autoVersion =
        req.body?.autoVersion === 'false' || req.body?.autoVersion === false ? false : true;
      const targetDocumentId =
        typeof req.body?.documentId === 'string' && req.body.documentId.trim()
          ? req.body.documentId.trim()
          : undefined;
      const title =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim()
          : undefined;

      const outcome = await ingestDocumentUpload(db, config, {
        userId: req.user!.id,
        buffer: file.buffer,
        originalFilename: file.originalname,
        mimeType: file.mimetype,
        title,
        targetDocumentId,
        autoVersion,
      });

      res.status(201).json(outcome);
    } catch (err) {
      if (err instanceof IngestionError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error('Upload ingestion error:', err);
      res.status(500).json({ error: 'Failed to parse and index the uploaded document.' });
    }
  });

  router.post('/:id/versions', upload.single('file'), async (req: AuthenticatedRequest, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please attach a file for the new version.' });
      return;
    }

    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      res.status(400).json({
        error: `Unsupported file type "${ext || 'unknown'}". Supported formats: PDF, DOCX, CSV, TSV, Markdown, TXT.`,
      });
      return;
    }

    try {
      const outcome = await ingestDocumentUpload(db, config, {
        userId: req.user!.id,
        buffer: file.buffer,
        originalFilename: file.originalname,
        mimeType: file.mimetype,
        targetDocumentId: String(req.params.id),
      });
      res.status(201).json(outcome);
    } catch (err) {
      if (err instanceof IngestionError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error('Version upload error:', err);
      res.status(500).json({ error: 'Failed to upload new document version.' });
    }
  });

  router.get('/:id', (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const docId = String(req.params.id);

    const docRow = db
      .prepare('SELECT * FROM documents WHERE id = ? AND user_id = ?')
      .get(docId, userId) as Record<string, unknown> | undefined;

    if (!docRow) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    const versionRows = db
      .prepare(
        'SELECT * FROM document_versions WHERE document_id = ? AND user_id = ? ORDER BY version_number DESC'
      )
      .all(docId, userId) as Array<Record<string, unknown>>;

    const versions = versionRows.map(mapVersionRow);
    const activeVersion = versions.find((v) => v.isActive) ?? null;

    const chunkRows = activeVersion
      ? (db
          .prepare(
            `SELECT id, chunk_index, page_start, page_end, section_title, block_type, content
             FROM chunks
             WHERE version_id = ? AND user_id = ? AND is_active = 1
             ORDER BY chunk_index ASC
             LIMIT 100`
          )
          .all(activeVersion.id, userId) as Array<Record<string, unknown>>)
      : [];

    const chunks: ChunkPreviewDTO[] = chunkRows.map((c) => ({
      id: String(c.id),
      chunkIndex: Number(c.chunk_index),
      pageStart: Number(c.page_start),
      pageEnd: Number(c.page_end),
      sectionTitle: c.section_title ? String(c.section_title) : null,
      blockType: String(c.block_type) === 'table' ? 'table' : 'text',
      content: String(c.content),
    }));

    const detail: DocumentDetailDTO = {
      id: String(docRow.id),
      title: String(docRow.title),
      normalizedName: String(docRow.normalized_name),
      activeVersionId: docRow.active_version_id ? String(docRow.active_version_id) : null,
      createdAt: String(docRow.created_at),
      updatedAt: String(docRow.updated_at),
      activeVersion,
      versionCount: versions.length,
      versions,
      chunks,
    };

    res.json({ document: detail });
  });

  // Hard delete entire document: removes raw files on disk, all versions, chunks, embeddings, and FTS index
  router.delete('/:id', (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const docId = String(req.params.id);

    const existing = db
      .prepare('SELECT id FROM documents WHERE id = ? AND user_id = ?')
      .get(docId, userId);

    if (!existing) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    const versionPaths = db
      .prepare('SELECT storage_path FROM document_versions WHERE document_id = ? AND user_id = ?')
      .all(docId, userId) as Array<{ storage_path: string }>;

    runInTransaction(db, () => {
      db.prepare('DELETE FROM chunks_fts WHERE document_id = ? AND user_id = ?').run(docId, userId);
      db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(docId, userId);

      // Remove deleted doc from any conversation scopes owned by this user
      const convos = db
        .prepare('SELECT id, scoped_document_ids_json FROM conversations WHERE user_id = ?')
        .all(userId) as Array<{ id: string; scoped_document_ids_json: string }>;
      for (const c of convos) {
        const ids = JSON.parse(c.scoped_document_ids_json || '[]') as string[];
        if (ids.includes(docId)) {
          const updated = ids.filter((id) => id !== docId);
          db.prepare('UPDATE conversations SET scoped_document_ids_json = ? WHERE id = ?').run(
            JSON.stringify(updated),
            c.id
          );
        }
      }
    });

    // Delete raw uploaded files & document directory from disk
    const docDir = path.join(config.uploadsDir, userId, docId);
    if (fs.existsSync(docDir)) {
      fs.rmSync(docDir, { recursive: true, force: true });
    }
    for (const vp of versionPaths) {
      if (vp.storage_path && fs.existsSync(vp.storage_path)) {
        fs.rmSync(vp.storage_path, { force: true });
      }
    }

    res.json({ ok: true, deletedDocumentId: docId });
  });

  // Hard delete a specific version (e.g. purge an old superseded version)
  router.delete('/:id/versions/:versionId', (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const docId = String(req.params.id);
    const versionId = String(req.params.versionId);

    const versionRow = db
      .prepare(
        'SELECT id, storage_path, is_active FROM document_versions WHERE id = ? AND document_id = ? AND user_id = ?'
      )
      .get(versionId, docId, userId) as
      | { id: string; storage_path: string; is_active: number }
      | undefined;

    if (!versionRow) {
      res.status(404).json({ error: 'Document version not found' });
      return;
    }

    if (versionRow.is_active === 1) {
      res.status(400).json({
        error: 'Cannot delete the active version individually. Delete the entire document instead.',
      });
      return;
    }

    runInTransaction(db, () => {
      db.prepare('DELETE FROM chunks_fts WHERE version_id = ? AND user_id = ?').run(
        versionId,
        userId
      );
      db.prepare('DELETE FROM document_versions WHERE id = ? AND user_id = ?').run(
        versionId,
        userId
      );
    });

    if (versionRow.storage_path && fs.existsSync(versionRow.storage_path)) {
      const parentDir = path.dirname(versionRow.storage_path);
      fs.rmSync(parentDir, { recursive: true, force: true });
    }

    res.json({ ok: true, deletedVersionId: versionId });
  });

  return router;
}
