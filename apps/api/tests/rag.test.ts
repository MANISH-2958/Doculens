import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import { openDatabase } from '../src/db/schema.js';
import { chunkParsedBlocks } from '../src/rag/chunker.js';

/**
 * Generates a valid single-page PDF 1.4 binary containing positioned text commands
 * so pdfjs-dist parses real (x, y) coordinates and triggers table reconstruction.
 */
function buildPositionedTablePdf(rows: Array<Array<{ x: number; text: string }>>, title: string): Buffer {
  const ops: string[] = ['BT', '/F1 14 Tf', `50 760 Td (${title}) Tj`, 'ET'];

  let y = 710;
  for (const row of rows) {
    for (const cell of row) {
      const escaped = cell.text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
      ops.push('BT', '/F1 10 Tf', `1 0 0 1 ${cell.x} ${y} Tm (${escaped}) Tj`, 'ET');
    }
    y -= 18;
  }

  const streamBody = ops.join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamBody, 'utf8')} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]!).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

describe('DocuLens End-to-End RAG & Security Suite', () => {
  let tmpDir = '';
  let server: Server;
  let baseUrl = '';
  let db: ReturnType<typeof openDatabase>;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doculens-test-'));
    const uploadsDir = path.join(tmpDir, 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });

    const config: AppConfig = {
      apiPort: 0,
      corsOrigin: 'http://localhost:3000',
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'test.sqlite'),
      uploadsDir,
      sessionSecret: 'test-session-secret-0123456789abcdef',
      llmProvider: 'extractive',
      openaiApiKey: '',
      openaiBaseUrl: 'https://api.openai.com/v1',
      openaiChatModel: 'gpt-4o-mini',
      openaiEmbedModel: 'text-embedding-3-small',
      geminiApiKey: '',
      geminiChatModel: 'gemini-2.5-flash',
      geminiEmbedModel: 'text-embedding-004',
      maxUploadBytes: 10 * 1024 * 1024,
    };

    db = openDatabase(config.dbPath);
    const app = createApp(db, config);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function signupUser(email: string, name: string) {
    const res = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name, password: 'Password123!' }),
    });
    assert.equal(res.status, 201);
    const data = (await res.json()) as { user: { id: string }; token: string };
    return data;
  }

  async function uploadFile(token: string, filename: string, content: Buffer | string, mime = 'text/markdown') {
    const form = new FormData();
    const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    form.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), filename);
    const res = await fetch(`${baseUrl}/api/documents`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    return { status: res.status, data: (await res.json()) as Record<string, any> };
  }

  async function askQuestion(token: string, question: string, scopedDocumentIds?: string[]) {
    const convoRes = await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ scopedDocumentIds }),
    });
    assert.equal(convoRes.status, 201);
    const { conversation } = (await convoRes.json()) as { conversation: { id: string } };

    const msgRes = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ content: question, scopedDocumentIds }),
    });
    assert.equal(msgRes.status, 201);
    return (await msgRes.json()) as { assistantMessage: Record<string, any> };
  }

  it('enforces strict tenant isolation across documents, citations, and chat', async () => {
    const alice = await signupUser('alice@example.com', 'Alice');
    const bob = await signupUser('bob@example.com', 'Bob');

    const upload = await uploadFile(
      alice.token,
      'acquisition_plan.md',
      '# Confidential Acquisition\n\nProject Helios buyout price is $42,500,000 payable in Q4.'
    );
    assert.equal(upload.status, 201);
    const aliceDocId = upload.data.document.id as string;

    // Bob cannot inspect Alice's document
    const forbiddenInspect = await fetch(`${baseUrl}/api/documents/${aliceDocId}`, {
      headers: { Authorization: `Bearer ${bob.token}` },
    });
    assert.equal(forbiddenInspect.status, 404);

    // Bob's chat cannot retrieve Alice's document even if he tries passing her documentId in scope
    const bobAnswer = await askQuestion(
      bob.token,
      'What is the Project Helios buyout price?',
      [aliceDocId]
    );
    assert.equal(bobAnswer.assistantMessage.abstained, true);
    assert.equal(bobAnswer.assistantMessage.citations.length, 0);
    assert.ok(!String(bobAnswer.assistantMessage.content).includes('42,500,000'));
  });

  it('extracts multi-column tables from PDFs and preserves headers when chunking large tables', async () => {
    const user = await signupUser('tables@example.com', 'Table Tester');

    const pdfBuf = buildPositionedTablePdf(
      [
        [
          { x: 50, text: 'Plan Tier' },
          { x: 220, text: 'Monthly Fee' },
          { x: 380, text: 'SLA Uptime' },
        ],
        [
          { x: 50, text: 'Starter' },
          { x: 220, text: '$49' },
          { x: 380, text: '99.5%' },
        ],
        [
          { x: 50, text: 'Enterprise' },
          { x: 220, text: '$499' },
          { x: 380, text: '99.99%' },
        ],
      ],
      'Pricing Schedule'
    );

    const upload = await uploadFile(user.token, 'pricing.pdf', pdfBuf, 'application/pdf');
    assert.equal(upload.status, 201);
    assert.ok(upload.data.document.activeVersion.tableCount >= 1);

    const detailRes = await fetch(`${baseUrl}/api/documents/${upload.data.document.id}`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    const detail = (await detailRes.json()) as { document: { chunks: Array<Record<string, any>> } };
    const tableChunk = detail.document.chunks.find((c) => c.blockType === 'table');
    assert.ok(tableChunk, 'Expected a reconstructed Markdown table chunk');
    assert.ok(String(tableChunk.content).includes('| Plan Tier | Monthly Fee | SLA Uptime |'));

    const answer = await askQuestion(user.token, 'What is the Monthly Fee and SLA Uptime for Enterprise?');
    assert.equal(answer.assistantMessage.abstained, false);
    assert.ok(String(answer.assistantMessage.content).includes('$499'));
    assert.ok(String(answer.assistantMessage.content).includes('99.99%'));
    assert.equal(answer.assistantMessage.citations[0].blockType, 'table');

    // Verify large table splitting repeats header row on every chunk
    const hugeRows = Array.from({ length: 80 }, (_, idx) => `| Item-${idx} | $${idx * 10} | Region-${idx % 3} |`);
    const hugeTable = ['| Item | Cost | Region |', '| --- | --- | --- |', ...hugeRows].join('\n');
    const splitChunks = chunkParsedBlocks([
      { pageNumber: 1, sectionTitle: 'Inventory', blockType: 'table', content: hugeTable },
    ]);
    assert.ok(splitChunks.length > 1);
    for (const ch of splitChunks) {
      assert.ok(ch.content.startsWith('| Item | Cost | Region |\n| --- | --- | --- |'));
    }
  });

  it('supersedes older versions cleanly so stale facts never appear in answers, and hard-deletes on removal', async () => {
    const user = await signupUser('versions@example.com', 'Version Tester');

    // Upload v1
    const v1 = await uploadFile(
      user.token,
      'refund_policy.md',
      '# Refund Policy\n\nCustomers receive a full refund within 14 calendar days of purchase.'
    );
    assert.equal(v1.status, 201);
    assert.equal(v1.data.document.activeVersion.versionNumber, 1);

    const ansV1 = await askQuestion(user.token, 'How many calendar days is the refund policy?');
    assert.equal(ansV1.assistantMessage.abstained, false);
    assert.ok(String(ansV1.assistantMessage.content).includes('14 calendar days'));
    assert.equal(ansV1.assistantMessage.citations[0].versionNumber, 1);

    // Upload v2 with same filename -> auto-supersedes v1
    const v2 = await uploadFile(
      user.token,
      'refund_policy.md',
      '# Refund Policy\n\nCustomers receive a full refund within 60 calendar days of purchase.'
    );
    assert.equal(v2.status, 201);
    assert.equal(v2.data.replacedPreviousVersion, true);
    assert.equal(v2.data.document.id, v1.data.document.id);
    assert.equal(v2.data.document.activeVersion.versionNumber, 2);

    const ansV2 = await askQuestion(user.token, 'How many calendar days is the refund policy?');
    assert.equal(ansV2.assistantMessage.abstained, false);
    assert.ok(String(ansV2.assistantMessage.content).includes('60 calendar days'));
    assert.ok(!String(ansV2.assistantMessage.content).includes('14 calendar days'));
    assert.equal(ansV2.assistantMessage.citations[0].versionNumber, 2);

    // Confirm FTS index has zero active entries for superseded v1
    const v1FtsCount = db
      .prepare('SELECT COUNT(*) AS cnt FROM chunks_fts WHERE version_id = ?')
      .get(v1.data.document.activeVersion.id) as { cnt: number };
    assert.equal(v1FtsCount.cnt, 0);

    // Hard delete the document -> files on disk, DB rows, and FTS must all be gone
    const docId = v2.data.document.id as string;
    const versionPaths = db
      .prepare('SELECT storage_path FROM document_versions WHERE document_id = ?')
      .all(docId) as Array<{ storage_path: string }>;
    assert.equal(versionPaths.length, 2);
    for (const vp of versionPaths) {
      assert.ok(fs.existsSync(vp.storage_path));
    }

    const delRes = await fetch(`${baseUrl}/api/documents/${docId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.equal(delRes.status, 200);

    for (const vp of versionPaths) {
      assert.equal(fs.existsSync(vp.storage_path), false);
    }
    const remainingChunks = db
      .prepare('SELECT COUNT(*) AS cnt FROM chunks WHERE document_id = ?')
      .get(docId) as { cnt: number };
    const remainingFts = db
      .prepare('SELECT COUNT(*) AS cnt FROM chunks_fts WHERE document_id = ?')
      .get(docId) as { cnt: number };
    assert.equal(remainingChunks.cnt, 0);
    assert.equal(remainingFts.cnt, 0);

    // Asking after delete must abstain
    const ansAfterDel = await askQuestion(user.token, 'How many calendar days is the refund policy?');
    assert.equal(ansAfterDel.assistantMessage.abstained, true);
    assert.equal(ansAfterDel.assistantMessage.citations.length, 0);
  });

  it('abstains cleanly when asked about facts absent from uploaded documents and populates Document Brief', async () => {
    const user = await signupUser('abstain@example.com', 'Abstain Tester');

    const upload = await uploadFile(
      user.token,
      'office_manual.md',
      '# Office Hours\n\nOur headquarters is open Monday through Friday from 9:00 AM to 5:00 PM EST.\n\n## Support Escalation\n\nCritical outages are routed to the on-call SRE rotation.'
    );
    assert.equal(upload.status, 201);
    const active = upload.data.document.activeVersion;
    assert.ok(active.summary.length > 15);
    assert.ok(active.headings.includes('Office Hours'));
    assert.ok(active.suggestedQuestions.length > 0);

    const unrelated = await askQuestion(
      user.token,
      'What is the orbital velocity of Mars around the Sun?'
    );
    assert.equal(unrelated.assistantMessage.abstained, true);
    assert.equal(unrelated.assistantMessage.citations.length, 0);
  });

  it('answers header/identity, overview, and synonym queries in extractive mode without false abstention', async () => {
    const user = await signupUser('resume@example.com', 'Resume Tester');

    const upload = await uploadFile(
      user.token,
      'JANE_DOE_RESUME.md',
      '# JANE DOE\n\nSenior Backend Engineer\nEmail: jane@example.com | Phone: +1-555-0100\n\n## Experience\n\nBuilt distributed TypeScript services.'
    );
    assert.equal(upload.status, 201);

    const nameAns = await askQuestion(user.token, 'name of person here');
    assert.equal(nameAns.assistantMessage.abstained, false);
    assert.ok(String(nameAns.assistantMessage.content).includes('JANE DOE'));
    assert.ok(nameAns.assistantMessage.citations.length >= 1);

    const contactAns = await askQuestion(user.token, 'contact details');
    assert.equal(contactAns.assistantMessage.abstained, false);
    assert.ok(String(contactAns.assistantMessage.content).includes('jane@example.com'));

    const summaryAns = await askQuestion(user.token, 'summarize this document');
    assert.equal(summaryAns.assistantMessage.abstained, false);
    assert.ok(summaryAns.assistantMessage.citations.length >= 1);
  });
});
