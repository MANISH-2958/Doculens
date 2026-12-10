import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { DocumentDTO, DocumentVersionDTO } from '@doculens/shared';
import type { AppConfig } from '../config.js';
import { runInTransaction } from '../db/schema.js';
import { generateDocumentBrief } from './brief.js';
import { chunkParsedBlocks } from './chunker.js';
import { embedTexts, vectorToBuffer } from './embeddings.js';
import { parseUploadedFile } from './parser.js';

export class IngestionError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function normalizeDocumentName(filename: string): string {
  const base = path.basename(filename, path.extname(filename));
  return base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled';
}

function sanitizeFilename(filename: string): string {
  const clean = path.basename(filename).replace(/[^a-zA-Z0-9._-]+/g, '_');
  return clean.slice(0, 120) || 'document';
}

export function mapVersionRow(row: Record<string, unknown>): DocumentVersionDTO {
  return {
    id: String(row.id),
    documentId: String(row.document_id),
    versionNumber: Number(row.version_number),
    originalFilename: String(row.original_filename),
    mimeType: String(row.mime_type),
    fileSize: Number(row.file_size),
    pageCount: Number(row.page_count),
    tableCount: Number(row.table_count),
    chunkCount: Number(row.chunk_count),
    summary: String(row.summary ?? ''),
    headings: JSON.parse(String(row.headings_json ?? '[]')) as string[],
    suggestedQuestions: JSON.parse(String(row.suggested_questions_json ?? '[]')) as string[],
    isActive: Number(row.is_active) === 1,
    createdAt: String(row.created_at),
    supersededAt: row.superseded_at ? String(row.superseded_at) : null,
  };
}

