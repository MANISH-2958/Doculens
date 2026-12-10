import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import { bufferToVector, cosineSimilarity, embedTexts } from './embeddings.js';

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNumber: number;
  pageStart: number;
  pageEnd: number;
  sectionTitle: string | null;
  blockType: 'text' | 'table';
  content: string;
  score: number;
  lexicalOverlap: number;
}

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  sufficientEvidence: boolean;
  queryTerms: string[];
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'by', 'can', 'could', 'did', 'do', 'does',
  'for', 'from', 'had', 'has', 'have', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'may',
  'me', 'my', 'no', 'not', 'of', 'on', 'or', 'our', 'out', 'please', 'shall', 'should', 'so',
  'some', 'such', 'tell', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these',
  'they', 'this', 'those', 'to', 'up', 'us', 'was', 'we', 'were', 'what', 'when', 'where',
  'which', 'who', 'why', 'will', 'with', 'would', 'you', 'your', 'about', 'according', 'document',
  'documents', 'file', 'files', 'page', 'section', 'table', 'list', 'show', 'explain', 'give',
]);

export function extractQueryTerms(query: string): string[] {
  const tokens = query
    .toLowerCase()
    .replace(/[^\p{L}\p{N}._-]+/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[._-]+|[._-]+$/g, ''))
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  return [...new Set(tokens)];
}

