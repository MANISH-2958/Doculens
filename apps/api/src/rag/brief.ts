import type { AppConfig } from '../config.js';
import type { ParsedDocument } from './parser.js';

export interface DocumentBrief {
  summary: string;
  suggestedQuestions: string[];
}

function buildExtractiveBrief(title: string, parsed: ParsedDocument): DocumentBrief {
  const textBlocks = parsed.blocks.filter((b) => b.blockType === 'text');
  const tableBlocks = parsed.blocks.filter((b) => b.blockType === 'table');

  const firstParagraphs = textBlocks
    .slice(0, 4)
    .map((b) => b.content)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  const sentences = firstParagraphs
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 25 && s.length <= 240);

  const summaryParts: string[] = [];
  if (sentences.length > 0) {
    summaryParts.push(sentences.slice(0, 2).join(' '));
  } else if (firstParagraphs.length > 0) {
    summaryParts.push(firstParagraphs.slice(0, 220) + (firstParagraphs.length > 220 ? '...' : ''));
  } else {
    summaryParts.push(`Document "${title}" spans ${parsed.pageCount} page(s).`);
  }

  if (parsed.headings.length > 0) {
    summaryParts.push(`Key sections: ${parsed.headings.slice(0, 5).join(', ')}.`);
  }

  if (tableBlocks.length > 0) {
    const firstHeader = tableBlocks[0]!.content
      .split('\n')[0]
      ?.split('|')
      .map((c) => c.trim())
      .filter(Boolean)
      .slice(0, 5);
    if (firstHeader && firstHeader.length > 0) {
      summaryParts.push(
        `Includes ${parsed.tableCount} structured table(s) covering ${firstHeader.join(', ')}.`
      );
    } else {
      summaryParts.push(`Includes ${parsed.tableCount} structured table(s).`);
    }
  }

  const questions: string[] = [];
  if (parsed.headings.length > 0) {
    questions.push(`What are the key details under "${parsed.headings[0]}" in ${title}?`);
  }
  if (tableBlocks.length > 0) {
    const cols = tableBlocks[0]!.content
      .split('\n')[0]
      ?.split('|')
      .map((c) => c.trim())
      .filter(Boolean)
      .slice(0, 3);
    if (cols && cols.length >= 2) {
      questions.push(`What values are listed in the table for ${cols.join(' and ')}?`);
    }
  }
  questions.push(`What are the main obligations, rules, or findings in ${title}?`);
  if (questions.length < 3) {
    questions.push(`Are there any specific dates, numbers, or exceptions mentioned in ${title}?`);
  }

  return {
    summary: summaryParts.join(' '),
    suggestedQuestions: questions.slice(0, 3),
  };
}

export async function generateDocumentBrief(
  title: string,
  parsed: ParsedDocument,
  config: AppConfig
): Promise<DocumentBrief> {
  const fallback = buildExtractiveBrief(title, parsed);
  if (config.llmProvider === 'extractive') {
    return fallback;
  }

  const excerpt = parsed.blocks
    .slice(0, 12)
    .map((b) => `[p.${b.pageNumber}${b.sectionTitle ? ` - ${b.sectionTitle}` : ''} (${b.blockType})]\n${b.content}`)
    .join('\n\n')
    .slice(0, 4500);

  if (!excerpt.trim()) return fallback;

  const prompt = `You are summarizing an uploaded document so a user who did not write it can quickly understand what is inside.
Document title: ${title}
Pages: ${parsed.pageCount}, Tables detected: ${parsed.tableCount}
Headings: ${parsed.headings.slice(0, 12).join(' | ') || 'None detected'}

Excerpt:
${excerpt}

Respond ONLY with valid JSON matching:
{
  "summary": "2-3 concise sentences describing what this document is, who/what it covers, and key contents based strictly on the excerpt.",
  "suggestedQuestions": ["3 specific, practical questions a user can ask about this document"]
}`;

  try {
    let raw = '';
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
          response_format: { type: 'json_object' },
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        raw = data.choices?.[0]?.message?.content ?? '';
      }
    } else if (config.llmProvider === 'gemini' && config.geminiApiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        config.geminiChatModel
      )}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
          },
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string; thought?: boolean }> };
          }>;
        };
        const parts = data.candidates?.[0]?.content?.parts ?? [];
        raw = parts
          .filter((p) => !p.thought && typeof p.text === 'string')
          .map((p) => p.text)
          .join('');
      }
    }

    if (!raw) return fallback;
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsedJson = JSON.parse(cleaned) as {
      summary?: unknown;
      suggestedQuestions?: unknown;
    };
    const summary =
      typeof parsedJson.summary === 'string' && parsedJson.summary.trim().length > 10
        ? parsedJson.summary.trim()
        : fallback.summary;
    const suggestedQuestions = Array.isArray(parsedJson.suggestedQuestions)
      ? parsedJson.suggestedQuestions
          .filter((q): q is string => typeof q === 'string' && q.trim().length > 5)
          .slice(0, 3)
      : fallback.suggestedQuestions;

    return {
      summary,
      suggestedQuestions: suggestedQuestions.length > 0 ? suggestedQuestions : fallback.suggestedQuestions,
    };
  } catch {
    return fallback;
  }
}
