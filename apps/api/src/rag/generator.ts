import type { DatabaseSync } from 'node:sqlite';
import type { AnswerConfidence, CitationDTO } from '@doculens/shared';
import type { AppConfig } from '../config.js';
import { retrieveActiveChunks, type RetrievedChunk } from './retriever.js';

export interface GeneratedAnswer {
  content: string;
  citations: CitationDTO[];
  confidence: AnswerConfidence;
  abstained: boolean;
  providerUsed: string;
}

const ABSTENTION_MESSAGE =
  "I couldn't find enough reliable evidence in your active documents to answer that question. Try rephrasing, checking that the relevant document version is uploaded, or narrowing the scope to a specific file.";

function formatCitationSnippet(content: string): string {
  const trimmed = content.trim();
  if (trimmed.length <= 700) return trimmed;
  return `${trimmed.slice(0, 700)}...`;
}

function buildCitationList(chunks: RetrievedChunk[], citedNumbers: number[]): CitationDTO[] {
  const uniqueIndices = [...new Set(citedNumbers)].filter((n) => n >= 1 && n <= chunks.length);
  return uniqueIndices.map((idx) => {
    const ch = chunks[idx - 1]!;
    return {
      index: idx,
      chunkId: ch.chunkId,
      documentId: ch.documentId,
      documentTitle: ch.documentTitle,
      versionId: ch.versionId,
      versionNumber: ch.versionNumber,
      pageStart: ch.pageStart,
      pageEnd: ch.pageEnd,
      sectionTitle: ch.sectionTitle,
      blockType: ch.blockType,
      snippet: formatCitationSnippet(ch.content),
      score: Number(ch.score.toFixed(4)),
    };
  });
}

function isCatalogQuestion(query: string): boolean {
  return /^\s*(what (documents|files) do i have|list my (documents|files)|summarize (all )?my (documents|files)|what'?s in my library)/i.test(
    query.trim()
  );
}

function isOverviewOrIdentityQuestion(query: string): 'identity' | 'overview' | null {
  const q = query.trim();
  if (
    /^\s*(name|who|author|person|candidate)\s*[?.!]*$/i.test(q) ||
    /\b(name of (the )?(person|candidate|author|owner|applicant)|who is this|whose (resume|cv|document|file)|who wrote this)\b/i.test(
      q
    )
  ) {
    return 'identity';
  }
  if (
    /\b(summar(y|ize)|overview|what is this (doc|document|file|pdf|resume)|what'?s in this (doc|document|file)|about this (doc|document|file))\b/i.test(
      q
    )
  ) {
    return 'overview';
  }
  return null;
}

function answerOverviewOrIdentity(
  db: DatabaseSync,
  userId: string,
  scopedDocumentIds: string[],
  intent: 'identity' | 'overview'
): GeneratedAnswer | null {
  const hasScope = scopedDocumentIds.length > 0;
  const scopeClause = hasScope
    ? `AND d.id IN (${scopedDocumentIds.map(() => '?').join(', ')})`
    : '';
  const args = hasScope ? [userId, ...scopedDocumentIds] : [userId];

  const rows = db
    .prepare(
      `
      SELECT
        c.id AS chunk_id,
        c.document_id,
        d.title AS document_title,
        c.version_id,
        dv.version_number,
        dv.summary,
        dv.headings_json,
        c.page_start,
        c.page_end,
        c.section_title,
        c.block_type,
        c.content
      FROM documents d
      INNER JOIN document_versions dv ON dv.id = d.active_version_id
      INNER JOIN chunks c ON c.version_id = dv.id AND c.chunk_index = 0
      WHERE d.user_id = ? AND dv.is_active = 1 AND c.is_active = 1 ${scopeClause}
      ORDER BY d.updated_at DESC
      LIMIT 5
    `
    )
    .all(...args) as Array<{
    chunk_id: string;
    document_id: string;
    document_title: string;
    version_id: string;
    version_number: number;
    summary: string;
    headings_json: string;
    page_start: number;
    page_end: number;
    section_title: string | null;
    block_type: 'text' | 'table';
    content: string;
  }>;

  if (rows.length === 0) return null;

  const retrieved: RetrievedChunk[] = rows.map((r) => ({
    chunkId: r.chunk_id,
    documentId: r.document_id,
    documentTitle: r.document_title,
    versionId: r.version_id,
    versionNumber: r.version_number,
    pageStart: r.page_start,
    pageEnd: r.page_end,
    sectionTitle: r.section_title,
    blockType: r.block_type,
    content: r.content,
    score: 1.0,
    lexicalOverlap: 1.0,
  }));

  if (intent === 'identity') {
    const bullets = rows.map((r, i) => {
      const openingLines = r.content
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(' — ');
      return `- **${r.document_title}** (v${r.version_number}): ${openingLines} [${i + 1}]`;
    });
    return {
      content: `Based on the document title and opening header:\n\n${bullets.join('\n\n')}`,
      citations: buildCitationList(
        retrieved,
        retrieved.map((_, i) => i + 1)
      ),
      confidence: 'high',
      abstained: false,
      providerUsed: 'extractive-grounded',
    };
  }

  const bullets = rows.map((r, i) => {
    const headings = (JSON.parse(r.headings_json || '[]') as string[]).slice(0, 5);
    const headingNote = headings.length > 0 ? ` (Sections: ${headings.join(', ')})` : '';
    return `- **${r.document_title}** (v${r.version_number})${headingNote}: ${r.summary} [${i + 1}]`;
  });

  return {
    content: `Here is an overview of your active document(s):\n\n${bullets.join('\n\n')}`,
    citations: buildCitationList(
      retrieved,
      retrieved.map((_, i) => i + 1)
    ),
    confidence: 'high',
    abstained: false,
    providerUsed: 'extractive-grounded',
  };
}

