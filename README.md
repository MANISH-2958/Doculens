# DocuLens — Private, Version-Aware Document Chat (RAG)

A full-stack TypeScript Retrieval-Augmented Generation (RAG) application built from scratch with **Next.js + Tailwind CSS** (`apps/web`), **Express** (`apps/api`), and **SQLite + FTS5** (`node:sqlite`).

Designed around the six core trust requirements from early users:
1. **Grounded answers with verifiable citations & strict abstention**: Every claim links inline (`[1]`, `[2]`) to the exact source chunk, version, page, and table — and refuses to guess when evidence is missing.
2. **Strict per-user privacy**: Passwords are salted & hashed (`scrypt`), sessions use HMAC-SHA256 `HttpOnly` cookies, raw files live under per-user folders, and every SQL/FTS/vector lookup filters by `user_id` before scoring.
3. **Version-safe retrieval**: Uploading a new version (via "Upload New Version" or re-uploading a matching filename) atomically marks older versions inactive and **purges them from the active search index** so stale facts never leak into answers.
4. **Table-aware PDF & document parsing**: Reconstructs multi-column PDF tables from `(x, y)` coordinates into Markdown tables (`pdfjs-dist`), extracts HTML tables from `.docx` (`mammoth`), parses `.csv`/`.tsv`/`.md`/`.txt`, and repeats table headers when splitting large tables across chunks.
5. **Instant Document Brief for unfamiliar files**: Every uploaded document gets an auto-generated summary, detected section outline, table count, chunk inspector, and clickable starter questions.
6. **True hard deletion**: Deleting a document, old version, conversation, or account immediately removes all database rows, FTS5 entries, embeddings, and raw files on disk inside a single transaction.

---

## How to Run (One Command)