export async function ingestDocumentUpload(
  db: DatabaseSync,
  config: AppConfig,
  params: {
    userId: string;
    buffer: Buffer;
    originalFilename: string;
    mimeType: string;
    title?: string;
    targetDocumentId?: string;
    autoVersion?: boolean;
  }
): Promise<{ document: DocumentDTO; replacedPreviousVersion: boolean }> {
  if (!params.buffer || params.buffer.length === 0) {
    throw new IngestionError('Uploaded file is empty.', 400);
  }

  const parsed = await parseUploadedFile(
    params.buffer,
    params.originalFilename,
    params.mimeType
  );

  const chunks = chunkParsedBlocks(parsed.blocks);
  if (chunks.length === 0) {
    throw new IngestionError(
      'No extractable text found in this file. Scanned image-only PDFs without an embedded text layer are not supported.',
      422
    );
  }

  const defaultTitle =
    params.title?.trim() ||
    path.basename(params.originalFilename, path.extname(params.originalFilename)) ||
    params.originalFilename;
  const normalizedName = normalizeDocumentName(params.originalFilename);

  // Determine if this creates a new logical document or supersedes an existing version
  let existingDoc: { id: string; title: string } | undefined;
  if (params.targetDocumentId) {
    existingDoc = db
      .prepare('SELECT id, title FROM documents WHERE id = ? AND user_id = ?')
      .get(params.targetDocumentId, params.userId) as { id: string; title: string } | undefined;
    if (!existingDoc) {
      throw new IngestionError('Target document not found.', 404);
    }
  } else if (params.autoVersion !== false) {
    existingDoc = db
      .prepare('SELECT id, title FROM documents WHERE user_id = ? AND normalized_name = ?')
      .get(params.userId, normalizedName) as { id: string; title: string } | undefined;
  }

  const documentId = existingDoc ? existingDoc.id : crypto.randomUUID();
  const docTitle = existingDoc ? (params.title?.trim() || existingDoc.title) : defaultTitle;

  const maxVersionRow = existingDoc
    ? (db
        .prepare('SELECT COALESCE(MAX(version_number), 0) AS max_v FROM document_versions WHERE document_id = ?')
        .get(documentId) as { max_v: number })
    : { max_v: 0 };

  const versionNumber = Number(maxVersionRow.max_v) + 1;
  const versionId = crypto.randomUUID();
  const now = new Date().toISOString();
  const sha256 = crypto.createHash('sha256').update(params.buffer).digest('hex');

  // Compute brief & embeddings BEFORE mutating the active index so failed parses/calls never break existing active docs
  const brief = await generateDocumentBrief(docTitle, parsed, config);
  const textsForEmbedding = chunks.map((c) =>
    c.sectionTitle ? `${c.sectionTitle}\n${c.content}` : c.content
  );
  const embeddings = await embedTexts(textsForEmbedding, config);

  // Persist raw file under tenant-isolated path
  const versionDir = path.join(config.uploadsDir, params.userId, documentId, `v${versionNumber}`);
  fs.mkdirSync(versionDir, { recursive: true });
  const storagePath = path.join(versionDir, sanitizeFilename(params.originalFilename));
  fs.writeFileSync(storagePath, params.buffer);

  try {
    runInTransaction(db, () => {
      if (existingDoc) {
        db.prepare(
          'UPDATE document_versions SET is_active = 0, superseded_at = COALESCE(superseded_at, ?) WHERE document_id = ? AND user_id = ? AND is_active = 1'
        ).run(now, documentId, params.userId);

        db.prepare(
          'UPDATE chunks SET is_active = 0 WHERE document_id = ? AND user_id = ? AND is_active = 1'
        ).run(documentId, params.userId);

        // Physically purge superseded version chunks from FTS5 index
        db.prepare('DELETE FROM chunks_fts WHERE document_id = ? AND user_id = ?').run(
          documentId,
          params.userId
        );

        db.prepare(
          'UPDATE documents SET title = ?, active_version_id = ?, updated_at = ? WHERE id = ? AND user_id = ?'
        ).run(docTitle, versionId, now, documentId, params.userId);
      } else {
        db.prepare(
          'INSERT INTO documents (id, user_id, title, normalized_name, active_version_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(documentId, params.userId, docTitle, normalizedName, versionId, now, now);
      }

      db.prepare(
        `INSERT INTO document_versions (
          id, document_id, user_id, version_number, original_filename, mime_type,
          file_size, sha256, storage_path, page_count, table_count, chunk_count,
          summary, headings_json, suggested_questions_json, is_active, created_at, superseded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL)`
      ).run(
        versionId,
        documentId,
        params.userId,
        versionNumber,
        params.originalFilename,
        params.mimeType || 'application/octet-stream',
        params.buffer.length,
        sha256,
        storagePath,
        parsed.pageCount,
        parsed.tableCount,
        chunks.length,
        brief.summary,
        JSON.stringify(parsed.headings),
        JSON.stringify(brief.suggestedQuestions),
        now
      );

      const insertChunk = db.prepare(
        `INSERT INTO chunks (
          id, user_id, document_id, version_id, chunk_index, page_start, page_end,
          section_title, block_type, content, embedding, embedding_dim, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      );
      const insertFts = db.prepare(
        `INSERT INTO chunks_fts (chunk_id, user_id, document_id, version_id, section_title, content)
         VALUES (?, ?, ?, ?, ?, ?)`
      );

      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i]!;
        const chunkId = crypto.randomUUID();
        const vec = embeddings?.[i];
        const vecBuf = vec ? vectorToBuffer(vec) : null;
        const vecDim = vec ? vec.length : 0;

        insertChunk.run(
          chunkId,
          params.userId,
          documentId,
          versionId,
          ch.chunkIndex,
          ch.pageStart,
          ch.pageEnd,
          ch.sectionTitle,
          ch.blockType,
          ch.content,
          vecBuf,
          vecDim,
          now
        );
        insertFts.run(
          chunkId,
          params.userId,
          documentId,
          versionId,
          ch.sectionTitle ?? '',
          ch.content
        );
      }
    });
  } catch (err) {
    // Clean up orphaned file if DB transaction failed
    if (fs.existsSync(versionDir)) {
      fs.rmSync(versionDir, { recursive: true, force: true });
    }
    throw err;
  }

  const versionRow = db
    .prepare('SELECT * FROM document_versions WHERE id = ?')
    .get(versionId) as Record<string, unknown>;
  const docRow = db
    .prepare('SELECT * FROM documents WHERE id = ?')
    .get(documentId) as Record<string, unknown>;

  const document: DocumentDTO = {
    id: String(docRow.id),
    title: String(docRow.title),
    normalizedName: String(docRow.normalized_name),
    activeVersionId: String(docRow.active_version_id),
    createdAt: String(docRow.created_at),
    updatedAt: String(docRow.updated_at),
    activeVersion: mapVersionRow(versionRow),
    versionCount: versionNumber,
  };

  return {
    document,
    replacedPreviousVersion: Boolean(existingDoc),
  };
}