function answerCatalogQuestion(
  db: DatabaseSync,
  userId: string,
  scopedDocumentIds: string[]
): GeneratedAnswer {
  const hasScope = scopedDocumentIds.length > 0;
  const scopeClause = hasScope
    ? `AND d.id IN (${scopedDocumentIds.map(() => '?').join(', ')})`
    : '';
  const args = hasScope ? [userId, ...scopedDocumentIds] : [userId];

  const rows = db
    .prepare(
      `
      SELECT d.id, d.title, dv.version_number, dv.page_count, dv.table_count, dv.summary
      FROM documents d
      INNER JOIN document_versions dv ON dv.id = d.active_version_id
      WHERE d.user_id = ? AND dv.is_active = 1 ${scopeClause}
      ORDER BY d.updated_at DESC
    `
    )
    .all(...args) as Array<{
    id: string;
    title: string;
    version_number: number;
    page_count: number;
    table_count: number;
    summary: string;
  }>;

  if (rows.length === 0) {
    return {
      content: 'You do not have any active documents uploaded yet. Upload a PDF, DOCX, CSV, or Markdown file to start asking questions.',
      citations: [],
      confidence: 'abstained',
      abstained: true,
      providerUsed: 'catalog',
    };
  }

  const lines = rows.map(
    (r, i) =>
      `${i + 1}. **${r.title}** (v${r.version_number} · ${r.page_count} page(s), ${r.table_count} table(s))\n   ${r.summary}`
  );

  return {
    content: `Here are the active documents in your private library:\n\n${lines.join('\n\n')}`,
    citations: [],
    confidence: 'high',
    abstained: false,
    providerUsed: 'catalog',
  };
}

/**
 * Deterministic extractive grounded synthesis when no external LLM API key is configured.
 * Selects the highest-overlap sentences / table rows from retrieved active chunks,
 * preserving Markdown tables and attaching exact [N] citations.
 */