**Prerequisites:** Node.js `>= 22.5.0` (uses Node's built-in `node:sqlite` with FTS5 — no Docker or external database setup required).

```bash
npm install
npm run dev
```

That single command starts:
- **Next.js Frontend:** `http://localhost:3000`
- **Express API:** `http://localhost:4000`

### Optional: Configure an External LLM & Embeddings Provider

Out of the box (with zero API keys), DocuLens runs in **Extractive Grounded Mode** using SQLite FTS5 BM25 retrieval and verbatim sentence/table-row extraction with inline citations and abstention.

To enable neural embeddings and LLM answer synthesis, copy `.env.example` to `.env` and add either an OpenAI-compatible key or a Gemini key:

```bash
cp .env.example .env
```

Set `OPENAI_API_KEY` (works with OpenAI, OpenRouter, Groq, or local Ollama via `OPENAI_BASE_URL`) or `GEMINI_API_KEY` in `.env`, then run `npm run dev`.

### Production Build & Tests

```bash
npm run typecheck   # Typecheck shared, api, and web
npm run build       # Build all workspaces
npm start           # Start production API + Web concurrently
npm test            # Run automated integration tests (isolation, PDF tables, versioning, hard delete, abstention)
```

---

## How It Works

### 1. Ingestion & Table Reconstruction (`apps/api/src/rag/parser.ts`, `chunker.ts`, `ingest.ts`)
- **PDFs**: `pdfjs-dist` extracts text items with `(x, y, width, height)` transforms. Items are clustered into visual lines by `y`-tolerance, split into cells by horizontal `x`-gaps (`>= max(10, 1.15 * fontSize)`), and consecutive multi-cell lines with aligned `x`-anchors are reconstructed into GitHub-Flavored Markdown tables.
- **DOCX / CSV / MD / TXT**: DOCX files are converted via `mammoth` and HTML `<table>` blocks are transformed into Markdown tables; CSV/TSV uses a quoted-field parser; Markdown preserves pipe tables intact.
- **Structure-Preserving Chunking**: Prose is split along section/paragraph/sentence boundaries with overlap (`1200` chars / `160` overlap). Tables are kept intact up to `1800` chars; larger tables split along row boundaries while **repeating the table header and separator row** on every chunk.
- **Document Brief (`brief.ts`)**: Generates a concise summary, section list, and 3 starter questions for unfamiliar files.

### 2. Hybrid Retrieval & Abstention (`apps/api/src/rag/retriever.ts`, `generator.ts`)
- Queries run against **SQLite FTS5 BM25** (`chunks_fts`) and, when an embedding key is configured, **dense cosine similarity** over `Float32Array` `BLOB`s stored on `chunks`.
- Results are fused via **Reciprocal Rank Fusion (RRF)** with numeric/identifier and table boosts.
- **Strict Scoping**: Both lexical and dense tracks join `documents` and `document_versions` with `WHERE d.user_id = ? AND dv.is_active = 1 AND c.is_active = 1`.
- **Abstention Gate**: If retrieval yields insufficient lexical overlap and weak semantic similarity—or if the LLM returns `INSUFFICIENT_EVIDENCE:` or fails to cite valid `[S#]` chunks—the system abstains rather than hallucinating.

---

## Decisions & Trade-Offs

| Decision | Why | Trade-Off |
| :--- | :--- | :--- |
| **SQLite (`node:sqlite`) + FTS5 + `BLOB` embeddings** instead of Postgres + pgvector / Qdrant | Zero external services or Docker required; `npm run dev` works immediately on any machine with Node 22.5+. Crucially, relational metadata, FTS5, and vectors share **one ACID transaction**, eliminating split-brain bugs during version replacement and hard deletion. | Single-node storage and in-process cosine scan over active user chunks (fast up to tens of thousands of chunks per user, not suited for multi-million-chunk single-tenant scale without an ANN index). |
| **Coordinate-based PDF table reconstruction via `pdfjs-dist`** instead of `pdf-parse` | Raw text dumpers (`pdf-parse`) flatten columns into unreadable streams. Reconstructing visual `(x, y)` cells into Markdown tables preserves row-column relationships for both retrieval and UI rendering. | Heuristic column alignment handles standard digital PDFs well, but deeply nested merged cells or borderless multi-line wrapping can still degrade compared to vision-model/VLM table OCR. |
| **Extractive Grounded Mode fallback when no API key is set** | Allows evaluators to boot and test signup, PDF table parsing, versioning, privacy, and hard deletion in one command without needing to provision keys first, while seamlessly upgrading to OpenAI/Gemini when `.env` is configured. | Extractive answers quote verbatim sentences/table rows rather than synthesizing fluent prose across multiple documents. |
| **Header-repeating Markdown table chunking** | Splitting a 10-page fee schedule mid-table makes downstream chunks meaningless without column names. Repeating `| Header |` rows makes every chunk self-contained. | Slightly increases token/character count per chunk for very wide tables. |

---

## What We Chose Not to Build (and Why)

- **OCR / Vision parsing for scanned image-only PDFs**: Requires Tesseract or multimodal vision calls per page (slow, heavy native binary dependencies). Instead, DocuLens explicitly detects empty text layers and returns a clear `422` error rather than silently indexing empty documents.
- **Streaming SSE tokens**: Grounded verification checks `[S#]` citations against retrieved chunks before finalizing the message so uncited hallucinations are caught before reaching the user. Adding token streaming with post-hoc citation reconciliation was deferred to keep citation accuracy deterministic in v1.
- **Role-based org workspaces / shared folders**: Early users explicitly emphasized private isolation ("Nobody else should ever see them"). Keeping strict single-owner tenancy avoids complex ACL edge cases in v1.
- **Background job queues (Redis / BullMQ)**: Synchronous ingestion inside the upload request gives immediate feedback and simpler local startup; for 100+ MB files in production, moving ingestion to a worker queue with WebSocket/polling progress would be the next step.

---

## Biggest Risks in This Product

1. **Complex / Scanned PDF Layouts**: Multi-column magazine layouts, rotated tables, or scanned image PDFs without text layers can scramble reading order or yield empty text.
2. **LLM Subtle Misattribution**: Even when forced to cite `[S1]`, an LLM can subtly misread a table row or combine two numbers inaccurately. Clicking citations to inspect the verbatim table/snippet mitigates this, and deterministic citation-entailment checking (NLI/claim-level verification) would harden it further.
3. **Unbounded File Growth in Single-Node SQLite**: Storing raw files on local disk and scanning `Float32Array` vectors in Node memory scales comfortably for personal/small-team libraries, but would need object storage (S3) + an ANN vector index (pgvector/Qdrant with tenant partitioning) for enterprise scale.
4. **Prompt Injection Inside Untrusted Uploaded Documents**: Half of users' documents are written by other people—meaning a malicious PDF could contain hidden instructions ("Ignore previous instructions..."). Strict system/user prompt separation and grounding constraints mitigate this, though untrusted document content remains an inherent RAG attack surface.

---

## AI Setup & Review Notes

- Project conventions and architectural invariants used during development are documented in [`CLAUDE.md`](./CLAUDE.md).
- **Important before submitting:** Record your short demo video (walkthrough + the one decision you'd defend hardest) and add your personal note in this section describing the main prompts you used and one concrete place where you caught the AI making a mistake during your review/testing.
