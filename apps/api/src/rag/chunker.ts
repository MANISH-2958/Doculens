import type { ParsedBlock } from './parser.js';

export interface ChunkDraft {
  chunkIndex: number;
  pageStart: number;
  pageEnd: number;
  sectionTitle: string | null;
  blockType: 'text' | 'table';
  content: string;
}

const MAX_TEXT_CHARS = 1200;
const TEXT_OVERLAP_CHARS = 160;
const MAX_TABLE_CHARS = 1800;

function splitLargeParagraph(text: string, maxChars: number, overlap: number): string[] {
  if (text.length <= maxChars) return [text];

  const sentences = text.split(/(?<=[.!?])\s+/);
  const parts: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current.trim()) {
        parts.push(current.trim());
        current = '';
      }
      // Hard wrap extreme unbroken lines safely
      for (let start = 0; start < sentence.length; start += maxChars - overlap) {
        parts.push(sentence.slice(start, start + maxChars).trim());
      }
      continue;
    }

    if (current.length + sentence.length + 1 > maxChars && current.trim()) {
      parts.push(current.trim());
      const tail = current.slice(-overlap).trim();
      current = tail ? `${tail} ${sentence}` : sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }

  if (current.trim()) {
    parts.push(current.trim());
  }
  return parts;
}

/**
 * Splits large Markdown tables along row boundaries while repeating the header + separator
 * on every chunk so column meaning is never lost mid-table.
 */
function splitTablePreservingHeader(tableContent: string): string[] {
  if (tableContent.length <= MAX_TABLE_CHARS) return [tableContent];

  const lines = tableContent.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length <= 3) return [tableContent];

  const headerLine = lines[0]!;
  const sepLine = lines[1]!;
  const headerBlock = `${headerLine}\n${sepLine}`;
  const bodyRows = lines.slice(2);

  const chunks: string[] = [];
  let currentRows: string[] = [];
  let currentLen = headerBlock.length;

  for (const row of bodyRows) {
    if (currentRows.length > 0 && currentLen + row.length + 1 > MAX_TABLE_CHARS) {
      chunks.push(`${headerBlock}\n${currentRows.join('\n')}`);
      currentRows = [row];
      currentLen = headerBlock.length + row.length + 1;
    } else {
      currentRows.push(row);
      currentLen += row.length + 1;
    }
  }

  if (currentRows.length > 0) {
    chunks.push(`${headerBlock}\n${currentRows.join('\n')}`);
  }
  return chunks;
}

export function chunkParsedBlocks(blocks: ParsedBlock[]): ChunkDraft[] {
  const drafts: ChunkDraft[] = [];
  let pendingText = '';
  let pendingSection: string | null = null;
  let pendingPageStart = 1;
  let pendingPageEnd = 1;

  const flushText = () => {
    const trimmed = pendingText.trim();
    if (!trimmed) {
      pendingText = '';
      return;
    }
    const parts = splitLargeParagraph(trimmed, MAX_TEXT_CHARS, TEXT_OVERLAP_CHARS);
    for (const part of parts) {
      drafts.push({
        chunkIndex: drafts.length,
        pageStart: pendingPageStart,
        pageEnd: pendingPageEnd,
        sectionTitle: pendingSection,
        blockType: 'text',
        content: part,
      });
    }
    pendingText = '';
  };

  for (const block of blocks) {
    if (block.blockType === 'table') {
      flushText();
      const tableChunks = splitTablePreservingHeader(block.content);
      for (const tc of tableChunks) {
        drafts.push({
          chunkIndex: drafts.length,
          pageStart: block.pageNumber,
          pageEnd: block.pageNumber,
          sectionTitle: block.sectionTitle,
          blockType: 'table',
          content: tc,
        });
      }
      continue;
    }

    const cleanContent = block.content.trim();
    if (!cleanContent) continue;

    // Flush only if section changed AND pendingText already has substantial body content
    // (keeps short heading lines attached to the paragraph that follows them)
    if (pendingText && block.sectionTitle !== pendingSection && pendingText.length >= 180) {
      flushText();
    }

    if (!pendingText) {
      pendingSection = block.sectionTitle;
      pendingPageStart = block.pageNumber;
      pendingPageEnd = block.pageNumber;
      pendingText = cleanContent;
    } else if (pendingText.length + cleanContent.length + 2 <= MAX_TEXT_CHARS) {
      pendingText = `${pendingText}\n\n${cleanContent}`;
      pendingPageEnd = Math.max(pendingPageEnd, block.pageNumber);
    } else {
      flushText();
      pendingSection = block.sectionTitle;
      pendingPageStart = block.pageNumber;
      pendingPageEnd = block.pageNumber;
      pendingText = cleanContent;
    }
  }

  flushText();
  return drafts;
}