function synthesizeExtractiveAnswer(
  chunks: RetrievedChunk[],
  matchTerms: string[]
): GeneratedAnswer {
  const selectedBlocks: Array<{ idx: number; text: string; overlapCount: number }> = [];

  for (let i = 0; i < Math.min(chunks.length, 4); i++) {
    const ch = chunks[i]!;
    const idx = i + 1;

    if (ch.blockType === 'table') {
      const lines = ch.content.split('\n').filter((l) => l.trim().length > 0);
      if (lines.length >= 3) {
        const header = lines.slice(0, 2);
        const body = lines.slice(2);
        const matchingRows = body.filter((row) => {
          const lower = row.toLowerCase();
          return matchTerms.some((t) => lower.includes(t));
        });
        const chosenRows = matchingRows.length > 0 ? matchingRows.slice(0, 8) : body.slice(0, 5);
        const tableSnippet = [...header, ...chosenRows].join('\n');
        selectedBlocks.push({
          idx,
          text: `From **${ch.documentTitle}** (v${ch.versionNumber}, p.${ch.pageStart}) [${idx}]:\n\n${tableSnippet}`,
          overlapCount: matchingRows.length + 1,
        });
        continue;
      }
    }

    const sentences = ch.content
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4);

    const scoredSentences = sentences
      .map((s) => {
        const lower = s.toLowerCase();
        const hits = matchTerms.filter((t) => lower.includes(t)).length;
        return { s, hits };
      })
      .filter((item) => item.hits > 0)
      .sort((a, b) => b.hits - a.hits);

    if (scoredSentences.length > 0) {
      const topExcerpt = scoredSentences
        .slice(0, 3)
        .map((item) => item.s)
        .join(' ');
      selectedBlocks.push({
        idx,
        text: `${topExcerpt} [${idx}]`,
        overlapCount: scoredSentences[0]!.hits,
      });
    } else if (ch.lexicalOverlap >= 0.3 && sentences.length > 0) {
      // Matched via section/document title — quote opening lines of the matched chunk
      selectedBlocks.push({
        idx,
        text: `${sentences.slice(0, 3).join(' ')} [${idx}]`,
        overlapCount: 1,
      });
    }
  }

  if (selectedBlocks.length === 0) {
    return {
      content: ABSTENTION_MESSAGE,
      citations: [],
      confidence: 'abstained',
      abstained: true,
      providerUsed: 'extractive-grounded',
    };
  }

  const citedIndices = selectedBlocks.map((b) => b.idx);
  const body = selectedBlocks.map((b) => `- ${b.text}`).join('\n\n');
  const confidence: AnswerConfidence =
    selectedBlocks[0]!.overlapCount >= 2 || chunks[0]!.lexicalOverlap >= 0.5 ? 'high' : 'medium';

  return {
    content: `Based on your uploaded documents:\n\n${body}`,
    citations: buildCitationList(chunks, citedIndices),
    confidence,
    abstained: false,
    providerUsed: 'extractive-grounded',
  };
}

function buildGroundedPrompt(
  query: string,
  chunks: RetrievedChunk[],
  history: Array<{ role: 'user' | 'assistant'; content: string }>
): { system: string; user: string } {
  const sourceBlocks = chunks
    .map((ch, idx) => {
      const pageLabel =
        ch.pageStart === ch.pageEnd ? `p.${ch.pageStart}` : `pp.${ch.pageStart}-${ch.pageEnd}`;
      const sectionLabel = ch.sectionTitle ? ` | Section: ${ch.sectionTitle}` : '';
      return `[S${idx + 1}] Document: "${ch.documentTitle}" (v${ch.versionNumber}, ${pageLabel}, ${ch.blockType}${sectionLabel})\n${ch.content}`;
    })
    .join('\n\n---\n\n');

  const recentHistory = history
    .slice(-4)
    .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 600)}`)
    .join('\n');

  const system = `You are DocuLens, a strictly grounded document Q&A assistant. Users make real decisions from your answers, so accuracy and verifiable provenance are paramount.