function buildFtsQueries(terms: string[]): { strictQuery: string | null; relaxedQuery: string | null } {
  const safeTerms = terms
    .map((t) => t.replace(/"/g, '').trim())
    .filter((t) => t.length >= 2)
    .slice(0, 12);

  if (safeTerms.length === 0) {
    return { strictQuery: null, relaxedQuery: null };
  }

  const quoted = safeTerms.map((t) => `"${t}"`);
  const strictQuery = quoted.length >= 2 ? quoted.slice(0, 6).join(' AND ') : quoted[0]!;
  const relaxedQuery = quoted.join(' OR ');
  return { strictQuery, relaxedQuery };
}

function computeLexicalOverlap(queryTerms: string[], content: string, sectionTitle: string | null): number {
  if (queryTerms.length === 0) return 0;
  const hay = `${sectionTitle ?? ''} ${content}`.toLowerCase();
  let matched = 0;
  for (const term of queryTerms) {
    if (hay.includes(term)) matched++;
  }
  return matched / queryTerms.length;
}

interface ActiveChunkRow {
  chunk_id: string;
  document_id: string;
  document_title: string;
  version_id: string;
  version_number: number;
  page_start: number;
  page_end: number;
  section_title: string | null;
  block_type: 'text' | 'table';
  content: string;
  embedding: Uint8Array | null;
  embedding_dim: number;
}

export async function retrieveActiveChunks(
  db: DatabaseSync,
  config: AppConfig,
  params: {
    userId: string;
    query: string;
    scopedDocumentIds?: string[];
    topK?: number;
  }
): Promise<RetrievalResult> {
  const topK = params.topK ?? 6;
  const queryTerms = extractQueryTerms(params.query);
  const { strictQuery, relaxedQuery } = buildFtsQueries(queryTerms);

  const scopeIds = (params.scopedDocumentIds ?? []).filter(Boolean);
  const hasScope = scopeIds.length > 0;
  const scopePlaceholders = hasScope ? scopeIds.map(() => '?').join(', ') : '';
  const scopeClause = hasScope ? `AND d.id IN (${scopePlaceholders})` : '';

  const candidateMap = new Map<
    string,
    {
      row: ActiveChunkRow;
      rrfScore: number;
      bm25Rank?: number;
      vectorRank?: number;
      cosine?: number;
    }
  >();

  // 1. Lexical FTS5 BM25 retrieval (strict AND first, then relaxed OR)
  // Always joins documents + document_versions with strict user_id and is_active = 1
  const runFts = (ftsExpr: string, weight: number) => {
    const sql = `
      SELECT
        c.id AS chunk_id,
        c.document_id,
        d.title AS document_title,
        c.version_id,
        dv.version_number,
        c.page_start,
        c.page_end,
        c.section_title,
        c.block_type,
        c.content,
        c.embedding,
        c.embedding_dim,
        bm25(chunks_fts, 1.5, 1.0) AS rank_score
      FROM chunks_fts
      INNER JOIN chunks c ON c.id = chunks_fts.chunk_id
      INNER JOIN document_versions dv ON dv.id = c.version_id
      INNER JOIN documents d ON d.id = c.document_id
      WHERE chunks_fts MATCH ?
        AND d.user_id = ?
        AND dv.is_active = 1
        AND c.is_active = 1
        ${scopeClause}
      ORDER BY rank_score ASC
      LIMIT 24
    `;
    const args = hasScope
      ? [ftsExpr, params.userId, ...scopeIds]
      : [ftsExpr, params.userId];
    const rows = db.prepare(sql).all(...args) as unknown as Array<
      ActiveChunkRow & { rank_score: number }
    >;

    rows.forEach((row, idx) => {
      const existing = candidateMap.get(row.chunk_id);
      const rrf = weight / (60 + idx + 1);
      if (existing) {
        existing.rrfScore += rrf;
        existing.bm25Rank = Math.min(existing.bm25Rank ?? idx, idx);
      } else {
        candidateMap.set(row.chunk_id, {
          row,
          rrfScore: rrf,
          bm25Rank: idx,
        });
      }
    });
  };

  if (strictQuery) {
    try {
      runFts(strictQuery, 1.25);
    } catch {
      // Ignore malformed FTS syntax edge cases and rely on relaxed / fallback
    }
  }
  if (relaxedQuery) {
    try {
      runFts(relaxedQuery, 1.0);
    } catch {
      // Ignore malformed FTS syntax edge cases
    }
  }

  // 2. Dense semantic vector retrieval over tenant's active chunks (when external embeddings are enabled)
  const queryVecResult = await embedTexts([params.query], config);
  const queryVec = queryVecResult?.[0] ? new Float32Array(queryVecResult[0]) : null;

  if (queryVec && queryVec.length > 0) {
    const activeSql = `
      SELECT
        c.id AS chunk_id,
        c.document_id,
        d.title AS document_title,
        c.version_id,
        dv.version_number,
        c.page_start,
        c.page_end,
        c.section_title,
        c.block_type,
        c.content,
        c.embedding,
        c.embedding_dim
      FROM chunks c
      INNER JOIN document_versions dv ON dv.id = c.version_id
      INNER JOIN documents d ON d.id = c.document_id
      WHERE d.user_id = ?
        AND dv.is_active = 1
        AND c.is_active = 1
        AND c.embedding IS NOT NULL
        AND c.embedding_dim = ?
        ${scopeClause}
    `;
    const activeArgs = hasScope
      ? [params.userId, queryVec.length, ...scopeIds]
      : [params.userId, queryVec.length];
    const allActiveRows = db.prepare(activeSql).all(...activeArgs) as unknown as ActiveChunkRow[];

    const scoredVec = allActiveRows
      .map((row) => {
        const vec = bufferToVector(row.embedding!);
        return { row, cos: cosineSimilarity(queryVec, vec) };
      })
      .sort((a, b) => b.cos - a.cos)
      .slice(0, 24);

    scoredVec.forEach((item, idx) => {
      const existing = candidateMap.get(item.row.chunk_id);
      const rrf = 1.15 / (60 + idx + 1);
      if (existing) {
        existing.rrfScore += rrf;
        existing.vectorRank = idx;
        existing.cosine = item.cos;
      } else {
        candidateMap.set(item.row.chunk_id, {
          row: item.row,
          rrfScore: rrf,
          vectorRank: idx,
          cosine: item.cos,
        });
      }
    });
  }

  // 3. Score, boost exact phrase/numeric/table matches, and filter
  const ranked: RetrievedChunk[] = [];
  const lowerQuery = params.query.toLowerCase();
  const numericTokens = lowerQuery.match(/\$?\d[\d.,%-]*/g) ?? [];

  for (const item of candidateMap.values()) {
    const overlap = computeLexicalOverlap(queryTerms, item.row.content, item.row.section_title);
    let boost = 0;

    // Boost exact numeric/identifier matches (critical for contracts & tables)
    const lowerContent = item.row.content.toLowerCase();
    for (const num of numericTokens) {
      if (lowerContent.includes(num)) boost += 0.015;
    }

    // Slight boost if query asks about tabular/pricing/schedule data and chunk is a table
    if (
      item.row.block_type === 'table' &&
      /\b(table|rate|price|cost|fee|tier|schedule|plan|amount|row|column|total|limit|salary|quarter)\b/i.test(
        params.query
      )
    ) {
      boost += 0.008;
    }

    // Combine RRF + overlap + cosine signal
    const combinedScore =
      item.rrfScore + overlap * 0.03 + (item.cosine ? Math.max(0, item.cosine) * 0.025 : 0) + boost;

    ranked.push({
      chunkId: item.row.chunk_id,
      documentId: item.row.document_id,
      documentTitle: item.row.document_title,
      versionId: item.row.version_id,
      versionNumber: item.row.version_number,
      pageStart: item.row.page_start,
      pageEnd: item.row.page_end,
      sectionTitle: item.row.section_title,
      blockType: item.row.block_type,
      content: item.row.content,
      score: combinedScore,
      lexicalOverlap: overlap,
    });
  }

  ranked.sort((a, b) => b.score - a.score);
  const topChunks = ranked.slice(0, topK);

  // Abstention gate:
  // If we retrieved nothing, OR top lexical overlap is 0 and vector cosine is weak (< 0.36),
  // we do not have sufficient evidence to answer safely.
  const best = topChunks[0];
  const bestCosine = best ? candidateMap.get(best.chunkId)?.cosine ?? 0 : 0;
  const sufficientEvidence = Boolean(
    best &&
      (best.lexicalOverlap >= (queryTerms.length <= 2 ? 0.5 : 0.25) ||
        bestCosine >= 0.42 ||
        (queryTerms.length === 0 && topChunks.length > 0))
  );

  return {
    chunks: topChunks,
    sufficientEvidence,
    queryTerms,
  };
}
