/**
 * ai-tokenizer
 * Token counting and management for LLMs
 * 
 * @packageDocumentation
 */

import { encoding_for_model, get_encoding, Tiktoken } from 'tiktoken';

// ============================================================================
// Types
// ============================================================================

export interface Message {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface TruncateOptions {
  maxTokens: number;
  model?: string;
  strategy?: 'end' | 'start' | 'middle';
  ellipsis?: string;
}

export interface TokenBudget {
  total: number;
  system: number;
  context: number;
  response: number;
}

export interface ChunkOptions {
  maxTokens: number;
  model?: string;
  overlap?: number;
}

export interface TokenStats {
  totalTokens: number;
  uniqueTokens: number;
  avgTokenLength: number;
  compressionRatio: number;
}

// ============================================================================
// Encoding Cache
// ============================================================================

const encodingCache = new Map<string, Tiktoken>();

function getEncoding(model: string): Tiktoken {
  if (encodingCache.has(model)) {
    return encodingCache.get(model)!;
  }

  try {
    const encoding = encoding_for_model(model as any);
    encodingCache.set(model, encoding);
    return encoding;
  } catch {
    // Fallback to cl100k_base for unknown models
    if (!encodingCache.has('cl100k_base')) {
      encodingCache.set('cl100k_base', get_encoding('cl100k_base'));
    }
    return encodingCache.get('cl100k_base')!;
  }
}

// ============================================================================
// Core Functions
// ============================================================================

/**
 * Count tokens in text
 */
export function countTokens(text: string, model = 'gpt-4'): number {
  const encoding = getEncoding(model);
  return encoding.encode(text).length;
}

/**
 * Count tokens in chat messages (includes message overhead)
 */
export function countMessageTokens(messages: Message[], model = 'gpt-4'): number {
  const encoding = getEncoding(model);
  let tokens = 0;

  for (const message of messages) {
    tokens += 4; // message overhead (role, content markers)
    tokens += encoding.encode(message.role).length;
    tokens += encoding.encode(message.content).length;
  }

  tokens += 2; // priming tokens
  return tokens;
}

/**
 * Tokenize text into token IDs
 */
export function tokenize(text: string, model = 'gpt-4'): number[] {
  const encoding = getEncoding(model);
  return Array.from(encoding.encode(text));
}

/**
 * Convert token IDs back to text
 */
export function detokenize(tokens: number[], model = 'gpt-4'): string {
  const encoding = getEncoding(model);
  const bytes = encoding.decode(new Uint32Array(tokens));
  return new TextDecoder().decode(bytes);
}

// ============================================================================
// Truncation
// ============================================================================

/**
 * Truncate text to fit within token limit
 */
export function truncateToTokens(text: string, options: TruncateOptions): string {
  const { maxTokens, model = 'gpt-4', strategy = 'end', ellipsis = '...' } = options;

  const tokens = tokenize(text, model);
  if (tokens.length <= maxTokens) return text;

  const ellipsisTokens = tokenize(ellipsis, model);
  const availableTokens = maxTokens - ellipsisTokens.length;

  if (availableTokens <= 0) return ellipsis.slice(0, maxTokens);

  switch (strategy) {
    case 'end':
      return detokenize(tokens.slice(0, availableTokens), model) + ellipsis;

    case 'start':
      return ellipsis + detokenize(tokens.slice(-availableTokens), model);

    case 'middle': {
      const halfTokens = Math.floor(availableTokens / 2);
      const start = detokenize(tokens.slice(0, halfTokens), model);
      const end = detokenize(tokens.slice(-halfTokens), model);
      return start + ellipsis + end;
    }

    default:
      return detokenize(tokens.slice(0, availableTokens), model) + ellipsis;
  }
}

/**
 * Truncate messages to fit within token limit (keeps most recent)
 */
export function truncateMessages(
  messages: Message[],
  maxTokens: number,
  model = 'gpt-4'
): Message[] {
  const result: Message[] = [];
  let totalTokens = 2; // priming tokens

  // Always keep system message first
  const systemMessage = messages.find(m => m.role === 'system');
  if (systemMessage) {
    const systemTokens = countTokens(systemMessage.content, model) + 4;
    totalTokens += systemTokens;
    result.push(systemMessage);
  }

  // Add messages from most recent, stop when limit reached
  const nonSystemMessages = messages.filter(m => m.role !== 'system').reverse();
  const toAdd: Message[] = [];

  for (const message of nonSystemMessages) {
    const messageTokens = countTokens(message.content, model) + 4;
    if (totalTokens + messageTokens > maxTokens) break;
    totalTokens += messageTokens;
    toAdd.unshift(message);
  }

  return [...result, ...toAdd];
}

// ============================================================================
// Budget Management
// ============================================================================

/**
 * Allocate token budget across system, context, and response
 */
export function allocateBudget(
  totalBudget: number,
  options?: {
    systemRatio?: number;
    contextRatio?: number;
    responseRatio?: number;
    minResponse?: number;
  }
): TokenBudget {
  const {
    systemRatio = 0.1,
    contextRatio = 0.6,
    responseRatio = 0.3,
    minResponse = 500,
  } = options || {};

  const total = Math.floor(totalBudget);
  const system = Math.floor(total * systemRatio);
  const response = Math.max(Math.floor(total * responseRatio), minResponse);
  const context = total - system - response;

  return { total, system, context, response };
}

/**
 * Token budget manager class
 */
export class BudgetManager {
  private budget: TokenBudget;
  private used: { system: number; context: number } = { system: 0, context: 0 };
  private model: string;