RULES:
1. Answer ONLY using facts explicitly present in the provided sources [S1]..[S${chunks.length}]. Never use outside knowledge, assumptions, or extrapolation.
2. Every factual statement, number, date, or table claim MUST include an inline citation like [S1] or [S1][S2].
3. If the provided sources do NOT contain enough information to answer the question, reply clearly starting with "INSUFFICIENT_EVIDENCE:" followed by a brief explanation of what is missing. Never guess.
4. If the sources answer only part of the question, state what IS supported with citations and explicitly state what is NOT present in the documents.
5. When presenting tabular data from a source, format it cleanly as a Markdown table and keep exact numbers/units.`;

  const user = `${recentHistory ? `Recent conversation:\n${recentHistory}\n\n` : ''}Sources:\n${sourceBlocks}\n\nQuestion: ${query}`;

  return { system, user };
}

async function callExternalLlm(
  system: string,
  user: string,
  config: AppConfig
): Promise<{ text: string; providerLabel: string } | null> {
  try {
    if (config.llmProvider === 'openai' && config.openaiApiKey) {
      const resp = await fetch(`${config.openaiBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.openaiApiKey}`,
        },
        body: JSON.stringify({
          model: config.openaiChatModel,
          temperature: 0.1,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content?.trim();
      return text ? { text, providerLabel: `openai:${config.openaiChatModel}` } : null;
    }

    if (config.llmProvider === 'gemini' && config.geminiApiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        config.geminiChatModel
      )}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: { temperature: 0.1 },
        }),
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const text = parts
        .filter((p) => !p.thought && typeof p.text === 'string')
        .map((p) => p.text)
        .join('')
        .trim();
      return text ? { text, providerLabel: `gemini:${config.geminiChatModel}` } : null;
    }
  } catch {
    return null;
  }
  return null;
}

export async function answerQuestionWithRag(
  db: DatabaseSync,
  config: AppConfig,
  params: {
    userId: string;
    query: string;
    scopedDocumentIds?: string[];
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  }
): Promise<GeneratedAnswer> {
  const scopeIds = params.scopedDocumentIds ?? [];

  if (isCatalogQuestion(params.query)) {
    return answerCatalogQuestion(db, params.userId, scopeIds);
  }

  // Check if user has any active documents at all
  const activeCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM document_versions WHERE user_id = ? AND is_active = 1`
    )
    .get(params.userId) as { cnt: number };

  if (!activeCountRow || activeCountRow.cnt === 0) {
    return {
      content:
        'You have no active documents uploaded yet. Upload a document first, and I will answer questions grounded strictly in its contents.',
      citations: [],
      confidence: 'abstained',
      abstained: true,
      providerUsed: 'none',
    };
  }

  const retrieval = await retrieveActiveChunks(db, config, {
    userId: params.userId,
    query: params.query,
    scopedDocumentIds: scopeIds,
    topK: 6,
  });

  if (!retrieval.sufficientEvidence || retrieval.chunks.length === 0) {
    // Handle high-level document identity/overview questions when no external LLM is configured
    const intent = isOverviewOrIdentityQuestion(params.query);
    if (intent) {
      const overviewAns = answerOverviewOrIdentity(db, params.userId, scopeIds, intent);
      if (overviewAns) return overviewAns;
    }

    return {
      content: ABSTENTION_MESSAGE,
      citations: [],
      confidence: 'abstained',
      abstained: true,
      providerUsed: config.llmProvider === 'extractive' ? 'extractive-grounded' : config.llmProvider,
    };
  }

  if (config.llmProvider !== 'extractive') {
    const { system, user } = buildGroundedPrompt(
      params.query,
      retrieval.chunks,
      params.history ?? []
    );
    const llmResult = await callExternalLlm(system, user, config);

    if (llmResult) {
      const rawText = llmResult.text;
      if (rawText.startsWith('INSUFFICIENT_EVIDENCE:')) {
        const explanation = rawText.replace(/^INSUFFICIENT_EVIDENCE:\s*/i, '').trim();
        return {
          content: explanation || ABSTENTION_MESSAGE,
          citations: [],
          confidence: 'abstained',
          abstained: true,
          providerUsed: llmResult.providerLabel,
        };
      }

      // Normalize [S1] -> [1] and collect verified cited chunk indices
      const citedNums: number[] = [];
      const normalizedContent = rawText.replace(/\[S(\d+)\]/g, (_match, numStr) => {
        const n = Number(numStr);
        if (n >= 1 && n <= retrieval.chunks.length) {
          citedNums.push(n);
          return `[${n}]`;
        }
        return '';
      });

      // Verify citations: if the LLM produced a factual answer with zero valid citations,
      // fall back to extractive grounded mode rather than returning uncited LLM claims!
      if (citedNums.length === 0) {
        return synthesizeExtractiveAnswer(retrieval.chunks, retrieval.expandedTerms);
      }

      const citations = buildCitationList(retrieval.chunks, citedNums);
      const confidence: AnswerConfidence =
        retrieval.chunks[0]!.lexicalOverlap >= 0.45 ? 'high' : 'medium';

      return {
        content: normalizedContent,
        citations,
        confidence,
        abstained: false,
        providerUsed: llmResult.providerLabel,
      };
    }
  }

  return synthesizeExtractiveAnswer(retrieval.chunks, retrieval.expandedTerms);
}
