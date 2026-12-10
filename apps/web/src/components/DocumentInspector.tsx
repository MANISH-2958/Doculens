'use client';

import { useState } from 'react';
import {
  FileText,
  History,
  Layers,
  MessageSquarePlus,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DocumentDetailDTO } from '@doculens/shared';
import { MarkdownWithCitations } from './MarkdownWithCitations';

interface DocumentInspectorProps {
  document: DocumentDetailDTO;
  loading?: boolean;
  onClose: () => void;
  onAskQuestion: (question: string, documentId: string) => void;
  onUploadNewVersion: (documentId: string, file: File) => Promise<void>;
  onDeleteOldVersion: (documentId: string, versionId: string) => Promise<void>;
  onDeleteDocument: (documentId: string) => Promise<void>;
}

export function DocumentInspector({
  document: doc,
  loading,
  onClose,
  onAskQuestion,
  onUploadNewVersion,
  onDeleteOldVersion,
  onDeleteDocument,
}: DocumentInspectorProps) {
  const [chunkFilter, setChunkFilter] = useState<'all' | 'table'>('all');
  const [uploadingVersion, setUploadingVersion] = useState(false);

  const active = doc.activeVersion;
  const filteredChunks =
    chunkFilter === 'table'
      ? doc.chunks.filter((c) => c.blockType === 'table')
      : doc.chunks;

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingVersion(true);
    try {
      await onUploadNewVersion(doc.id, file);
    } finally {
      setUploadingVersion(false);
    }
  }

  return (
    <aside className="w-full md:w-[420px] shrink-0 border-l border-slate-200 bg-white flex flex-col h-full overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50/70">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-blue-600 shrink-0" />
            <h2 className="text-sm font-semibold text-slate-900 truncate">{doc.title}</h2>
            {active && (
              <span className="px-1.5 py-0.5 text-[11px] font-semibold rounded bg-emerald-100 text-emerald-800 shrink-0">
                v{active.versionNumber} Active
              </span>
            )}
          </div>
          {active && (
            <p className="text-[11px] text-slate-500 mt-0.5 truncate">
              {active.originalFilename} · {active.pageCount} page(s) · {active.tableCount} table(s) ·{' '}
              {active.chunkCount} chunks
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer"
          aria-label="Close inspector"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {loading ? (
        <div className="p-6 text-xs text-slate-500">Loading document details...</div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Actions */}
          <div className="flex items-center gap-2">
            <label className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold cursor-pointer transition">
              <Upload className="w-3.5 h-3.5" />
              {uploadingVersion ? 'Uploading new version...' : 'Upload New Version'}
              <input
                type="file"
                className="hidden"
                accept=".pdf,.docx,.csv,.tsv,.md,.markdown,.txt,.json"
                disabled={uploadingVersion}
                onChange={handleFileChange}
              />
            </label>
            <button
              type="button"
              onClick={() => onDeleteDocument(doc.id)}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold cursor-pointer transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
          </div>

          {/* Document Brief */}
          {active && (
            <section className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 uppercase tracking-wide">
                <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                Document Brief
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed">
                {active.summary || 'No summary generated.'}
              </div>

              {active.headings.length > 0 && (
                <div>
                  <p className="text-[11px] font-medium text-slate-500 mb-1.5">Detected Sections</p>
                  <div className="flex flex-wrap gap-1.5">
                    {active.headings.slice(0, 10).map((h, idx) => (
                      <span
                        key={idx}
                        className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px] text-slate-700 max-w-full truncate"
                      >
                        {h}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {active.suggestedQuestions.length > 0 && (
                <div>
                  <p className="text-[11px] font-medium text-slate-500 mb-1.5">
                    Ask About This Document
                  </p>
                  <div className="space-y-1.5">
                    {active.suggestedQuestions.map((q, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => onAskQuestion(q, doc.id)}
                        className="w-full text-left px-2.5 py-2 rounded-lg border border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 text-xs text-slate-700 flex items-start gap-2 cursor-pointer transition"
                      >
                        <MessageSquarePlus className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
                        <span>{q}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Version History */}
          <section className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 uppercase tracking-wide">
              <History className="w-3.5 h-3.5 text-slate-500" />
              Version History ({doc.versions.length})
            </div>
            <div className="space-y-1.5">
              {doc.versions.map((v) => (
                <div
                  key={v.id}
                  className={`p-2.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                    v.isActive
                      ? 'bg-emerald-50/60 border-emerald-200'
                      : 'bg-slate-50 border-slate-200 opacity-75'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-slate-900">v{v.versionNumber}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          v.isActive
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {v.isActive ? 'Active in RAG' : 'Superseded (excluded)'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 truncate mt-0.5">
                      {v.originalFilename} · {new Date(v.createdAt).toLocaleString()}
                    </p>
                  </div>
                  {!v.isActive && (
                    <button
                      type="button"
                      onClick={() => onDeleteOldVersion(doc.id, v.id)}
                      title="Permanently purge superseded version"
                      className="p-1.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* Parsed Chunks & Tables Preview */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 uppercase tracking-wide">
                <Layers className="w-3.5 h-3.5 text-slate-500" />
                Indexed Content ({filteredChunks.length})
              </div>
              <div className="flex rounded-md bg-slate-100 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setChunkFilter('all')}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    chunkFilter === 'all' ? 'bg-white shadow-xs font-semibold text-slate-900' : 'text-slate-600'
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setChunkFilter('table')}
                  className={`px-2 py-0.5 rounded cursor-pointer flex items-center gap-1 ${
                    chunkFilter === 'table' ? 'bg-white shadow-xs font-semibold text-slate-900' : 'text-slate-600'
                  }`}
                >
                  <Table2 className="w-3 h-3" />
                  Tables
                </button>
              </div>
            </div>

            {filteredChunks.length === 0 ? (
              <p className="text-xs text-slate-500 italic">No matching chunks found.</p>
            ) : (
              <div className="space-y-2.5">
                {filteredChunks.map((ch) => (
                  <div
                    key={ch.id}
                    className="p-3 rounded-xl border border-slate-200 bg-slate-50/50 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="font-medium text-slate-700 truncate">
                        {ch.sectionTitle || `Chunk #${ch.chunkIndex + 1}`}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`px-1.5 py-0.5 rounded font-medium ${
                            ch.blockType === 'table'
                              ? 'bg-indigo-100 text-indigo-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {ch.blockType === 'table' ? 'Table' : 'Text'}
                        </span>
                        <span>
                          {ch.pageStart === ch.pageEnd
                            ? `p.${ch.pageStart}`
                            : `pp.${ch.pageStart}-${ch.pageEnd}`}
                        </span>
                      </div>
                    </div>
                    <MarkdownWithCitations content={ch.content} />
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </aside>
  );
}
