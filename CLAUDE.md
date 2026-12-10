# CLAUDE.md — Engineering Rules & Architecture Invariants

## Project Overview
DocuLens is a private, version-aware, table-aware RAG workspace built with TypeScript across a Next.js + Tailwind CSS frontend (`apps/web`), an Express backend (`apps/api`), and shared DTOs (`packages/shared`).

## Non-Negotiable Invariants
1. **Strict Tenant Isolation**: Every query against `documents`, `document_versions`, `chunks`, `chunks_fts`, `conversations`, and `messages` MUST filter by `user_id` derived from the verified session (`req.user.id`), never from request parameters. Return `404` rather than `403` when a resource does not belong to the authenticated user.
2. **Active-Version-Only Retrieval**: Superseded versions (`is_active = 0`) MUST NEVER appear in retrieval or citations. On version replacement, physically delete the prior version's entries from `chunks_fts` inside the same SQLite `BEGIN IMMEDIATE` transaction that indexes the new version.
3. **Hard Deletion**: `DELETE /api/documents/:id` and `DELETE /api/auth/account` must immediately purge DB rows (`chunks_fts`, `chunks`, `document_versions`, `documents`) and remove physical uploaded files from `data/uploads/` on disk. No soft-delete tombstones in the search index.
4. **Table Integrity**: PDFs are parsed using `pdfjs-dist` item `(x, y)` coordinates to reconstruct multi-column tables as Markdown tables (`| col | ... |`). When splitting large tables across chunks, always repeat the Markdown header + separator row at the top of every continuation chunk.
5. **Grounded Answers & Abstention**: Never fabricate answers or allow uncited LLM claims. If retrieval confidence/lexical overlap fails the abstention threshold or an LLM fails to cite valid `[S#]` sources, abstain clearly instead of guessing.
6. **No Secrets in Git**: Never commit `.env`, `data/`, or API keys.

## Commands
- `npm install` — install workspace dependencies
- `npm run dev` — start Express API (`:4000`) and Next.js Web (`:3000`) in one command
- `npm run typecheck` — typecheck `shared`, `api`, and `web`
- `npm run build` — compile all workspaces
- `npm test` — run automated integration tests (`apps/api/tests/rag.test.ts`)
