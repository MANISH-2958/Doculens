'use client';

import { ExternalLink, FileText, Table2, X } from 'lucide-react';
import type { CitationDTO } from '@doculens/shared';
import { MarkdownWithCitations } from './MarkdownWithCitations';

interface CitationDrawerProps {
  citation: CitationDTO;
  onClose: () => void;
  onInspectDocument: (documentId: string) => void;
}

export function CitationDrawer({ citation, onClose, onInspectDocument }: CitationDrawerProps) {
  const pageLabel =
    citation.pageStart === citation.pageEnd
      ? `Page ${citation.pageStart}`
      : `Pages ${citation.pageStart}-${citation.pageEnd}`;

  return (
    <aside className="w-full md:w-[400px] shrink-0 border-l border-slate-200 bg-white flex flex-col h-full overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-blue-50/60">
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-2 py-0.5 rounded bg-blue-600 text-white text-xs font-bold shrink-0">
            Source [{citation.index}]
          </span>
          <span className="text-xs font-semibold text-slate-800 truncate">
            {citation.documentTitle}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer"
          aria-label="Close source panel"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
            <p className="text-[11px] text-slate-500">Version</p>
            <p className="font-semibold text-slate-900">v{citation.versionNumber} (Active)</p>
          </div>
          <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
            <p className="text-[11px] text-slate-500">Location</p>
            <p className="font-semibold text-slate-900">{pageLabel}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-medium ${
              citation.blockType === 'table'
                ? 'bg-indigo-100 text-indigo-800'
                : 'bg-slate-100 text-slate-700'
            }`}
          >
            {citation.blockType === 'table' ? (
              <Table2 className="w-3.5 h-3.5" />
            ) : (
              <FileText className="w-3.5 h-3.5" />
            )}
            {citation.blockType === 'table' ? 'Extracted Table' : 'Text Passage'}
          </span>
          {citation.sectionTitle && (
            <span className="text-slate-600 truncate">Section: {citation.sectionTitle}</span>
          )}
        </div>

        <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide mb-2">
            Retrieved Verbatim Evidence
          </p>
          <MarkdownWithCitations content={citation.snippet} />
        </div>

        <button
          type="button"
          onClick={() => onInspectDocument(citation.documentId)}
          className="w-full py-2 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 cursor-pointer transition"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Open Full Document Brief &amp; Version History
        </button>
      </div>
    </aside>
  );
}
