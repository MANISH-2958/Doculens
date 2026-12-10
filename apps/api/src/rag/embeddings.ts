import type { AppConfig } from '../config.js';

export function vectorToBuffer(vec: number[]): Buffer {
  const float32 = new Float32Array(vec);
  return Buffer.from(float32.buffer, float32.byteOffset, float32.byteLength);
}

export function bufferToVector(buf: Uint8Array | Buffer): Float32Array {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export async function embedTexts(
  texts: string[],
  config: AppConfig
): Promise<number[][] | null> {
  if (texts.length === 0) return [];
  if (config.llmProvider === 'openai' && config.openaiApiKey) {
    return embedWithOpenAi(texts, config);
  }
  if (config.llmProvider === 'gemini' && config.geminiApiKey) {
    return embedWithGemini(texts, config);
  }
  return null;
}

async function embedWithOpenAi(texts: string[], config: AppConfig): Promise<number[][] | null> {
  const results: number[][] = [];
  const batchSize = 64;

  try {
    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize).map((t) => t.slice(0, 8000));
      const resp = await fetch(`${config.openaiBaseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.openaiApiKey}`,
        },
        body: JSON.stringify({
          model: config.openaiEmbedModel,
          input: batch,
        }),
      });
      if (!resp.ok) {
        return null;
      }
      const data = (await resp.json()) as {
        data?: Array<{ index: number; embedding: number[] }>;
      };
      if (!data.data) return null;
      const sorted = [...data.data].sort((a, b) => a.index - b.index);
      for (const item of sorted) {
        results.push(item.embedding);
      }
    }
    return results;
  } catch {
    return null;
  }
}

async function embedWithGemini(texts: string[], config: AppConfig): Promise<number[][] | null> {
  const results: number[][] = [];
  const batchSize = 50;

  try {
    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize).map((t) => t.slice(0, 8000));
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        config.geminiEmbedModel
      )}:batchEmbedContents?key=${encodeURIComponent(config.geminiApiKey)}`;

      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests: batch.map((text) => ({
            model: `models/${config.geminiEmbedModel}`,
            content: { parts: [{ text }] },
          })),
        }),
      });
      if (!resp.ok) {
        return null;
      }
      const data = (await resp.json()) as {
        embeddings?: Array<{ values: number[] }>;
      };
      if (!data.embeddings) return null;
      for (const emb of data.embeddings) {
        results.push(emb.values);
      }
    }
    return results;
  } catch {
    return null;
  }
}
