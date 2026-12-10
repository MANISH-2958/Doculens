'use client';

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { CitationDTO } from '@doculens/shared';

interface MarkdownWithCitationsProps {
  content: string;
  citations?: CitationDTO[];
  onSelectCitation?: (citation: CitationDTO) => void;
}

export function MarkdownWithCitations({
  content,
  citations = [],
  onSelectCitation,
}: MarkdownWithCitationsProps) {
  const citationMap = new Map<number, CitationDTO>();
  for (const c of citations) {
    citationMap.set(c.index, c);
  }

  // Transform [1], [2] into clickable internal markdown links so they render cleanly
  // inside paragraphs, lists, and table cells without breaking remark-gfm.
  const processed =
    citations.length > 0
      ? content.replace(/\[(\d+)\]/g, (full, numStr) => {
          const n = Number(numStr);
          if (citationMap.has(n)) {
            return `[${n}](#cite-${n})`;
          }
          return full;
        })
      : content;

  return (
    <div className="markdown-body text-sm text-slate-800 leading-relaxed">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => {
            if (href && href.startsWith('#cite-')) {
              const idx = Number(href.replace('#cite-', ''));
              const citation = citationMap.get(idx);
              if (citation) {
                return (
                  <button
                    type="button"
                    onClick={() => onSelectCitation?.(citation)}
                    title={`${citation.documentTitle} (v${citation.versionNumber}, p.${citation.pageStart})`}
                    className="inline-flex items-center justify-center px-1.5 py-0.5 mx-0.5 text-[11px] font-semibold rounded bg-blue-100 text-blue-800 hover:bg-blue-200 border border-blue-200 align-baseline cursor-pointer transition"
                  >
                    {children}
                  </button>
                );
              }
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 underline hover:text-blue-800"
              >
                {children}
              </a>
            );
          },
        }}
      >
        {processed}
      </ReactMarkdown>
    </div>
  );
}
