import type {
  ChatMessageDTO,
  ConversationDTO,
  ConversationDetailDTO,
  DocumentDTO,
  DocumentDetailDTO,
  SystemStatusDTO,
  UserDTO,
} from '@doculens/shared';

const API_BASE =
  (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/+$/, '');

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });

  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  }
  return data;
}

export const api = {
  getSystemStatus: () => request<SystemStatusDTO>('/api/system/status'),

  me: () => request<{ user: UserDTO }>('/api/auth/me'),
  signup: (body: { email: string; name: string; password: string }) =>
    request<{ user: UserDTO }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: { email: string; password: string }) =>
    request<{ user: UserDTO }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  deleteAccount: () => request<{ ok: boolean }>('/api/auth/account', { method: 'DELETE' }),

  listDocuments: () => request<{ documents: DocumentDTO[] }>('/api/documents'),
  getDocument: (id: string) => request<{ document: DocumentDetailDTO }>(`/api/documents/${id}`),
  uploadDocument: (params: { file: File; autoVersion?: boolean; documentId?: string; title?: string }) => {
    const form = new FormData();
    form.append('file', params.file);
    if (params.autoVersion !== undefined) {
      form.append('autoVersion', String(params.autoVersion));
    }
    if (params.documentId) {
      form.append('documentId', params.documentId);
    }
    if (params.title) {
      form.append('title', params.title);
    }
    return request<{ document: DocumentDTO; replacedPreviousVersion: boolean }>('/api/documents', {
      method: 'POST',
      body: form,
    });
  },
  uploadDocumentVersion: (documentId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ document: DocumentDTO; replacedPreviousVersion: boolean }>(
      `/api/documents/${documentId}/versions`,
      {
        method: 'POST',
        body: form,
      }
    );
  },
  deleteDocument: (id: string) =>
    request<{ ok: boolean }>(`/api/documents/${id}`, { method: 'DELETE' }),
  deleteDocumentVersion: (docId: string, versionId: string) =>
    request<{ ok: boolean }>(`/api/documents/${docId}/versions/${versionId}`, {
      method: 'DELETE',
    }),

  listConversations: () => request<{ conversations: ConversationDTO[] }>('/api/conversations'),
  createConversation: (body?: { title?: string; scopedDocumentIds?: string[] }) =>
    request<{ conversation: ConversationDTO }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  getConversation: (id: string) =>
    request<{ conversation: ConversationDetailDTO }>(`/api/conversations/${id}`),
  updateConversation: (id: string, body: { title?: string; scopedDocumentIds?: string[] }) =>
    request<{ conversation: ConversationDTO }>(`/api/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteConversation: (id: string) =>
    request<{ ok: boolean }>(`/api/conversations/${id}`, { method: 'DELETE' }),
  sendMessage: (conversationId: string, body: { content: string; scopedDocumentIds?: string[] }) =>
    request<{
      userMessage: ChatMessageDTO;
      assistantMessage: ChatMessageDTO;
      conversationTitle: string;
    }>(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
