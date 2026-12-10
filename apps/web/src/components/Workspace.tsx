'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileText,
  Lock,
  LogOut,
  MessageSquare,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
  Table2,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  ChatMessageDTO,
  CitationDTO,
  ConversationDTO,
  DocumentDTO,
  DocumentDetailDTO,
  SystemStatusDTO,
  UserDTO,
} from '@doculens/shared';
import { api, ApiError } from '@/lib/api';
import { CitationDrawer } from './CitationDrawer';
import { DocumentInspector } from './DocumentInspector';
import { MarkdownWithCitations } from './MarkdownWithCitations';

interface WorkspaceProps {
  user: UserDTO;
  systemStatus: SystemStatusDTO | null;
  onLogout: () => void;
}

export function Workspace({ user, systemStatus, onLogout }: WorkspaceProps) {
  const [documents, setDocuments] = useState<DocumentDTO[]>([]);
  const [conversations, setConversations] = useState<ConversationDTO[]>([]);
  const [activeConvoId, setActiveConvoId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageDTO[]>([]);
  const [scopedDocIds, setScopedDocIds] = useState<string[]>([]);

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [autoVersion, setAutoVersion] = useState(true);
  const [dragActive, setDragActive] = useState(false);

  const [banner, setBanner] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [selectedCitation, setSelectedCitation] = useState<CitationDTO | null>(null);
  const [inspectedDoc, setInspectedDoc] = useState<DocumentDetailDTO | null>(null);
  const [loadingInspector, setLoadingInspector] = useState(false);

  const chatEndRef = useRef<HTMLDivElement>(null);

  const refreshDocuments = useCallback(async () => {
    const res = await api.listDocuments();
    setDocuments(res.documents);
  }, []);

  const refreshConversations = useCallback(async () => {
    const res = await api.listConversations();
    setConversations(res.conversations);
    return res.conversations;
  }, []);

  const openConversation = useCallback(async (convoId: string) => {
    setActiveConvoId(convoId);
    setSelectedCitation(null);
    const res = await api.getConversation(convoId);
    setMessages(res.conversation.messages);
    setScopedDocIds(res.conversation.scopedDocumentIds);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        await refreshDocuments();
        const convos = await refreshConversations();
        if (convos.length > 0) {
          await openConversation(convos[0]!.id);
        }
      } catch (err) {
        setBanner({
          type: 'error',
          text: err instanceof ApiError ? err.message : 'Failed to load workspace',
        });
      }
    })();
  }, [refreshDocuments, refreshConversations, openConversation]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const suggestedPrompts = useMemo(() => {
    const items: Array<{ question: string; docTitle: string }> = [];
    for (const d of documents) {
      const active = d.activeVersion;
      if (!active) continue;
      for (const q of active.suggestedQuestions.slice(0, 2)) {
        items.push({ question: q, docTitle: d.title });
      }
    }
    return items.slice(0, 4);
  }, [documents]);

  async function handleFileUpload(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    setBanner(null);

    try {
      const files = Array.from(fileList);
      let replacedCount = 0;
      for (const file of files) {
        const res = await api.uploadDocument({ file, autoVersion });
        if (res.replacedPreviousVersion) replacedCount++;
        if (inspectedDoc && inspectedDoc.id === res.document.id) {
          const detail = await api.getDocument(res.document.id);
          setInspectedDoc(detail.document);
        }
      }
      await refreshDocuments();
      setBanner({
        type: 'info',
        text:
          replacedCount > 0
            ? `Uploaded ${files.length} file(s). Updated ${replacedCount} existing document(s) to a new active version; old versions are excluded from search.`
            : `Uploaded and indexed ${files.length} document(s).`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to upload document',
      });
    } finally {
      setUploading(false);
    }
  }

  async function handleUploadNewVersion(documentId: string, file: File) {
    setBanner(null);
    try {
      const res = await api.uploadDocumentVersion(documentId, file);
      await refreshDocuments();
      const detail = await api.getDocument(documentId);
      setInspectedDoc(detail.document);
      setBanner({
        type: 'info',
        text: `Updated "${res.document.title}" to v${res.document.activeVersion?.versionNumber ?? ''}. Older versions are superseded and excluded from search.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to upload new version',
      });
    }
  }

  async function handleInspectDocument(documentId: string) {
    setSelectedCitation(null);
    setLoadingInspector(true);
    try {
      const res = await api.getDocument(documentId);
      setInspectedDoc(res.document);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Could not load document details',
      });
    } finally {
      setLoadingInspector(false);
    }
  }

  async function handleDeleteDocument(documentId: string) {
    const doc = documents.find((d) => d.id === documentId);
    const confirmed = window.confirm(
      `Permanently delete "${doc?.title ?? 'this document'}"?\n\nThis removes the raw file, all versions, text chunks, and search indexes immediately.`
    );
    if (!confirmed) return;

    try {
      await api.deleteDocument(documentId);
      setScopedDocIds((prev) => prev.filter((id) => id !== documentId));
      if (inspectedDoc?.id === documentId) setInspectedDoc(null);
      if (selectedCitation?.documentId === documentId) setSelectedCitation(null);
      await refreshDocuments();
      setBanner({
        type: 'info',
        text: `Permanently deleted "${doc?.title ?? 'document'}" and all of its versions and vectors.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Delete failed',
      });
    }
  }

  async function handleDeleteOldVersion(documentId: string, versionId: string) {
    if (!window.confirm('Permanently delete this superseded version and its stored file?')) {
      return;
    }
    try {
      await api.deleteDocumentVersion(documentId, versionId);
      const detail = await api.getDocument(documentId);
      setInspectedDoc(detail.document);
      await refreshDocuments();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to delete version',
      });
    }
  }

  async function handleNewChat(overrideScope?: string[]) {
    const scope = overrideScope ?? scopedDocIds;
    const res = await api.createConversation({ scopedDocumentIds: scope });
    await refreshConversations();
    setActiveConvoId(res.conversation.id);
    setMessages([]);
    setScopedDocIds(res.conversation.scopedDocumentIds);
    setSelectedCitation(null);
  }

  async function handleDeleteConversation(convoId: string) {
    await api.deleteConversation(convoId);
    const remaining = await refreshConversations();
    if (activeConvoId === convoId) {
      if (remaining.length > 0) {
        await openConversation(remaining[0]!.id);
      } else {
        setActiveConvoId(null);
        setMessages([]);
      }
    }
  }

  async function toggleDocScope(docId: string) {
    const next = scopedDocIds.includes(docId)
      ? scopedDocIds.filter((id) => id !== docId)
      : [...scopedDocIds, docId];
    setScopedDocIds(next);
    if (activeConvoId) {
      await api.updateConversation(activeConvoId, { scopedDocumentIds: next });
    }
  }

  async function submitQuestion(questionText: string, overrideScope?: string[]) {
    const trimmed = questionText.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setBanner(null);

    try {
      let convoId = activeConvoId;
      const effectiveScope = overrideScope ?? scopedDocIds;
      if (!convoId) {
        const created = await api.createConversation({ scopedDocumentIds: effectiveScope });
        convoId = created.conversation.id;
        setActiveConvoId(convoId);
      } else if (overrideScope) {
        setScopedDocIds(overrideScope);
        await api.updateConversation(convoId, { scopedDocumentIds: overrideScope });
      }

      setInput('');
      const optimisticUser: ChatMessageDTO = {
        id: `temp-${Date.now()}`,
        conversationId: convoId,
        role: 'user',
        content: trimmed,
        citations: [],
        confidence: null,
        abstained: false,
        providerUsed: null,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticUser]);

      const res = await api.sendMessage(convoId, {
        content: trimmed,
        scopedDocumentIds: effectiveScope,
      });

      setMessages((prev) => [
        ...prev.filter((m) => m.id !== optimisticUser.id),
        res.userMessage,
        res.assistantMessage,
      ]);
      await refreshConversations();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to send question',
      });
    } finally {
      setSending(false);
    }
  }

  async function handleDeleteAccount() {
    const ok = window.confirm(
      'Permanently delete your account, all uploaded documents, versions, vectors, and chat history? This cannot be undone.'
    );
    if (!ok) return;
    await api.deleteAccount();
    onLogout();
  }

  return (
    <div className="h-screen flex flex-col bg-slate-50 overflow-hidden">
      {/* Top Header */}
      <header className="h-13 shrink-0 bg-white border-b border-slate-200 px-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 font-bold text-slate-900 text-base">
            <span className="w-7 h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center text-xs font-bold">
              DL
            </span>
            DocuLens
          </div>
          <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[11px] font-medium">
            <Lock className="w-3 h-3" />
            Private Workspace
          </span>
          {systemStatus && (
            <span
              className={`hidden md:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${
                systemStatus.hasExternalLlm
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
              title={
                systemStatus.hasExternalLlm
                  ? `Using ${systemStatus.provider} (${systemStatus.model})`
                  : 'No external LLM API key configured in .env; running deterministic extractive grounded mode'
              }
            >
              {systemStatus.hasExternalLlm
                ? `Engine: ${systemStatus.provider} (${systemStatus.model})`
                : 'Engine: Extractive Grounded Mode (add API key in .env for LLM synthesis)'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 text-xs">
          <span className="hidden sm:inline text-slate-600">
            Signed in as <strong className="text-slate-900">{user.name}</strong>
          </span>
          <button
            type="button"
            onClick={handleDeleteAccount}
            className="text-slate-400 hover:text-red-600 px-2 py-1 rounded hover:bg-red-50 cursor-pointer transition"
            title="Permanently delete account and all data"
          >
            Delete Account
          </button>
          <button
            type="button"
            onClick={async () => {
              await api.logout();
              onLogout();
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 font-medium cursor-pointer transition"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
        </div>
      </header>

      {/* Main 3-Column Body */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Sidebar: Documents + Conversations */}
        <aside className="w-80 shrink-0 border-r border-slate-200 bg-white flex flex-col min-h-0">
          {/* Upload Dropzone */}
          <div className="p-3 border-b border-slate-200 space-y-2">
            <label
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                void handleFileUpload(e.dataTransfer.files);
              }}
              className={`block border-2 border-dashed rounded-xl p-3 text-center cursor-pointer transition ${
                dragActive
                  ? 'border-blue-500 bg-blue-50'
                  : 'border-slate-300 hover:border-blue-400 hover:bg-slate-50'
              }`}
            >
              <Upload className="w-4 h-4 mx-auto text-blue-600 mb-1" />
              <p className="text-xs font-semibold text-slate-800">
                {uploading ? 'Parsing & indexing...' : 'Upload Documents'}
              </p>
              <p className="text-[11px] text-slate-500">PDF, DOCX, CSV, MD, TXT</p>
              <input
                type="file"
                multiple
                className="hidden"
                accept=".pdf,.docx,.csv,.tsv,.md,.markdown,.txt,.json"
                disabled={uploading}
                onChange={(e) => {
                  void handleFileUpload(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>

            <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoVersion}
                onChange={(e) => setAutoVersion(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              Auto-version files with matching names
            </label>
          </div>

          {/* Documents List */}
          <div className="flex-1 overflow-y-auto min-h-0 flex flex-col divide-y divide-slate-200">
            <div className="p-3 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Your Documents ({documents.length})
                </h2>
                {scopedDocIds.length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      setScopedDocIds([]);
                      if (activeConvoId) {
                        await api.updateConversation(activeConvoId, { scopedDocumentIds: [] });
                      }
                    }}
                    className="text-[11px] text-blue-600 hover:underline cursor-pointer"
                  >
                    Clear scope ({scopedDocIds.length})
                  </button>
                )}
              </div>

              {documents.length === 0 ? (
                <p className="text-xs text-slate-500 py-3 text-center">
                  No documents uploaded yet.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {documents.map((doc) => {
                    const active = doc.activeVersion;
                    const isScoped = scopedDocIds.includes(doc.id);
                    return (
                      <div
                        key={doc.id}
                        className={`p-2.5 rounded-xl border transition ${
                          isScoped
                            ? 'border-blue-300 bg-blue-50/50'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            checked={isScoped}
                            onChange={() => void toggleDocScope(doc.id)}
                            title="Scope chat to this document"
                            className="mt-1 rounded border-slate-300 text-blue-600 cursor-pointer"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-semibold text-slate-900 truncate">
                                {doc.title}
                              </span>
                              {active && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold shrink-0">
                                  v{active.versionNumber}
                                </span>
                              )}
                            </div>
                            {active && (
                              <div className="flex items-center gap-2 text-[10px] text-slate-500 mt-0.5">
                                <span>{active.pageCount}p</span>
                                {active.tableCount > 0 && (
                                  <span className="inline-flex items-center gap-0.5 text-indigo-700 font-medium">
                                    <Table2 className="w-2.5 h-2.5" />
                                    {active.tableCount} table{active.tableCount > 1 ? 's' : ''}
                                  </span>
                                )}
                                <span>{active.chunkCount} chunks</span>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-end gap-1 mt-2 pt-1.5 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => void handleInspectDocument(doc.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-slate-600 hover:text-blue-700 hover:bg-blue-50 cursor-pointer"
                          >
                            <Eye className="w-3 h-3" />
                            Brief &amp; Tables
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteDocument(doc.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-slate-500 hover:text-red-700 hover:bg-red-50 cursor-pointer"
                            title="Permanently delete document"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Chat Threads */}
            <div className="p-3 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Chats ({conversations.length})
                </h2>
                <button
                  type="button"
                  onClick={() => void handleNewChat()}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  New
                </button>
              </div>

              <div className="space-y-1">
                {conversations.map((c) => (
                  <div
                    key={c.id}
                    className={`group flex items-center justify-between gap-1 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition ${
                      c.id === activeConvoId
                        ? 'bg-slate-900 text-white font-medium'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                    onClick={() => void openConversation(c.id)}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <MessageSquare className="w-3.5 h-3.5 shrink-0 opacity-75" />
                      <span className="truncate">{c.title}</span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteConversation(c.id);
                      }}
                      className={`p-1 rounded opacity-0 group-hover:opacity-100 transition cursor-pointer ${
                        c.id === activeConvoId
                          ? 'hover:bg-slate-700 text-slate-300'
                          : 'hover:bg-red-50 text-slate-400 hover:text-red-600'
                      }`}
                      title="Delete chat"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </aside>

        {/* Center Chat Area */}
        <main className="flex-1 flex flex-col min-w-0 min-h-0">
          {/* Scope / Status Banner */}
          <div className="px-5 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-slate-600 min-w-0">
              <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" />
              {scopedDocIds.length === 0 ? (
                <span>
                  Searching <strong className="text-slate-900">all {documents.length} active document(s)</strong> (superseded versions excluded)
                </span>
              ) : (
                <span className="truncate">
                  Scoped to <strong className="text-blue-700">{scopedDocIds.length} selected document(s)</strong>
                </span>
              )}
            </div>
          </div>

          {banner && (
            <div
              className={`mx-5 mt-3 px-3.5 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                banner.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : 'bg-blue-50 border-blue-200 text-blue-800'
              }`}
            >
              <span>{banner.text}</span>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="font-semibold hover:underline cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Messages */}
          <div className="flex-1 overflow-y-auto px-5 py-6 space-y-6">
            {messages.length === 0 ? (
              <div className="max-w-2xl mx-auto pt-8 text-center space-y-5">
                <div className="w-11 h-11 rounded-2xl bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center mx-auto">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-lg font-semibold text-slate-900">
                    Ask questions grounded in your documents
                  </h2>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    Every answer cites the exact document version, page, and table — and refuses
                    to guess when your files do not contain the answer.
                  </p>
                </div>

                {suggestedPrompts.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left pt-2">
                    {suggestedPrompts.map((item, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => void submitQuestion(item.question)}
                        className="p-3 rounded-xl bg-white border border-slate-200 hover:border-blue-300 hover:bg-blue-50/40 text-xs transition cursor-pointer"
                      >
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-blue-600 mb-1 truncate">
                          {item.docTitle}
                        </p>
                        <p className="text-slate-800 font-medium line-clamp-2">{item.question}</p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="max-w-3xl mx-auto space-y-5">
                {messages.map((msg) => {
                  if (msg.role === 'user') {
                    return (
                      <div key={msg.id} className="flex justify-end">
                        <div className="max-w-[80%] px-4 py-2.5 rounded-2xl bg-slate-900 text-white text-sm">
                          {msg.content}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={msg.id}
                      className={`rounded-2xl border p-4 space-y-3 ${
                        msg.abstained
                          ? 'bg-amber-50/70 border-amber-200'
                          : 'bg-white border-slate-200 shadow-2xs'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold">
                          {msg.abstained ? (
                            <span className="inline-flex items-center gap-1 text-amber-800">
                              <ShieldAlert className="w-4 h-4" />
                              Insufficient Evidence — Abstained
                            </span>
                          ) : msg.confidence === 'high' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700">
                              <CheckCircle2 className="w-4 h-4" />
                              Grounded Answer
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-blue-700">
                              <AlertTriangle className="w-4 h-4" />
                              Partial / Moderate Match
                            </span>
                          )}
                        </div>
                        {msg.providerUsed && (
                          <span className="text-[10px] text-slate-400">{msg.providerUsed}</span>
                        )}
                      </div>

                      <MarkdownWithCitations
                        content={msg.content}
                        citations={msg.citations}
                        onSelectCitation={(c) => {
                          setInspectedDoc(null);
                          setSelectedCitation(c);
                        }}
                      />

                      {msg.citations.length > 0 && (
                        <div className="pt-2.5 border-t border-slate-100">
                          <p className="text-[11px] font-semibold text-slate-500 mb-1.5">
                            Sources ({msg.citations.length}) — click to inspect exact snippet
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {msg.citations.map((c) => (
                              <button
                                key={`${msg.id}-${c.chunkId}`}
                                type="button"
                                onClick={() => {
                                  setInspectedDoc(null);
                                  setSelectedCitation(c);
                                }}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] cursor-pointer transition ${
                                  selectedCitation?.chunkId === c.chunkId
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-slate-50 hover:bg-blue-50 text-slate-700 border-slate-200 hover:border-blue-300'
                                }`}
                              >
                                <span className="font-bold">[{c.index}]</span>
                                <span className="truncate max-w-[160px]">{c.documentTitle}</span>
                                <span className="opacity-75">
                                  v{c.versionNumber} · p.{c.pageStart}
                                </span>
                                {c.blockType === 'table' && (
                                  <Table2 className="w-3 h-3 shrink-0" />
                                )}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                {sending && (
                  <div className="max-w-3xl mx-auto p-4 rounded-2xl border border-slate-200 bg-white text-xs text-slate-500">
                    Retrieving active document chunks and verifying citations...
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>
            )}
          </div>

          {/* Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitQuestion(input);
            }}
            className="p-4 bg-white border-t border-slate-200"
          >
            <div className="max-w-3xl mx-auto flex items-end gap-2">
              <textarea
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void submitQuestion(input);
                  }
                }}
                placeholder={
                  documents.length === 0
                    ? 'Upload a document on the left to start asking questions...'
                    : 'Ask a question about your documents (Enter to send, Shift+Enter for new line)...'
                }
                className="flex-1 resize-none px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                <Send className="w-4 h-4" />
                Ask
              </button>
            </div>
          </form>
        </main>

        {/* Right Drawer: Citation Evidence OR Document Brief */}
        {selectedCitation && (
          <CitationDrawer
            citation={selectedCitation}
            onClose={() => setSelectedCitation(null)}
            onInspectDocument={(docId) => void handleInspectDocument(docId)}
          />
        )}

        {(inspectedDoc || loadingInspector) && (
          <DocumentInspector
            document={
              inspectedDoc ?? {
                id: '',
                title: 'Loading...',
                normalizedName: '',
                activeVersionId: null,
                createdAt: '',
                updatedAt: '',
                activeVersion: null,
                versionCount: 0,
                versions: [],
                chunks: [],
              }
            }
            loading={loadingInspector}
            onClose={() => setInspectedDoc(null)}
            onAskQuestion={(q, docId) => {
              void submitQuestion(q, [docId]);
            }}
            onUploadNewVersion={handleUploadNewVersion}
            onDeleteOldVersion={handleDeleteOldVersion}
            onDeleteDocument={handleDeleteDocument}
          />
        )}
      </div>
    </div>
  );
}
