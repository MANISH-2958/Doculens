import path from 'node:path';
import mammoth from 'mammoth';

export interface ParsedBlock {
  pageNumber: number;
  sectionTitle: string | null;
  blockType: 'text' | 'table';
  content: string;
}

export interface ParsedDocument {
  pageCount: number;
  tableCount: number;
  headings: string[];
  blocks: ParsedBlock[];
  plainPreview: string;
}

interface PositionedCell {
  xStart: number;
  xEnd: number;
  text: string;
  fontSize: number;
}

interface VisualLine {
  y: number;
  fontSize: number;
  cells: PositionedCell[];
  fullText: string;
}

function cleanCellText(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

function isLikelyHeading(text: string, fontSize: number, medianFontSize: number): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 3 || trimmed.length > 110) return false;
  if (trimmed.endsWith('.') && !/^\d+\./.test(trimmed)) return false;
  if (fontSize >= medianFontSize * 1.18) return true;
  if (/^(article|section|chapter|appendix|part)\s+[ivxlcdm\d]+/i.test(trimmed)) return true;
  if (/^\d+(\.\d+){0,2}\s+[A-Z][A-Za-z0-9\s,&/-]{2,60}$/.test(trimmed)) return true;
  if (trimmed === trimmed.toUpperCase() && /[A-Z]{3,}/.test(trimmed) && trimmed.split(/\s+/).length <= 8) {
    return true;
  }
  return false;
}

/**
 * Groups PDF.js text items into horizontal visual lines, preserving large horizontal gaps
 * as separate cells so multi-column tables can be reconstructed accurately.
 */
function extractVisualLines(
  items: Array<{ str?: string; transform?: number[]; width?: number; height?: number }>
): { lines: VisualLine[]; medianFontSize: number } {
  const positioned: Array<{ x: number; y: number; width: number; fontSize: number; str: string }> = [];

  for (const item of items) {
    const str = (item.str ?? '').replace(/\u0000/g, '');
    if (!str.trim()) continue;
    const tr = item.transform ?? [1, 0, 0, 10, 0, 0];
    const x = tr[4] ?? 0;
    const y = tr[5] ?? 0;
    const fontSize = Math.max(6, Math.abs(tr[3] || tr[0] || item.height || 10));
    const width = Math.max(0, item.width ?? str.length * fontSize * 0.45);
    positioned.push({ x, y, width, fontSize, str });
  }

  if (positioned.length === 0) {
    return { lines: [], medianFontSize: 10 };
  }

  const fontSizes = positioned.map((p) => p.fontSize).sort((a, b) => a - b);
  const medianFontSize = fontSizes[Math.floor(fontSizes.length / 2)] ?? 10;

  // Sort top-to-bottom (higher y first in PDF coordinates), then left-to-right
  positioned.sort((a, b) => {
    if (Math.abs(b.y - a.y) > 2) return b.y - a.y;
    return a.x - b.x;
  });

  const lineGroups: Array<{ y: number; items: typeof positioned }> = [];
  for (const item of positioned) {
    const tol = Math.max(2.5, item.fontSize * 0.45);
    const existing = lineGroups.find((g) => Math.abs(g.y - item.y) <= tol);
    if (existing) {
      existing.items.push(item);
      existing.y = (existing.y * (existing.items.length - 1) + item.y) / existing.items.length;
    } else {
      lineGroups.push({ y: item.y, items: [item] });
    }
  }

  // Sort top-to-bottom after averaging y
  lineGroups.sort((a, b) => b.y - a.y);

  const lines: VisualLine[] = [];
  for (const group of lineGroups) {
    group.items.sort((a, b) => a.x - b.x);
    const cells: PositionedCell[] = [];

    for (const seg of group.items) {
      const trimmed = seg.str.trim();
      if (!trimmed) continue;
      const segEnd = seg.x + seg.width;
      const prev = cells[cells.length - 1];
      // Merge into previous cell if horizontal gap is smaller than ~1.2x font size (normal word spacing)
      const gapThreshold = Math.max(10, seg.fontSize * 1.15);
      if (prev && seg.x - prev.xEnd < gapThreshold) {
        prev.text = `${prev.text} ${trimmed}`.replace(/\s+/g, ' ').trim();
        prev.xEnd = Math.max(prev.xEnd, segEnd);
        prev.fontSize = Math.max(prev.fontSize, seg.fontSize);
      } else {
        cells.push({
          xStart: seg.x,
          xEnd: segEnd,
          text: trimmed,
          fontSize: seg.fontSize,
        });
      }
    }

    if (cells.length === 0) continue;
    const avgFontSize = cells.reduce((acc, c) => acc + c.fontSize, 0) / cells.length;
    const fullText = cells.map((c) => c.text).join(' ').trim();
    lines.push({ y: group.y, fontSize: avgFontSize, cells, fullText });
  }

  return { lines, medianFontSize };
}

