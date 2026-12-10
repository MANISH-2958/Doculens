export interface UserDTO {
  id: string;
  email: string;
  name: string;
  createdAt: string;
}

export interface DocumentVersionDTO {
  id: string;
  documentId: string;
  versionNumber: number;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  pageCount: number;
  tableCount: number;
  chunkCount: number;
  summary: string;
  headings: string[];
  suggestedQuestions: string[];
  isActive: boolean;
  createdAt: string;
  supersededAt: string | null;
}

export interface DocumentDTO {
  id: string;
  title: string;
  normalizedName: string;
  activeVersionId: string | null;
  createdAt: string;
  updatedAt: string;
  activeVersion: DocumentVersionDTO | null;
  versionCount: number;
}

export interface DocumentDetailDTO extends DocumentDTO {
  versions: DocumentVersionDTO[];
  chunks: ChunkPreviewDTO[];
}

export interface ChunkPreviewDTO {
  id: string;
  chunkIndex: number;
  pageStart: number;
  pageEnd: number;
  sectionTitle: string | null;
  blockType: 'text' | 'table';
  content: string;
}

export interface CitationDTO {
  index: number;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNumber: number;
  pageStart: number;
  pageEnd: number;
  sectionTitle: string | null;
  blockType: 'text' | 'table';
  snippet: string;
  score: number;
}

export type AnswerConfidence = 'high' | 'medium' | 'abstained';

export interface ChatMessageDTO {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: CitationDTO[];
  confidence: AnswerConfidence | null;
  abstained: boolean;
  providerUsed: string | null;
  createdAt: string;
}

export interface ConversationDTO {
  id: string;
  title: string;
  scopedDocumentIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ConversationDetailDTO extends ConversationDTO {
  messages: ChatMessageDTO[];
}

export interface SystemStatusDTO {
  provider: 'openai' | 'gemini' | 'extractive';
  model: string;
  embeddingsMode: 'openai' | 'gemini' | 'local-lexical';
  hasExternalLlm: boolean;
}