  constructor(totalBudget: number, model = 'gpt-4') {
    this.budget = allocateBudget(totalBudget);
    this.model = model;
  }

  addSystemPrompt(text: string): boolean {
    const tokens = countTokens(text, this.model);
    if (this.used.system + tokens > this.budget.system) return false;
    this.used.system += tokens;
    return true;
  }

  addContext(text: string): boolean {
    const tokens = countTokens(text, this.model);
    if (this.used.context + tokens > this.budget.context) return false;
    this.used.context += tokens;
    return true;
  }

  getRemainingContext(): number {
    return this.budget.context - this.used.context;
  }

  getMaxResponseTokens(): number {
    return this.budget.response;
  }

  getUsage() {
    return {
      budget: this.budget,
      used: this.used,
      remaining: {
        system: this.budget.system - this.used.system,
        context: this.budget.context - this.used.context,
        response: this.budget.response,
      },
    };
  }

  reset(): void {
    this.used = { system: 0, context: 0 };
  }
}

// ============================================================================
// Chunking
// ============================================================================

/**
 * Split text into chunks that fit within token limit
 */
export function chunkText(text: string, options: ChunkOptions): string[] {
  const { maxTokens, model = 'gpt-4', overlap = 0 } = options;

  const tokens = tokenize(text, model);
  const chunks: string[] = [];

  for (let i = 0; i < tokens.length; i += maxTokens - overlap) {
    const chunkTokens = tokens.slice(i, i + maxTokens);
    chunks.push(detokenize(chunkTokens, model));
  }

  return chunks;
}

/**
 * Split text by sentences, respecting token limit
 */
export function chunkBySentence(text: string, maxTokens: number, model = 'gpt-4'): string[] {
  const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];
  const chunks: string[] = [];
  let currentChunk = '';
  let currentTokens = 0;

  for (const sentence of sentences) {
    const sentenceTokens = countTokens(sentence, model);

    if (currentTokens + sentenceTokens > maxTokens && currentChunk) {
      chunks.push(currentChunk.trim());
      currentChunk = sentence;
      currentTokens = sentenceTokens;
    } else {
      currentChunk += sentence;
      currentTokens += sentenceTokens;
    }
  }

  if (currentChunk.trim()) {
    chunks.push(currentChunk.trim());
  }

  return chunks;
}

/**
 * Split text by paragraphs, respecting token limit
 */
export function chunkByParagraph(text: string, maxTokens: number, model = 'gpt-4'): string[] {
  const paragraphs = text.split(/\n\n+/);
  const chunks: string[] = [];
  let currentChunk = '';
  let currentTokens = 0;

  for (const paragraph of paragraphs) {
    const paragraphTokens = countTokens(paragraph, model);

    if (currentTokens + paragraphTokens > maxTokens && currentChunk) {
      chunks.push(currentChunk.trim());
      currentChunk = paragraph;
      currentTokens = paragraphTokens;
    } else {
      currentChunk += (currentChunk ? '\n\n' : '') + paragraph;
      currentTokens += paragraphTokens;
    }
  }

  if (currentChunk.trim()) {
    chunks.push(currentChunk.trim());
  }

  return chunks;
}

// ============================================================================
// Statistics
// ============================================================================

/**
 * Analyze text and return token statistics
 */
export function analyzeText(text: string, model = 'gpt-4'): TokenStats {
  const tokens = tokenize(text, model);
  const uniqueTokens = new Set(tokens).size;
  const avgTokenLength = text.length / tokens.length;
  const compressionRatio = tokens.length / text.length;

  return {
    totalTokens: tokens.length,
    uniqueTokens,
    avgTokenLength,
    compressionRatio,
  };
}

/**
 * Compare token counts across models
 */
export function compareModels(text: string, models: string[]): Record<string, number> {
  const result: Record<string, number> = {};

  for (const model of models) {
    result[model] = countTokens(text, model);
  }

  return result;
}

// ============================================================================
// Model Info
// ============================================================================

export const MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  'gpt-4-turbo': 128000,
  'gpt-4-turbo-preview': 128000,
  'gpt-4': 8192,
  'gpt-4-32k': 32768,
  'gpt-3.5-turbo': 16385,
  'gpt-3.5-turbo-16k': 16385,
  'claude-3-opus': 200000,
  'claude-3-sonnet': 200000,
  'claude-3-haiku': 200000,
  'claude-3-5-sonnet': 200000,
  'gemini-pro': 32000,
  'gemini-1.5-pro': 1000000,
  'mistral-large': 32000,
  'mistral-medium': 32000,
  'llama-2-70b': 4096,
  'llama-2-13b': 4096,
};

/**
 * Get context window size for a model
 */
export function getContextWindow(model: string): number {
  // Direct match
  if (MODEL_CONTEXT_WINDOWS[model]) {
    return MODEL_CONTEXT_WINDOWS[model];
  }

  // Partial match
  for (const [key, value] of Object.entries(MODEL_CONTEXT_WINDOWS)) {
    if (model.includes(key) || key.includes(model)) {
      return value;
    }
  }

  // Default
  return 4096;
}

/**
 * Check if text fits in model's context window
 */
export function fitsInContext(text: string, model: string, reserveTokens = 0): boolean {
  const tokens = countTokens(text, model);
  const contextWindow = getContextWindow(model);
  return tokens + reserveTokens <= contextWindow;
}