function clusterColumns(rows: VisualLine[]): number[] {
  const starts: number[] = [];
  for (const r of rows) {
    for (const c of r.cells) {
      starts.push(c.xStart);
    }
  }
  starts.sort((a, b) => a - b);

  const clusters: number[][] = [];
  for (const x of starts) {
    const last = clusters[clusters.length - 1];
    if (last && x - last[last.length - 1]! <= 24) {
      last.push(x);
    } else {
      clusters.push([x]);
    }
  }

  return clusters.map((cl) => cl[0]!);
}

function formatMarkdownTable(rows: VisualLine[]): string | null {
  const multiCellRows = rows.filter((r) => r.cells.length >= 2);
  if (multiCellRows.length < 2) return null;

  const colAnchors = clusterColumns(multiCellRows);
  if (colAnchors.length < 2) return null;

  const grid: string[][] = [];
  for (const line of rows) {
    // Handle single-cell continuation lines indented under a later column
    if (line.cells.length === 1 && grid.length > 0) {
      const cell = line.cells[0]!;
      let bestCol = 0;
      let bestDist = Infinity;
      for (let i = 0; i < colAnchors.length; i++) {
        const dist = Math.abs(cell.xStart - colAnchors[i]!);
        if (dist < bestDist) {
          bestDist = dist;
          bestCol = i;
        }
      }
      if (bestCol > 0 && bestDist <= 35) {
        const prevRow = grid[grid.length - 1]!;
        prevRow[bestCol] = [prevRow[bestCol], cleanCellText(cell.text)].filter(Boolean).join(' ');
        continue;
      }
    }

    const rowArr = new Array<string>(colAnchors.length).fill('');
    for (const cell of line.cells) {
      let bestCol = 0;
      let bestDist = Infinity;
      for (let i = 0; i < colAnchors.length; i++) {
        const dist = Math.abs(cell.xStart - colAnchors[i]!);
        if (dist < bestDist) {
          bestDist = dist;
          bestCol = i;
        }
      }
      rowArr[bestCol] = [rowArr[bestCol], cleanCellText(cell.text)].filter(Boolean).join(' ');
    }
    if (rowArr.some((v) => v.length > 0)) {
      grid.push(rowArr);
    }
  }

  if (grid.length < 2) return null;

  // Drop columns that are completely empty across all rows
  const nonEmptyColIndices = colAnchors
    .map((_, idx) => idx)
    .filter((idx) => grid.some((r) => (r[idx] ?? '').trim().length > 0));

  if (nonEmptyColIndices.length < 2) return null;

  const cleanGrid = grid.map((r) => nonEmptyColIndices.map((idx) => r[idx] || ''));
  const header = cleanGrid[0]!;
  const separator = header.map(() => '---');
  const body = cleanGrid.slice(1);

  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${separator.join(' | ')} |`,
    ...body.map((r) => `| ${r.join(' | ')} |`),
  ];
  return lines.join('\n');
}

function linesToBlocks(
  lines: VisualLine[],
  medianFontSize: number,
  pageNumber: number,
  initialSection: string | null
): { blocks: ParsedBlock[]; lastSection: string | null; headings: string[]; tablesFound: number } {
  const blocks: ParsedBlock[] = [];
  const headings: string[] = [];
  let currentSection = initialSection;
  let tablesFound = 0;
  let textBuffer: string[] = [];

  const flushText = () => {
    const joined = textBuffer.join('\n').trim();
    if (joined) {
      blocks.push({
        pageNumber,
        sectionTitle: currentSection,
        blockType: 'text',
        content: joined,
      });
    }
    textBuffer = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    // Detect multi-line table region
    if (line.cells.length >= 2) {
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j]!;
        const yGap = Math.abs(lines[j - 1]!.y - next.y);
        if (yGap > Math.max(28, medianFontSize * 2.8)) break;
        if (next.cells.length >= 2) {
          j++;
          continue;
        }
        // Allow an occasional indented continuation line inside a table
        if (
          next.cells.length === 1 &&
          next.cells[0]!.xStart > lines[i]!.cells[0]!.xStart + 30 &&
          j + 1 < lines.length &&
          lines[j + 1]!.cells.length >= 2
        ) {
          j++;
          continue;
        }
        break;
      }

      const candidateRows = lines.slice(i, j);
      const mdTable = formatMarkdownTable(candidateRows);
      if (mdTable) {
        flushText();
        tablesFound++;
        blocks.push({
          pageNumber,
          sectionTitle: currentSection,
          blockType: 'table',
          content: mdTable,
        });
        i = j;
        continue;
      }
    }

    // Check heading
    if (line.cells.length === 1 && isLikelyHeading(line.fullText, line.fontSize, medianFontSize)) {
      flushText();
      currentSection = line.fullText.trim();
      headings.push(currentSection);
      textBuffer.push(currentSection);
      i++;
      continue;
    }

    textBuffer.push(line.fullText);
    i++;
  }

  flushText();
  return { blocks, lastSection: currentSection, headings, tablesFound };
}

async function parsePdf(buffer: Buffer): Promise<ParsedDocument> {
  // Use legacy build for reliable Node.js execution without DOM workers
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  const pdfDoc = await loadingTask.promise;
  const pageCount = pdfDoc.numPages;
  const allBlocks: ParsedBlock[] = [];
  const allHeadings: string[] = [];
  let tableCount = 0;
  let currentSection: string | null = null;

  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const { lines, medianFontSize } = extractVisualLines(
      textContent.items as Array<{ str?: string; transform?: number[]; width?: number; height?: number }>
    );
    const res = linesToBlocks(lines, medianFontSize, pageNum, currentSection);
    allBlocks.push(...res.blocks);
    allHeadings.push(...res.headings);
    tableCount += res.tablesFound;
    currentSection = res.lastSection;
  }

  await pdfDoc.destroy();

  const dedupHeadings = [...new Set(allHeadings)].slice(0, 40);
  const plainPreview = allBlocks
    .map((b) => b.content)
    .join('\n\n')
    .slice(0, 4000);

  return {
    pageCount,
    tableCount,
    headings: dedupHeadings,
    blocks: allBlocks,
    plainPreview,
  };
}

function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cleanCellText(field));
      field = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cleanCellText(field));
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cleanCellText(field));
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(cleanCellText(field));
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.length > 0));
}

function parseCsvDocument(text: string, filename: string, delimiter: string): ParsedDocument {
  const rows = parseCsvRows(text, delimiter);
  if (rows.length === 0) {
    return { pageCount: 1, tableCount: 0, headings: [], blocks: [], plainPreview: '' };
  }
  const colCount = Math.max(...rows.map((r) => r.length));
  const padded = rows.map((r) => {
    const copy = [...r];
    while (copy.length < colCount) copy.push('');
    return copy;
  });

  const header = padded[0]!;
  const sep = header.map(() => '---');
  const body = padded.slice(1);
  const mdTable = [
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...body.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');

  const section = path.basename(filename, path.extname(filename));
  return {
    pageCount: 1,
    tableCount: 1,
    headings: [section],
    blocks: [{ pageNumber: 1, sectionTitle: section, blockType: 'table', content: mdTable }],
    plainPreview: mdTable.slice(0, 4000),
  };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function htmlTableToMarkdown(tableHtml: string): string | null {
  const trMatches = tableHtml.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
  const grid: string[][] = [];
  for (const tr of trMatches) {
    const cellMatches = tr.match(/<(td|th)[\s\S]*?<\/(td|th)>/gi) ?? [];
    const cells = cellMatches.map((c) => cleanCellText(stripHtmlTags(c)));
    if (cells.length > 0 && cells.some((c) => c.length > 0)) {
      grid.push(cells);
    }
  }
  if (grid.length === 0) return null;
  const maxCols = Math.max(...grid.map((r) => r.length));
  const normalized = grid.map((r) => {
    const copy = [...r];
    while (copy.length < maxCols) copy.push('');
    return copy;
  });
  const header = normalized[0]!;
  const sep = header.map(() => '---');
  const body = normalized.slice(1);
  return [
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...body.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');
}

async function parseDocx(buffer: Buffer): Promise<ParsedDocument> {
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const tokenRegex = /(<h[1-6][\s\S]*?<\/h[1-6]>|<table[\s\S]*?<\/table>|<p[\s\S]*?<\/p>|<li[\s\S]*?<\/li>)/gi;
  const matches = html.match(tokenRegex) ?? [];

  const blocks: ParsedBlock[] = [];
  const headings: string[] = [];
  let tableCount = 0;
  let currentSection: string | null = null;
  let textBuffer: string[] = [];

  const flushText = () => {
    const joined = textBuffer.join('\n').trim();
    if (joined) {
      blocks.push({ pageNumber: 1, sectionTitle: currentSection, blockType: 'text', content: joined });
    }
    textBuffer = [];
  };

  for (const tag of matches) {
    const lower = tag.toLowerCase();
    if (lower.startsWith('<table')) {
      const md = htmlTableToMarkdown(tag);
      if (md) {
        flushText();
        tableCount++;
        blocks.push({ pageNumber: 1, sectionTitle: currentSection, blockType: 'table', content: md });
      }
    } else if (/^<h[1-6]/.test(lower)) {
      const heading = stripHtmlTags(tag);
      if (heading) {
        flushText();
        currentSection = heading;
        headings.push(heading);
        textBuffer.push(heading);
      }
    } else {
      const text = stripHtmlTags(tag);
      if (text) {
        textBuffer.push(lower.startsWith('<li') ? `- ${text}` : text);
      }
    }
  }
  flushText();

  return {
    pageCount: Math.max(1, Math.ceil(blocks.length / 8)),
    tableCount,
    headings: [...new Set(headings)].slice(0, 40),
    blocks,
    plainPreview: blocks.map((b) => b.content).join('\n\n').slice(0, 4000),
  };
}

function parseMarkdownOrText(text: string): ParsedDocument {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ParsedBlock[] = [];
  const headings: string[] = [];
  let tableCount = 0;
  let currentSection: string | null = null;
  let textBuffer: string[] = [];

  const flushText = () => {
    const joined = textBuffer.join('\n').trim();
    if (joined) {
      blocks.push({ pageNumber: 1, sectionTitle: currentSection, blockType: 'text', content: joined });
    }
    textBuffer = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    // Markdown heading
    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      flushText();
      currentSection = headingMatch[1]!.trim();
      headings.push(currentSection);
      textBuffer.push(currentSection);
      i++;
      continue;
    }

    // Markdown table block (header + |---| separator)
    if (
      trimmed.startsWith('|') &&
      trimmed.endsWith('|') &&
      i + 1 < lines.length &&
      /^\|\s*[-:]+/.test(lines[i + 1]!.trim())
    ) {
      flushText();
      const tableLines: string[] = [trimmed];
      i++;
      while (i < lines.length && lines[i]!.trim().startsWith('|')) {
        tableLines.push(lines[i]!.trim());
        i++;
      }
      tableCount++;
      blocks.push({
        pageNumber: 1,
        sectionTitle: currentSection,
        blockType: 'table',
        content: tableLines.join('\n'),
      });
      continue;
    }

    textBuffer.push(line);
    i++;
  }
  flushText();

  return {
    pageCount: Math.max(1, Math.ceil(text.length / 3000)),
    tableCount,
    headings: [...new Set(headings)].slice(0, 40),
    blocks,
    plainPreview: blocks.map((b) => b.content).join('\n\n').slice(0, 4000),
  };
}

export async function parseUploadedFile(
  buffer: Buffer,
  originalFilename: string,
  mimeType: string
): Promise<ParsedDocument> {
  const ext = path.extname(originalFilename).toLowerCase();

  if (ext === '.pdf' || mimeType === 'application/pdf') {
    return parsePdf(buffer);
  }
  if (
    ext === '.docx' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return parseDocx(buffer);
  }
  if (ext === '.csv' || mimeType === 'text/csv') {
    return parseCsvDocument(buffer.toString('utf8'), originalFilename, ',');
  }
  if (ext === '.tsv' || mimeType === 'text/tab-separated-values') {
    return parseCsvDocument(buffer.toString('utf8'), originalFilename, '\t');
  }

  // Fallback to UTF-8 text/markdown
  return parseMarkdownOrText(buffer.toString('utf8'));
}
