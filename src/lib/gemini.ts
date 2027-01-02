import dns from 'node:dns/promises';
import net from 'node:net';
import { GenerateContentResponse, GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import ExcelJS from 'exceljs';

export class GeminiServiceError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number = 500) {
    super(message);
    this.statusCode = statusCode;
  }
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
  if (!apiKey || apiKey === 'No key selected' || apiKey.trim() === '') {
    return null;
  }
  try {
    return new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  } catch {
    return null;
  }
}
let cachedAudioClient: { key: string; client: GoogleGenAI } | null = null;

function getAudioGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
  if (!apiKey || apiKey === 'No key selected' || apiKey.trim() === '') {
    return null;
  }
  const trimmed = apiKey.trim();
  if (cachedAudioClient && cachedAudioClient.key === trimmed) {
    return cachedAudioClient.client;
  }
  try {
    // Audio transcription (gemini-3.5-transcribe) requires v1beta on @google/genai >= 3.0.0.
    const client = new GoogleGenAI({
      apiKey: trimmed,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedAudioClient = { key: trimmed, client };
    return client;
  } catch {
    return null;
  }
}
function normalizeMimeType(rawMime: string, filename: string): string {
  const lowerMime = (rawMime || '').trim().toLowerCase();
  const lowerName = (filename || '').trim().toLowerCase();

  if (lowerMime === 'image/jpg') return 'image/jpeg';
  if (lowerMime && lowerMime !== 'application/octet-stream') return lowerMime;

  if (lowerName.endsWith('.png')) return 'image/png';
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'image/jpeg';
  if (lowerName.endsWith('.webp')) return 'image/webp';
  if (lowerName.endsWith('.gif')) return 'image/gif';
  if (lowerName.endsWith('.pdf')) return 'application/pdf';
  if (lowerName.endsWith('.csv')) return 'text/csv';
  if (lowerName.endsWith('.xlsx')) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  return 'image/png';
}

interface ExtractedPdfPage {
  num: number;
  text: string;
}

interface ExtractedPdfContent {
  text: string;
  pages: ExtractedPdfPage[];
  hasMeaningfulText: boolean;
}

interface RenderedPdfPageImage {
  pageNumber: number;
  mimeType: 'image/png';
  base64Data: string;
}

function stripPdfPageMarkers(raw: string): string {
  return (raw || '')
    .replace(/---\s*Page\s+\d+(?:\s+of\s+\d+)?\s*---/gi, '')
    .replace(/--\s*\d+\s+of\s+\d+\s*--/gi, '')
    .replace(/\[Structured Table Data[^\]]*\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function parsePdfContent(buffer: Buffer): Promise<ExtractedPdfContent> {
  // Import PDF processing only when needed; the serverless voice API must not load PDF.js on startup.
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: buffer });
  try {
    const textResult = await parser.getText({
      pageJoiner: '--- Page page_number of total_number ---',
    });

    // Extract structured tables per page for multi-column calendars/timetables
    const tablesByPage = new Map<number, string>();
    try {
      const tableResult = await parser.getTable();
      for (const pageTbl of tableResult.pages || []) {
        if (!pageTbl.tables || pageTbl.tables.length === 0) continue;
        const rowsText: string[] = [];
        for (const table of pageTbl.tables) {
          for (const row of table) {
            const cells = (row || []).map((cell) =>
              String(cell ?? '')
                .replace(/\s+/g, ' ')
                .trim()
            );
            if (cells.some(Boolean)) {
              rowsText.push(cells.join(' | '));
            }
          }
          rowsText.push('');
        }
        const joined = rowsText.join('\n').trim();
        if (joined) {
          tablesByPage.set(pageTbl.num, joined);
        }
      }
    } catch {
      // PDFs without vector table lines still yield full text from getText()
    }

    const pages: ExtractedPdfPage[] = (textResult.pages || [])
      .map((p) => {
        const body = stripPdfPageMarkers(p.text || '') ? (p.text || '').trim() : '';
        const tbl = tablesByPage.get(p.num) || '';
        const combined = tbl
          ? body
            ? `${body}\n\n[Structured Table Data - Page ${p.num}]\n${tbl}`
            : `[Structured Table Data - Page ${p.num}]\n${tbl}`
          : body;
        return {
          num: p.num,
          text: combined.trim(),
        };
      })
      .filter((p) => stripPdfPageMarkers(p.text).length > 0);

    const fullText = pages
      .map((p) => `--- Page ${p.num} ---\n${p.text}`)
      .join('\n\n')
      .trim();

    const fallbackRaw = (textResult.text || '').trim();
    const resolvedText = fullText || (stripPdfPageMarkers(fallbackRaw).length > 0 ? fallbackRaw : '');
    const cleanAlphaNum = stripPdfPageMarkers(resolvedText).replace(/[^a-zA-Z0-9]/g, '');

    return {
      text: resolvedText,
      pages,
      hasMeaningfulText: cleanAlphaNum.length >= 25,
    };
  } catch (err) {
    console.error('PDF extraction failed:', err);
    return { text: '', pages: [], hasMeaningfulText: false };
  } finally {
    await parser.destroy().catch(() => {});
  }
}

async function renderPdfPageImages(
  buffer: Buffer,
  options?: { maxPages?: number; scale?: number }
): Promise<RenderedPdfPageImage[]> {
  const maxPages = options?.maxPages ?? 12;
  const scale = options?.scale ?? 1.75;
  // Import PDF processing only when needed; the serverless voice API must not load PDF.js on startup.
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: buffer });
  try {
    const ss = await parser.getScreenshot({ scale });
    const results: RenderedPdfPageImage[] = [];
    for (const page of (ss.pages || []).slice(0, maxPages)) {
      const dataUrl = page.dataUrl || '';
      const comma = dataUrl.indexOf(',');
      const base64Data = comma >= 0 ? dataUrl.slice(comma + 1) : '';
      if (base64Data) {
        results.push({
          pageNumber: page.pageNumber || results.length + 1,
          mimeType: 'image/png',
          base64Data,
        });
      }
    }
    return results;
  } catch (err) {
    console.error('PDF page rendering failed:', err);
    return [];
  } finally {
    await parser.destroy().catch(() => {});
  }
}

async function runLocalOcrOnImages(
  images: Array<{ pageNumber?: number; base64Data: string }>
): Promise<ExtractedPdfPage[]> {
  if (images.length === 0) return [];
  const tesseract = await import('tesseract.js');
  const worker = await tesseract.createWorker('eng');
  const ocrPages: ExtractedPdfPage[] = [];
  try {
    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      const buf = Buffer.from(img.base64Data, 'base64');
      const result = await worker.recognize(buf);
      const text = (result?.data?.text || '').trim();
      if (text) {
        ocrPages.push({
          num: img.pageNumber || i + 1,
          text,
        });
      }
    }
    return ocrPages;
  } catch (err) {
    console.error('Local OCR failed:', err);
    return ocrPages;
  } finally {
    await worker.terminate().catch(() => {});
  }
}

function parseUpstreamError(err: unknown): { code: number; message: string; transient: boolean } {
  const rawMsg = err instanceof Error ? err.message : String(err || 'Unknown error');
  let code =
    err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
      ? err.status
      : 500;
  let message = rawMsg;

  const jsonStart = rawMsg.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(rawMsg.slice(jsonStart));
      const inner = parsed?.error || parsed;
      if (typeof inner?.code === 'number') code = inner.code;
      if (typeof inner?.message === 'string') message = inner.message;
    } catch {
      // Keep rawMsg if not valid JSON
    }
  }

  const lower = message.toLowerCase();
  const is404 = code === 404 || lower.includes('not_found') || lower.includes('is not found');
  const is503 = !is404 && (code === 503 || lower.includes('unavailable') || lower.includes('high demand'));
  const is429 = code === 429 || lower.includes('resource_exhausted') || lower.includes('rate');
  const is504 = code === 504 || lower.includes('timed out') || lower.includes('timeout');
  const is500 = code === 500 || code === 502;
  const isAuth =
    code === 401 ||
    code === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied');

  if (isAuth) {
    return {
      code,
      message: `Unable to authenticate document parsing with the configured Gemini API key (${message}). Check Settings > Secrets.`,
      transient: false,
    };
  }
  if (is404) {
    return {
      code: 404,
      message: `Model unavailable (${message}).`,
      transient: false,
    };
  }
  if (is504) {
    return {
      code: 504,
      message:
        'The Gemini service timed out while waiting for a response. Please try again in a moment, or add entries manually.',
      transient: true,
    };
  }
  if (is503) {
    return {
      code: 503,
      message:
        'The Gemini AI service is temporarily experiencing high demand. Please wait a few seconds and try again, or add entries manually.',
      transient: true,
    };
  }
  if (is429) {
    return {
      code: 429,
      message:
        'Rate limit reached for the Gemini AI service. Please wait a moment and try again, or add entries manually.',
      transient: true,
    };
  }

  return {
    code,
    message: is500
      ? `The Gemini service encountered a temporary error (${message}). Please try again.`
      : message,
    transient: is500,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new GeminiServiceError('Gemini request timed out', 504));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function stripReasoningAndFences(rawText: string): string {
  return (rawText || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export function extractJsonObjectOrArray(rawText: string): unknown {
  if (!rawText || !rawText.trim()) return [];
  const cleaned = stripReasoningAndFences(rawText);
  if (!cleaned) return [];

  try {
    return JSON.parse(cleaned);
  } catch {
    // Try extracting outermost JSON object or array
  }

  const firstObj = cleaned.indexOf('{');
  const firstArr = cleaned.indexOf('[');
  if (firstObj >= 0 && (firstArr < 0 || firstObj < firstArr)) {
    const lastObj = cleaned.lastIndexOf('}');
    if (lastObj > firstObj) {
      try {
        return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
      } catch {
        // Fall through to object recovery
      }
    }
  }

  return extractJsonArrayFromResponse(cleaned);
}

export function extractJsonArrayFromResponse(rawText: string): unknown[] {
  if (!rawText || !rawText.trim()) return [];
  const cleaned = stripReasoningAndFences(rawText);
  if (!cleaned) return [];

  const tryUnwrap = (val: unknown): unknown[] | null => {
    if (Array.isArray(val)) return val;
    if (val && typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      if (Array.isArray(obj.entries)) return obj.entries;
      for (const v of Object.values(obj)) {
        if (Array.isArray(v)) return v;
      }
    }
    return null;
  };

  try {
    const parsed = JSON.parse(cleaned);
    const arr = tryUnwrap(parsed);
    if (arr) return arr;
  } catch {
    // Fall through to bracket / partial recovery
  }

  const firstBracket = cleaned.indexOf('[');
  const lastBracket = cleaned.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    try {
      const sliced = cleaned.slice(firstBracket, lastBracket + 1);
      const parsed = JSON.parse(sliced);
      const arr = tryUnwrap(parsed);
      if (arr) return arr;
    } catch {
      // Fall through to object-by-object recovery
    }
  }

  // Recover complete JSON objects from a potentially truncated array
  const recovered: unknown[] = [];
  let inString = false;
  let escapeNext = false;
  let depth = 0;
  let objStart = -1;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && objStart >= 0) {
          try {
            const obj = JSON.parse(cleaned.slice(objStart, i + 1));
            recovered.push(obj);
          } catch {
            // Skip malformed fragment
          }
          objStart = -1;
        }
      }
    }
  }

  return recovered;
}

function getGroqApiKey(): string | null {
  const candidates = [
    process.env.GROQ_API_KEY,
    process.env.Groq,
    process.env.GROQ,
    process.env.GROQ_KEY,
    process.env.groq_api_key,
    process.env.Gorq,
    process.env.GORQ,
    process.env.gorq,
    process.env.GORQ_API_KEY,
  ];
  for (const val of candidates) {
    if (val && val.trim() && val.trim() !== 'No key selected') {
      return val.trim();
    }
  }
  for (const [envKey, val] of Object.entries(process.env)) {
    if (/^(groq|gorq)(_api)?(_key)?$/i.test(envKey) && val && val.trim() && val.trim() !== 'No key selected') {
      return val.trim();
    }
  }
  return null;
}

interface ParsedGroqInput {
  text: string;
  imageDataUrls: string[];
}

function extractGroqInput(
  contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents']
): ParsedGroqInput {
  const textParts: string[] = [];
  const imageDataUrls: string[] = [];

  const pushPart = (part: unknown) => {
    if (!part) return;
    if (typeof part === 'string') {
      if (part.trim()) textParts.push(part);
      return;
    }
    if (typeof part === 'object') {
      const obj = part as Record<string, unknown>;
      if (typeof obj.text === 'string' && obj.text.trim()) {
        textParts.push(obj.text);
      }
      if (obj.inlineData && typeof obj.inlineData === 'object') {
        const inline = obj.inlineData as Record<string, unknown>;
        const mime = typeof inline.mimeType === 'string' ? inline.mimeType : '';
        const data = typeof inline.data === 'string' ? inline.data : '';
        if (mime.startsWith('image/') && data) {
          imageDataUrls.push(`data:${mime};base64,${data}`);
        }
      }
    }
  };

  if (typeof contents === 'string') {
    pushPart(contents);
  } else if (Array.isArray(contents)) {
    for (const item of contents) pushPart(item);
  } else if (contents && typeof contents === 'object' && 'parts' in contents) {
    const parts = (contents as { parts?: unknown[] }).parts || [];
    for (const p of parts) pushPart(p);
  }

  return {
    text: textParts.join('\n\n').trim() || 'Extract the requested data as valid JSON.',
    imageDataUrls,
  };
}

const GROQ_MODELS_CACHE_TTL_MS = 10 * 60 * 1000;
let groqModelsCache: {
  keyFingerprint: string;
  fetchedAt: number;
  models: string[];
  unavailable: Set<string>;
} | null = null;

function isExcludedGroqModel(id: string): boolean {
  const lower = id.toLowerCase();
  return (
    lower.includes('whisper') ||
    lower.includes('orpheus') ||
    lower.includes('tts') ||
    lower.includes('playai') ||
    lower.includes('distil-whisper') ||
    lower.includes('guard') ||
    lower.includes('safeguard') ||
    lower.includes('embed') ||
    lower.includes('rerank') ||
    lower.includes('moderation') ||
    lower.includes('compound')
  );
}

function isLikelyGroqVisionModel(id: string): boolean {
  const lower = id.toLowerCase();
  return (
    lower.includes('qwen3.8') ||
    lower.includes('qwen3.7') ||
    lower.includes('qwen3.6') ||
    lower.includes('qwen3.5') ||
    lower.includes('-vl-') ||
    lower.includes('-vl') ||
    lower.includes('vision') ||
    lower.includes('pixtral') ||
    lower.includes('llava') ||
    lower.includes('llama-4-scout') ||
    lower.includes('llama-4-maverick')
  );
}

function rankGroqModel(id: string, preferredOrder: string[]): number {
  const lower = id.toLowerCase();
  const exactIdx = preferredOrder.findIndex((p) => p.toLowerCase() === lower);
  if (exactIdx >= 0) return exactIdx;
  const prefixIdx = preferredOrder.findIndex((p) => lower.includes(p.toLowerCase()));
  if (prefixIdx >= 0) return preferredOrder.length + prefixIdx;
  if (lower.includes('120b') || lower.includes('70b')) return preferredOrder.length * 2;
  if (lower.includes('32b') || lower.includes('27b') || lower.includes('20b')) {
    return preferredOrder.length * 2 + 1;
  }
  return preferredOrder.length * 3;
}

async function getAvailableGroqModels(groqKey: string, hasImages: boolean): Promise<string[]> {
  const keyFingerprint = groqKey.slice(0, 8) + ':' + groqKey.slice(-4);
  const now = Date.now();

  if (
    !groqModelsCache ||
    groqModelsCache.keyFingerprint !== keyFingerprint ||
    now - groqModelsCache.fetchedAt > GROQ_MODELS_CACHE_TTL_MS
  ) {
    let discovered: string[] = [];
    try {
      const res = await withTimeout(
        fetch('https://api.groq.com/openai/v1/models', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${groqKey}`,
          },
        }),
        10000
      );

      if (res.status === 401 || res.status === 403) {
        const errText = await res.text().catch(() => '');
        throw new GeminiServiceError(
          `Groq API authentication failed (${errText || res.status}). Please verify your "Groq" secret in Settings > Secrets.`,
          401
        );
      }

      if (res.ok) {
        const data = (await res.json()) as { data?: Array<{ id?: string; active?: boolean }> };
        discovered = (data.data || [])
          .filter((m) => m && typeof m.id === 'string' && m.active !== false)
          .map((m) => m.id!.trim())
          .filter((id) => id.length > 0 && !isExcludedGroqModel(id));
      }
    } catch (err) {
      if (err instanceof GeminiServiceError && err.statusCode === 401) {
        throw err;
      }
      // Fall back to curated 2026 defaults if /models lookup is unreachable
    }

    groqModelsCache = {
      keyFingerprint,
      fetchedAt: now,
      models: discovered,
      unavailable: new Set<string>(),
    };
  }

  const unavailable = groqModelsCache.unavailable;
  const liveModels = groqModelsCache.models.filter((id) => !unavailable.has(id));

  if (hasImages) {
    const preferredVision = [
      'qwen/qwen3.8-27b',
      'qwen/qwen3-vl-32b-instruct',
      'meta-llama/llama-4-scout-17b-16e-instruct',
      'meta-llama/llama-4-maverick-17b-128e-instruct',
    ];
    if (liveModels.length > 0) {
      const visionModels = liveModels
        .filter(isLikelyGroqVisionModel)
        .sort((a, b) => rankGroqModel(a, preferredVision) - rankGroqModel(b, preferredVision));
      if (visionModels.length > 0) {
        return visionModels.slice(0, 4);
      }
      throw new GeminiServiceError(
        `Your Groq API key currently has no vision-capable model enabled (available models: ${liveModels.slice(0, 6).join(', ')}). Please upload a text-selectable PDF, Excel/CSV file, or paste the text directly.`,
        422
      );
    }
    return preferredVision.filter((id) => !unavailable.has(id));
  }

  const preferredText = [
    'openai/gpt-oss-120b',
    'qwen/qwen3.8-27b',
    'openai/gpt-oss-20b',
    'llama-3.3-70b-versatile',
    'qwen/qwen3-32b',
    'qwen/qwen3-vl-32b-instruct',
  ];

  if (liveModels.length > 0) {
    const sorted = [...liveModels].sort(
      (a, b) => rankGroqModel(a, preferredText) - rankGroqModel(b, preferredText)
    );
    return sorted.slice(0, 4);
  }

  return preferredText.filter((id) => !unavailable.has(id));
}

async function callGroqAPI(
  contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'],
  systemInstruction: string
): Promise<string> {
  const groqKey = getGroqApiKey();
  if (!groqKey) return '';

  const { text, imageDataUrls } = extractGroqInput(contents);
  const hasImages = imageDataUrls.length > 0;
  const models = await getAvailableGroqModels(groqKey, hasImages);

  if (models.length === 0) {
    throw new GeminiServiceError(
      'No compatible Groq models are available for your API key. Please check your Groq account model access.',
      422
    );
  }

  const sysMsg = `${systemInstruction}\nIMPORTANT: Output ONLY a single valid JSON object (no markdown fences, no commentary).`;
  const userContent = hasImages
    ? [
        { type: 'text', text: `${text}\n\nRespond with a valid JSON object only.` },
        ...imageDataUrls.slice(0, 3).map((url) => ({
          type: 'image_url',
          image_url: { url },
        })),
      ]
    : `${text}\n\nRespond with a valid JSON object only.`;

  let lastErr: Error | null = null;

  for (const model of models) {
    const lowerModel = model.toLowerCase();
    const isQwen3 = lowerModel.includes('qwen3');
    let maxCompletionTokens = hasImages ? (isQwen3 ? 900 : 2048) : 4096;
    let includeTemperature = true;
    let reasoningEffort: string | null = isQwen3 ? 'none' : null;
    for (const useJsonMode of [true, false]) {
      const payload: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: sysMsg },
          { role: 'user', content: userContent },
        ],
        max_completion_tokens: maxCompletionTokens,
      };
      if (includeTemperature) {
        payload.temperature = 0.1;
      }
      if (reasoningEffort) {
        payload.reasoning_effort = reasoningEffort;
      }
      if (useJsonMode) {
        payload.response_format = { type: 'json_object' };
      }

      try {
        const res = await withTimeout(
          fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${groqKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
          }),
          45000
        );

        if (!res.ok) {
          const errText = await res.text();
          let errMsg = errText;
          try {
            const parsed = JSON.parse(errText);
            errMsg = parsed?.error?.message || errText;
          } catch {
            // keep raw text
          }

          if (res.status === 401 || res.status === 403) {
            throw new GeminiServiceError(
              `Groq API authentication failed (${errMsg}). Please verify your "Groq" secret in Settings > Secrets.`,
              401
            );
          }

          // Remember inaccessible/deprecated models so subsequent chunks skip them immediately
          if (
            res.status === 404 ||
            errMsg.toLowerCase().includes('model_not_found') ||
            errMsg.toLowerCase().includes('does not exist')
          ) {
            groqModelsCache?.unavailable.add(model);
            lastErr = new Error(`Groq ${model} (${res.status}): ${errMsg}`);
            break;
          }

          const lowerErr = errMsg.toLowerCase();
          // Retry same model with adjusted parameters on format/token/temperature/reasoning 400 errors
          if (
            useJsonMode &&
            res.status === 400 &&
            (lowerErr.includes('json') ||
              lowerErr.includes('response_format') ||
              lowerErr.includes('max_completion_tokens') ||
              lowerErr.includes('max_tokens') ||
              lowerErr.includes('temperature') ||
              lowerErr.includes('reasoning_effort'))
          ) {
            if (lowerErr.includes('max_completion_tokens') || lowerErr.includes('max_tokens')) {
              maxCompletionTokens = Math.min(maxCompletionTokens, 900);
            }
            if (lowerErr.includes('temperature')) {
              includeTemperature = false;
            }
            if (lowerErr.includes('reasoning_effort')) {
              reasoningEffort = null;
            }
            lastErr = new Error(`Groq ${model} parameter error: ${errMsg}`);
            continue;
          }

          // If rate limited (429), parse retry delay; wait only if brief, otherwise let caller fall back cleanly
          if (res.status === 429) {
            lastErr = new GeminiServiceError(
              `Groq rate limit reached (${errMsg}). Please wait a few seconds and retry.`,
              429
            );
            const retryMatch = errMsg.match(/try again in\s+([\d.]+)\s*(ms|s)/i);
            const parsedMs = retryMatch
              ? Number(retryMatch[1]) * (retryMatch[2].toLowerCase() === 's' ? 1000 : 1)
              : 0;
            if (parsedMs > 0 && parsedMs <= 6000) {
              await sleep(Math.ceil(parsedMs) + 250);
            }
            break;
          }

          lastErr = new Error(`Groq ${model} (${res.status}): ${errMsg}`);
          break;
        }

        const json = (await res.json()) as {
          choices?: Array<{
            finish_reason?: string;
            message?: { content?: string; reasoning?: string };
          }>;
        };
        const choice = json?.choices?.[0];
        const content = choice?.message?.content?.trim() || '';
        if (content) return content;

        const reasoningFallback = choice?.message?.reasoning?.trim() || '';
        if (reasoningFallback && (reasoningFallback.includes('"entries"') || reasoningFallback.includes('{'))) {
          return reasoningFallback;
        }

        lastErr = new Error(
          `Groq ${model} returned an empty response${choice?.finish_reason ? ` (finish_reason=${choice.finish_reason})` : ''}.`
        );
      } catch (err) {
        if (err instanceof GeminiServiceError && err.statusCode === 401) {
          throw err;
        }
        lastErr = err instanceof Error ? err : new Error(String(err));
        if (!useJsonMode) break;
      }
    }
  }

  if (lastErr) {
    throw lastErr;
  }
  return '';
}

async function generateStructuredResult<T>(params: {
  ai?: GoogleGenAI | null;
  contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
  systemInstruction: string;
  responseSchema: Record<string, unknown>;
  normalizeResult: (rawParsed: unknown, rawText: string) => T | null;
}): Promise<T | null> {
  const ai = params.ai !== undefined ? params.ai : getGeminiClient();
  let lastParsedError: { code: number; message: string; transient: boolean } | null = null;
  let preferredTransientError: { code: number; message: string; transient: boolean } | null = null;

  if (ai) {
    const attempts: Array<{
      model: string;
      useSchema: boolean;
      delayMs: number;
      timeoutMs: number;
    }> = [
      { model: 'gemini-3.5-flash-lite', useSchema: true, delayMs: 0, timeoutMs: 35000 },
      { model: 'gemini-3.5-flash-lite', useSchema: false, delayMs: 1500, timeoutMs: 35000 },
    ];

    const startedAt = Date.now();
    const maxWallMs = 110000;

    for (const step of attempts) {
      const elapsed = Date.now() - startedAt;
      const remainingBudget = maxWallMs - elapsed;
      if (remainingBudget < 3500) break;

      if (step.delayMs > 0) {
        const jitter = Math.floor(Math.random() * 350);
        const waitMs = Math.min(step.delayMs + jitter, remainingBudget - 3000);
        if (waitMs > 0) {
          await sleep(waitMs);
        }
      }

      const attemptTimeout = Math.min(
        step.timeoutMs,
        Math.max(3500, maxWallMs - (Date.now() - startedAt))
      );

      try {
        const config: Record<string, unknown> = {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
        };
        if (step.model === 'gemini-4-hydrogen') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
        if (step.useSchema) {
          config.responseSchema = params.responseSchema;
        }

        const res: GenerateContentResponse = await withTimeout(
          ai.models.generateContent({
            model: step.model,
            contents: params.contents,
            config: config as Parameters<GoogleGenAI['models']['generateContent']>[0]['config'],
          }),
          attemptTimeout
        );

        const rawText = (res.text ?? '').trim();
        const rawParsed = extractJsonObjectOrArray(rawText);
        const normalized = params.normalizeResult(rawParsed, rawText);

        if (normalized !== null) {
          return normalized;
        }
      } catch (err) {
        const parsed = parseUpstreamError(err);
        lastParsedError = parsed;
        if (parsed.transient && !preferredTransientError) {
          preferredTransientError = parsed;
        }

        const isAuthError =
          parsed.code === 401 ||
          parsed.code === 403 ||
          parsed.message.toLowerCase().includes('api key');
        if (isAuthError) {
          break;
        }
      }
    }
  }

  // Secondary fallback: Groq (only used if Gemini is absent or failed)
  let groqError: Error | null = null;
  const groqKey = getGroqApiKey();
  if (groqKey) {
    try {
      const rawText = await callGroqAPI(params.contents, params.systemInstruction);
      if (rawText) {
        const rawParsed = extractJsonObjectOrArray(rawText);
        const normalized = params.normalizeResult(rawParsed, rawText);
        if (normalized !== null) {
          return normalized;
        }
      }
    } catch (err) {
      groqError = err instanceof Error ? err : new Error(String(err));
      if (groqError instanceof GeminiServiceError && groqError.statusCode === 429) {
        console.warn('Groq rate limit encountered:', groqError.message);
      } else {
        console.warn('Groq extraction fallback failed:', groqError.message);
      }
    }
  }

  const finalError = preferredTransientError || lastParsedError;
  if (finalError && finalError.code !== 503) {
    throw new GeminiServiceError(finalError.message, finalError.code);
  }
  if (groqError) {
    if (groqError instanceof GeminiServiceError) throw groqError;
    throw new GeminiServiceError(groqError.message, 500);
  }
  return null;
}

export interface ParsedTimetableEntry {
  subjectName: string;
  subjectCode: string;
  instructor: string;
  dayOfWeek: number; // 0=Sun..6=Sat
  startTime: string; // HH:MM
  endTime: string; // HH:MM
  room: string;
  sessionType: 'lecture' | 'lab' | 'tutorial';
}

export interface ParsedSubjectLegend {
  name: string;
  code: string;
  shortName: string;
  instructor: string;
}

export interface ParsedTimetableMetadata {
  collegeName: string;
  department: string;
  semester: string;
  section: string;
}

export interface ParsedTimetableDocumentResult {
  entries: ParsedTimetableEntry[];
  subjects: ParsedSubjectLegend[];
  metadata: ParsedTimetableMetadata;
}

export interface ParsedCalendarEntry {
  title: string;
  eventType:
    | 'public_holiday'
    | 'college_holiday'
    | 'semester_holiday'
    | 'exam'
    | 'internal_assessment'
    | 'special_working_day'
    | 'college_event'
    | 'vacation';
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  affectsAttendance: boolean;
  substituteDayOfWeek: number | null;
  description: string;
}

function getCellDisplayText(cell: ExcelJS.Cell): string {
  const val = cell.value;
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val instanceof Date) {
    if (val.getUTCFullYear() <= 1900) {
      return `${String(val.getUTCHours()).padStart(2, '0')}:${String(val.getUTCMinutes()).padStart(2, '0')}`;
    }
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'object') {
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((rt) => rt.text || '').join('').trim();
    }
    if ('result' in val && val.result !== undefined && val.result !== null) {
      return String(val.result).trim();
    }
    if ('text' in val && typeof val.text === 'string') {
      return val.text.trim();
    }
  }
  return cell.text?.trim() || '';
}

async function extractTextFromSpreadsheet(
  base64Data: string,
  mimeType: string,
  filename: string
): Promise<string> {
  const buffer = Buffer.from(base64Data, 'base64');
  const lower = filename.toLowerCase();

  if (mimeType === 'text/csv' || lower.endsWith('.csv') || lower.endsWith('.txt')) {
    const text = buffer.toString('utf-8').trim();
    if (!text) {
      throw new GeminiServiceError('The uploaded CSV/text file appears to be empty.', 400);
    }
    return text;
  }

  if (lower.endsWith('.xls') && !lower.endsWith('.xlsx')) {
    throw new GeminiServiceError(
      'Legacy .xls binary files are not supported directly. Please save the file as .xlsx, .csv, PDF, or upload a screenshot image.',
      400
    );
  }

  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new GeminiServiceError(
      'Unable to read this Excel workbook. Please ensure it is a valid .xlsx or .csv file, or upload a PDF/image instead.',
      400
    );
  }

  const lines: string[] = [];

  workbook.eachSheet((sheet) => {
    lines.push(`--- Sheet: ${sheet.name} ---`);
    sheet.eachRow((row, rowNum) => {
      const cells: string[] = [];
      let hasContent = false;
      row.eachCell({ includeEmpty: true }, (cell, colNum) => {
        const val = getCellDisplayText(cell);
        if (val) hasContent = true;
        cells.push(`[C${colNum}] ${val}`);
      });
      if (hasContent) {
        lines.push(`Row ${rowNum}: ${cells.join(' | ')}`);
      }
    });
  });

  if (lines.length === 0) {
    throw new GeminiServiceError('The uploaded spreadsheet appears to be empty.', 400);
  }
  return lines.join('\n');
}

function parseDayOfWeekValue(val: unknown): number {
  if (typeof val === 'number' && Number.isInteger(val)) {
    return Math.min(6, Math.max(0, val));
  }
  const s = String(val ?? '').trim().toLowerCase();
  if (/^[0-6]$/.test(s)) return Number(s);
  if (s.startsWith('sun')) return 0;
  if (s.startsWith('mon')) return 1;
  if (s.startsWith('tue')) return 2;
  if (s.startsWith('wed')) return 3;
  if (s.startsWith('thu')) return 4;
  if (s.startsWith('fri')) return 5;
  if (s.startsWith('sat')) return 6;
  return 1;
}

function normalizeTimetableResults(
  rawParsed: unknown,
  rawText: string
): ParsedTimetableDocumentResult | null {
  const rootObj =
    rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed)
      ? (rawParsed as Record<string, unknown>)
      : null;

  const metaRaw =
    rootObj?.metadata && typeof rootObj.metadata === 'object'
      ? (rootObj.metadata as Record<string, unknown>)
      : {};

  const metadata: ParsedTimetableMetadata = {
    collegeName: String(metaRaw.collegeName || '').trim(),
    department: String(metaRaw.department || '').trim(),
    semester: String(metaRaw.semester || '').trim(),
    section: String(metaRaw.section || '').trim(),
  };

  const rawSubjects = Array.isArray(rootObj?.subjects) ? rootObj.subjects : [];
  const subjects: ParsedSubjectLegend[] = rawSubjects
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
    .map((s) => ({
      name: String(s.name || s.subjectName || '').trim(),
      code: String(s.code || s.subjectCode || '').trim(),
      shortName: String(s.shortName || s.initials || s.alias || '').trim(),
      instructor: String(s.instructor || s.faculty || '').trim(),
    }))
    .filter((s) => s.name.length > 0);

  // Build quick lookup from legend (by lowercase name, shortName, or code)
  const legendLookup = new Map<string, ParsedSubjectLegend>();
  for (const leg of subjects) {
    legendLookup.set(leg.name.toLowerCase(), leg);
    if (leg.shortName) {
      const sn = leg.shortName.toLowerCase();
      legendLookup.set(sn, leg);
      if (sn === 'ds') legendLookup.set('dsa', leg);
      if (sn === 'dsa') legendLookup.set('ds', leg);
    }
    if (leg.code) {
      legendLookup.set(leg.code.toLowerCase(), leg);
    }
  }

  let rawEntries: unknown[] = [];
  if (Array.isArray(rootObj?.entries)) {
    rawEntries = rootObj.entries;
  } else if (Array.isArray(rawParsed)) {
    rawEntries = rawParsed;
  } else {
    rawEntries = extractJsonArrayFromResponse(rawText).filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const rec = item as Record<string, unknown>;
      return 'startTime' in rec || 'dayOfWeek' in rec || 'day' in rec;
    });
  }

  const entries: ParsedTimetableEntry[] = rawEntries
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      let name = String(item.subjectName || item.subject || item.course || '').trim();
      if (!name) return null;
      const lowerName = name.toLowerCase();
      if (
        lowerName === 'lunch' ||
        lowerName === 'lunch break' ||
        lowerName === 'tea break' ||
        lowerName === 'short break' ||
        lowerName === 'break' ||
        lowerName === 'recess'
      ) {
        return null;
      }

      const rawCode = String(item.subjectCode || item.code || '').trim();
      const matchedLegend =
        legendLookup.get(lowerName) ||
        (rawCode ? legendLookup.get(rawCode.toLowerCase()) : undefined);

      if (matchedLegend && lowerName === matchedLegend.shortName.toLowerCase()) {
        name = matchedLegend.name;
      }

      const sessRaw = String(item.sessionType || '').toLowerCase();
      const sessionType: 'lecture' | 'lab' | 'tutorial' =
        sessRaw === 'lab' || name.toLowerCase().includes('lab') || lowerName.includes('lab')
          ? 'lab'
          : sessRaw === 'tutorial'
          ? 'tutorial'
          : 'lecture';

      const startTime = normalizeTimeString(String(item.startTime || '09:00'));
      const rawEnd = item.endTime ? String(item.endTime).trim() : '';
      let endTime = rawEnd ? normalizeTimeString(rawEnd) : '';
      if (!endTime || endTime <= startTime) {
        const [sh, sm] = startTime.split(':').map(Number);
        endTime = `${String(Math.min(23, (sh || 0) + 1)).padStart(2, '0')}:${String(sm || 0).padStart(2, '0')}`;
      }

      return {
        subjectName: name,
        subjectCode: rawCode || matchedLegend?.code || '',
        instructor: String(item.instructor || item.faculty || '').trim() || matchedLegend?.instructor || '',
        dayOfWeek: parseDayOfWeekValue(item.dayOfWeek ?? item.day),
        startTime,
        endTime,
        room: String(item.room || '').trim(),
        sessionType,
      };
    })
    .filter((x): x is ParsedTimetableEntry => x !== null);

  if (entries.length === 0 && subjects.length === 0) {
    return null;
  }

  // Deduplicate exact identical slots while keeping distinct batch/room entries
  const seenKeys = new Set<string>();
  const uniqueEntries = entries.filter((e) => {
    const k = `${e.dayOfWeek}|${e.startTime}|${e.endTime}|${e.subjectName.toLowerCase()}|${e.room.toLowerCase()}`;
    if (seenKeys.has(k)) return false;
    seenKeys.add(k);
    return true;
  });

  // Ensure every grid subject also exists in the subjects summary list
  const seenSubjNames = new Set(subjects.map((s) => s.name.toLowerCase()));
  for (const e of uniqueEntries) {
    if (!seenSubjNames.has(e.subjectName.toLowerCase())) {
      seenSubjNames.add(e.subjectName.toLowerCase());
      subjects.push({
        name: e.subjectName,
        code: e.subjectCode,
        shortName: '',
        instructor: e.instructor,
      });
    }
  }

  return {
    entries: uniqueEntries,
    subjects,
    metadata,
  };
}

export async function parseTimetableDocument(params: {
  base64Data?: string;
  mimeType?: string;
  filename?: string;
  textContent?: string;
}): Promise<ParsedTimetableDocumentResult> {
  const filename = params.filename || 'timetable';
  if (/\.(docx?)$/i.test(filename)) {
    throw new GeminiServiceError(
      'Word documents (.doc/.docx) are not supported directly. Please save as PDF, take a screenshot image, or upload an .xlsx/.csv file.',
      400
    );
  }
  const mimeType = normalizeMimeType(params.mimeType || '', filename);
  const isSpreadsheet =
    mimeType.includes('spreadsheet') ||
    mimeType.includes('excel') ||
    mimeType === 'text/csv' ||
    /\.(xlsx|xls|csv|txt)$/i.test(filename);

  const prompt = `Extract the COMPLETE college timetable from this document into a JSON object with keys: "metadata", "subjects", and "entries".
1. "metadata": { collegeName, department, semester, section } read from the document header if present (otherwise empty strings).
2. "subjects": Array of EVERY subject listed in the subject/faculty legend table OR appearing on the timetable: { name, code, shortName, instructor }.
   - Map abbreviations/initials (like MAT, DS/DSA, DDCO, OS, EDC, JAVA, PYT LAB, SCR) to full subject names, codes (e.g. BMATA301, BCS302), and faculty names from the legend.
3. "entries": Array of EVERY scheduled class, lab, tutorial, MOOC, workshop, and pre-placement session across EVERY day row (MONDAY through SATURDAY/SUNDAY) and EVERY time column:
   { subjectName, subjectCode, instructor, dayOfWeek (0=Sun,1=Mon,2=Tue,3=Wed,4=Thu,5=Fri,6=Sat), startTime (24h HH:MM), endTime (24h HH:MM), room, sessionType ("lecture"|"lab"|"tutorial") }.
Strict completeness rules:
- Do NOT skip any row (especially FRIDAY and SATURDAY rows, evening slots, or workshops).
- If a cell spans multiple time columns (like 2-hour labs, NPTEL/MOOC, Pre-Placement Activities, or Technical Workshops), emit an entry with the full spanned startTime and endTime.
- Read sub-rows beneath class cells for room numbers (e.g. A 205, A 108, SH-2, A 211) and bottom notes (e.g. DS Lab: 305 A block, PYT lab: 210 A Block, DDCO lab: 505 A block).
- If a cell lists parallel batch labs (e.g. "DDCO LAB / PYT LAB"), include it cleanly (either as combined lab or split entries with batch room/instructor details).
- Convert all 12-hour times (e.g. 1:25PM, 2:15PM, 4:05 PM) to 24-hour HH:MM ("13:25", "14:15", "16:05").
- Only skip TEA BREAK and LUNCH cells.`;

  let textSource = params.textContent || '';
  let pdfHasMeaningfulText = false;
  const isPdfFile = mimeType === 'application/pdf' || filename.toLowerCase().endsWith('.pdf');
  if (!textSource && params.base64Data) {
    if (isSpreadsheet) {
      try {
        textSource = await extractTextFromSpreadsheet(params.base64Data, mimeType, filename);
      } catch {
        // ignore
      }
    } else if (isPdfFile) {
      const pdf = await parsePdfContent(Buffer.from(params.base64Data, 'base64'));
      textSource = pdf.text;
      pdfHasMeaningfulText = pdf.hasMeaningfulText;
    }
  }

  let contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
  if (textSource && textSource.trim() && !params.base64Data) {
    contents = `${prompt}\n\nTimetable text:\n${textSource.trim()}`;
  } else if (isSpreadsheet && params.base64Data) {
    const directEntries = await tryParseStructuredTimetableSpreadsheet(
      params.base64Data,
      mimeType,
      filename
    );
    if (directEntries.length > 0) {
      const seen = new Map<string, ParsedSubjectLegend>();
      for (const e of directEntries) {
        const key = e.subjectName.toLowerCase();
        if (!seen.has(key)) {
          seen.set(key, {
            name: e.subjectName,
            code: e.subjectCode,
            shortName: '',
            instructor: e.instructor,
          });
        }
      }
      return {
        entries: directEntries,
        subjects: Array.from(seen.values()),
        metadata: { collegeName: '', department: '', semester: '', section: '' },
      };
    }
    const sheetText = textSource || (await extractTextFromSpreadsheet(params.base64Data, mimeType, filename));
    contents = `${prompt}\n\nSpreadsheet content:\n${sheetText}`;
  } else if (params.base64Data) {
    const aiCheck = getGeminiClient();
    if (isPdfFile && !pdfHasMeaningfulText) {
      // Automatically render scanned PDF pages to PNG screenshots so Vision models can read them
      const pageImages = await renderPdfPageImages(Buffer.from(params.base64Data, 'base64'), {
        maxPages: 3,
        scale: 2.0,
      });
      if (pageImages.length > 0) {
        contents = {
          parts: [
            ...pageImages.map((img) => ({
              inlineData: { mimeType: img.mimeType, data: img.base64Data },
            })),
            { text: prompt },
          ],
        };
      } else if (!aiCheck && getGroqApiKey()) {
        throw new GeminiServiceError(
          'This PDF appears to be scanned and could not be rendered into page images automatically. Please upload a clear PNG/JPG screenshot of the timetable or paste the timetable text.',
          422
        );
      } else {
        contents = {
          parts: [
            { inlineData: { mimeType, data: params.base64Data } },
            { text: prompt },
          ],
        };
      }
    } else if (isPdfFile && textSource.trim() && !aiCheck && getGroqApiKey()) {
      contents = `${prompt}\n\nExtracted Document Text:\n${textSource.trim()}`;
    } else {
      const parts: Array<any> = [
        {
          inlineData: {
            mimeType,
            data: params.base64Data,
          },
        },
        { text: prompt },
      ];
      if (textSource && textSource.trim()) {
        parts.push({ text: `Extracted Document Text (for reference):\n${textSource.trim()}` });
      }
      contents = { parts };
    }
  } else {
    throw new GeminiServiceError('No timetable file or text content was provided.', 400);
  }

  const ai = getGeminiClient();
  const result = await generateStructuredResult<ParsedTimetableDocumentResult>({
    ai,
    contents,
    systemInstruction:
      'You are an exact college timetable OCR parser. Extract every single class, lab, workshop, subject legend row, faculty name, room number, and header detail without omitting any day or time slot.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        metadata: {
          type: Type.OBJECT,
          properties: {
            collegeName: { type: Type.STRING },
            department: { type: Type.STRING },
            semester: { type: Type.STRING },
            section: { type: Type.STRING },
          },
        },
        subjects: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              code: { type: Type.STRING },
              shortName: { type: Type.STRING },
              instructor: { type: Type.STRING },
            },
            required: ['name'],
          },
        },
        entries: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              subjectName: { type: Type.STRING },
              subjectCode: { type: Type.STRING },
              instructor: { type: Type.STRING },
              dayOfWeek: { type: Type.INTEGER },
              startTime: { type: Type.STRING },
              endTime: { type: Type.STRING },
              room: { type: Type.STRING },
              sessionType: { type: Type.STRING },
            },
            required: ['subjectName', 'dayOfWeek', 'startTime', 'endTime'],
          },
        },
      },
      required: ['entries'],
    },
    normalizeResult: normalizeTimetableResults,
  });

  if (result && result.entries.length > 0) {
    return result;
  }

  // Fallback heuristic extraction if Gemini service is temporarily overloaded
  if (textSource) {
    const lines = textSource.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const fallbackEntries: ParsedTimetableEntry[] = [];
    const subjectsMap = new Map<string, ParsedSubjectLegend>();

    for (const line of lines) {
      const lower = line.toLowerCase();
      if (lower.includes('lunch') || lower.includes('break') || lower.includes('recess')) continue;
      let dayOfWeek = 1;
      if (lower.includes('sun')) dayOfWeek = 0;
      else if (lower.includes('mon')) dayOfWeek = 1;
      else if (lower.includes('tue')) dayOfWeek = 2;
      else if (lower.includes('wed')) dayOfWeek = 3;
      else if (lower.includes('thu')) dayOfWeek = 4;
      else if (lower.includes('fri')) dayOfWeek = 5;
      else if (lower.includes('sat')) dayOfWeek = 6;

      const timeMatch = line.match(/(\d{1,2}[:.]\d{2})\s*(?:-|to)\s*(\d{1,2}[:.]\d{2})/i);
      if (timeMatch) {
        const startTime = normalizeTimeString(timeMatch[1]);
        const endTime = normalizeTimeString(timeMatch[2]);
        let subjName = line
          .replace(timeMatch[0], '')
          .replace(/(mon|tue|wed|thu|fri|sat|sun)(day)?/gi, '')
          .replace(/room[:\s]*[a-z0-9-]+/gi, '')
          .trim()
          .replace(/^[-|:]+|[-|:]+$/g, '')
          .trim();

        if (subjName.length > 2) {
          const sessionType: 'lecture' | 'lab' | 'tutorial' = subjName.toLowerCase().includes('lab') ? 'lab' : 'lecture';
          fallbackEntries.push({
            subjectName: subjName,
            subjectCode: '',
            instructor: '',
            dayOfWeek,
            startTime,
            endTime,
            room: '',
            sessionType,
          });
          if (!subjectsMap.has(subjName.toLowerCase())) {
            subjectsMap.set(subjName.toLowerCase(), { name: subjName, code: '', shortName: '', instructor: '' });
          }
        }
      }
    }

    if (fallbackEntries.length > 0) {
      return {
        entries: fallbackEntries,
        subjects: Array.from(subjectsMap.values()),
        metadata: { collegeName: '', department: '', semester: '', section: '' },
      };
    }
  }

  throw new GeminiServiceError(
    !getGroqApiKey() && !getGeminiClient()
      ? 'No AI API key is configured. Add your Groq key (named "Groq" or "GROQ_API_KEY") or GEMINI_API_KEY in Settings > Secrets, or paste the timetable text.'
      : 'Could not extract timetable entries from this file. If it is a scanned PDF, upload a clear screenshot image (PNG/JPG) or paste the timetable text.',
    422
  );
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function toISODateParts(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function normalizeDateString(raw: string, fallbackYear = new Date().getFullYear()): string | null {
  const s = (raw || '').trim();
  if (!s) return null;

  // YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD
  const isoMatch = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (isoMatch) {
    return toISODateParts(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  // DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY
  const dmyMatch = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (dmyMatch) {
    let a = Number(dmyMatch[1]);
    let b = Number(dmyMatch[2]);
    let y = Number(dmyMatch[3]);
    if (y < 100) y += 2000;
    // If second number > 12, treat as MM/DD/YYYY
    if (b > 12 && a <= 12) {
      [a, b] = [b, a];
    }
    return toISODateParts(y, b, a);
  }

  // "15 Aug 2026", "15-Aug-2026", "15th August, 2026", "15 Aug"
  const dmText = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s-/]+([A-Za-z]+)(?:[\s,-/]+(\d{2,4}))?/i);
  if (dmText) {
    const m = MONTH_MAP[dmText[2].toLowerCase()];
    if (m) {
      let y = dmText[3] ? Number(dmText[3]) : fallbackYear;
      if (y < 100) y += 2000;
      return toISODateParts(y, m, Number(dmText[1]));
    }
  }

  // "Aug 15, 2026", "August 15"
  const mdText = s.match(/^([A-Za-z]+)[\s-/]+(\d{1,2})(?:st|nd|rd|th)?(?:[\s,-]+(\d{2,4}))?/i);
  if (mdText) {
    const m = MONTH_MAP[mdText[1].toLowerCase()];
    if (m) {
      let y = mdText[3] ? Number(mdText[3]) : fallbackYear;
      if (y < 100) y += 2000;
      return toISODateParts(y, m, Number(mdText[2]));
    }
  }

  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    if (s.endsWith('Z')) {
      return parsed.toISOString().slice(0, 10);
    }
    return toISODateParts(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate());
  }
  return null;
}

function inferEventTypeFromTitle(title: string): ParsedCalendarEntry['eventType'] {
  const lower = title.toLowerCase();
  if (lower.includes('special working') || lower.includes('follows') || lower.includes('saturday working')) {
    return 'special_working_day';
  }
  if (lower.includes('vacation') || lower.includes('winter break') || lower.includes('summer break')) {
    return 'vacation';
  }
  if (lower.includes('internal') || lower.includes('cie') || lower.includes('mid-sem') || lower.includes('ia ')) {
    return 'internal_assessment';
  }
  if (lower.includes('exam') || lower.includes('end sem') || lower.includes('university exam')) {
    return 'exam';
  }
  if (lower.includes('semester break') || lower.includes('semester holiday')) {
    return 'semester_holiday';
  }
  if (lower.includes('public') || lower.includes('republic') || lower.includes('independence') || lower.includes('gandhi')) {
    return 'public_holiday';
  }
  if (lower.includes('holiday') || lower.includes('closed') || lower.includes('break')) {
    return 'college_holiday';
  }
  return 'college_event';
}

function detectAcademicYearHint(text: string): { label: string; startYear: number; endYear: number } {
  const currentYear = new Date().getFullYear();
  const rangeMatch = text.match(/\b(20\d{2})\s*[-–/]\s*(20\d{2}|\d{2})\b/);
  if (rangeMatch) {
    const startYear = Number(rangeMatch[1]);
    const endRaw = rangeMatch[2];
    const endYear = endRaw.length === 2 ? Math.floor(startYear / 100) * 100 + Number(endRaw) : Number(endRaw);
    if (endYear >= startYear && endYear <= startYear + 2) {
      return { label: `${startYear}-${endYear}`, startYear, endYear };
    }
  }
  const singleYear = text.match(/\b(202[4-9]|203\d)\b/);
  if (singleYear) {
    const y = Number(singleYear[1]);
    return { label: `${y}`, startYear: y, endYear: y };
  }
  return { label: `${currentYear}`, startYear: currentYear, endYear: currentYear };
}

function buildTextChunks(pages: ExtractedPdfPage[], fullText: string, maxChunkChars = 7500): string[] {
  const chunks: string[] = [];

  if (pages.length > 0) {
    let current = '';
    for (const page of pages) {
      if (!page.text.trim()) continue;
      const block = `--- Page ${page.num} ---\n${page.text.trim()}`;
      if (block.length > maxChunkChars) {
        if (current.trim()) {
          chunks.push(current.trim());
          current = '';
        }
        // Split very large single page cleanly by lines
        const lines = block.split(/\r?\n/);
        let sub = '';
        for (const line of lines) {
          if ((sub + '\n' + line).length > maxChunkChars && sub.trim()) {
            chunks.push(sub.trim());
            sub = `--- Page ${page.num} (continued) ---\n${line}`;
          } else {
            sub = sub ? `${sub}\n${line}` : line;
          }
        }
        if (sub.trim()) chunks.push(sub.trim());
      } else if ((current + '\n\n' + block).length > maxChunkChars && current.trim()) {
        chunks.push(current.trim());
        current = block;
      } else {
        current = current ? `${current}\n\n${block}` : block;
      }
    }
    if (current.trim()) chunks.push(current.trim());
    if (chunks.length > 0) return chunks;
  }

  const trimmed = fullText.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChunkChars) return [trimmed];

  const lines = trimmed.split(/\r?\n/);
  let sub = '';
  for (const line of lines) {
    if ((sub + '\n' + line).length > maxChunkChars && sub.trim()) {
      chunks.push(sub.trim());
      sub = line;
    } else {
      sub = sub ? `${sub}\n${line}` : line;
    }
  }
  if (sub.trim()) chunks.push(sub.trim());
  return chunks;
}

function deduplicateAndSortCalendarEntries(entries: ParsedCalendarEntry[]): ParsedCalendarEntry[] {
  const map = new Map<string, ParsedCalendarEntry>();
  for (const ev of entries) {
    const normTitle = ev.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const key = `${ev.startDate}|${ev.endDate}|${normTitle}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, ev);
    } else if ((ev.description || '').length > (existing.description || '').length) {
      map.set(key, { ...existing, description: ev.description });
    }
  }
  return Array.from(map.values()).sort(
    (a, b) =>
      a.startDate.localeCompare(b.startDate) ||
      a.endDate.localeCompare(b.endDate) ||
      a.title.localeCompare(b.title)
  );
}

function fallbackParseCalendar(
  text: string,
  yearHintOverride?: { label: string; startYear: number; endYear: number }
): ParsedCalendarEntry[] {
  if (!text) return [];
  const yearHint = yearHintOverride || detectAcademicYearHint(text);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const events: ParsedCalendarEntry[] = [];

  let activeMonth: number | null = null;
  let activeYear = yearHint.startYear;

  const monthNamesRegex =
    '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';

  const inferYearForMonth = (monthNum: number, explicitYear?: string): number => {
    if (explicitYear) {
      const y = Number(explicitYear);
      return y < 100 ? 2000 + y : y;
    }
    if (yearHint.endYear > yearHint.startYear) {
      // Academic year (e.g. 2026-2027): Jul-Dec -> startYear, Jan-Jun -> endYear
      return monthNum >= 7 ? yearHint.startYear : yearHint.endYear;
    }
    return activeYear;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
    if (!line || /^---\s*page/i.test(line) || /^\[structured table/i.test(line)) continue;

    // Detect standalone month/year section headers like "JANUARY 2027" or "AUG - 2026"
    const headerMatch = line.match(
      new RegExp(`^${monthNamesRegex}[\\s,-]*(20\\d{2})?$`, 'i')
    );
    if (headerMatch) {
      activeMonth = MONTH_MAP[headerMatch[1].toLowerCase()] || activeMonth;
      if (headerMatch[2]) activeYear = Number(headerMatch[2]);
      else if (activeMonth) activeYear = inferYearForMonth(activeMonth);
      continue;
    }

    const headerWithAnyYear = line.match(
      new RegExp(`\\b${monthNamesRegex}[\\s,-]+(20\\d{2})\\b`, 'i')
    );
    if (headerWithAnyYear && line.length <= 28) {
      activeMonth = MONTH_MAP[headerWithAnyYear[1].toLowerCase()] || activeMonth;
      activeYear = Number(headerWithAnyYear[2]);
    }

    let startDate: string | null = null;
    let endDate: string | null = null;
    let matchedSpan = '';

    // 1. Numeric date range: "14-09-2026 to 16-09-2026" or "14/09/26 - 16/09/26"
    const numRange = line.match(
      /(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\s*(?:to|–|-)\s*(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i
    );
    if (numRange) {
      startDate = normalizeDateString(numRange[1], activeYear);
      endDate = normalizeDateString(numRange[2], activeYear);
      matchedSpan = numRange[0];
    }

    // 2. Text month date range: "12 Jan to 20 Jan 2027" or "12-16 Sep 2026"
    if (!startDate) {
      const dmRange = line.match(
        new RegExp(
          `(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+${monthNamesRegex})?(?:\\s*,?\\s*(20\\d{2}))?\\s*(?:to|–|-)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+${monthNamesRegex}(?:\\s*,?\\s*(20\\d{2}))?`,
          'i'
        )
      );
      if (dmRange) {
        const startDay = Number(dmRange[1]);
        const endDay = Number(dmRange[4]);
        const endM = MONTH_MAP[dmRange[5].toLowerCase()];
        const startM = dmRange[2] ? MONTH_MAP[dmRange[2].toLowerCase()] : endM;
        const endY = inferYearForMonth(endM, dmRange[6] || dmRange[3]);
        const startY = inferYearForMonth(startM, dmRange[3] || dmRange[6]);
        startDate = toISODateParts(startY, startM, startDay);
        endDate = toISODateParts(endY, endM, endDay);
        matchedSpan = dmRange[0];
      }
    }

    // 2b. Month-first date range: "Jan 12 to Jan 20, 2027" or "Aug 10-14, 2026"
    if (!startDate) {
      const mdRange = line.match(
        new RegExp(
          `\\b${monthNamesRegex}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(20\\d{2}))?\\s*(?:to|–|-)\\s*(?:${monthNamesRegex}\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(20\\d{2}))?\\b`,
          'i'
        )
      );
      if (mdRange) {
        const startM = MONTH_MAP[mdRange[1].toLowerCase()];
        const startDay = Number(mdRange[2]);
        const endM = mdRange[4] ? MONTH_MAP[mdRange[4].toLowerCase()] : startM;
        const endDay = Number(mdRange[5]);
        const endY = inferYearForMonth(endM, mdRange[6] || mdRange[3]);
        const startY = inferYearForMonth(startM, mdRange[3] || mdRange[6]);
        startDate = toISODateParts(startY, startM, startDay);
        endDate = toISODateParts(endY, endM, endDay);
        matchedSpan = mdRange[0];
      }
    }

    // 3. Single numeric date anywhere in line
    if (!startDate) {
      const singleNum = line.match(/(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})/);
      if (singleNum) {
        startDate = normalizeDateString(singleNum[1], activeYear);
        endDate = startDate;
        matchedSpan = singleNum[0];
      }
    }

    // 4. Single "15 Aug 2026" or "Aug 15, 2026"
    if (!startDate) {
      const dmSingle = line.match(
        new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-/]+${monthNamesRegex}(?:[\\s,-/]+(20\\d{2}|\\d{2}))?\\b`, 'i')
      );
      if (dmSingle) {
        const m = MONTH_MAP[dmSingle[2].toLowerCase()];
        const y = inferYearForMonth(m, dmSingle[3]);
        startDate = toISODateParts(y, m, Number(dmSingle[1]));
        endDate = startDate;
        matchedSpan = dmSingle[0];
      }
    }
    if (!startDate) {
      const mdSingle = line.match(
        new RegExp(`\\b${monthNamesRegex}[\\s-/]+(\\d{1,2})(?:st|nd|rd|th)?(?:[\\s,-]+(20\\d{2}|\\d{2}))?\\b`, 'i')
      );
      if (mdSingle) {
        const m = MONTH_MAP[mdSingle[1].toLowerCase()];
        const y = inferYearForMonth(m, mdSingle[3]);
        startDate = toISODateParts(y, m, Number(mdSingle[2]));
        endDate = startDate;
        matchedSpan = mdSingle[0];
      }
    }

    if (startDate && matchedSpan) {
      const title = line
        .replace(matchedSpan, '')
        .replace(/\b(mon|tue|wed|thu|fri|sat|sun)(day)?\b/gi, '')
        .replace(/^[\s\-|:,./()]+|[\s\-|:,./()]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      if (title.length >= 3) {
        const eventType = inferEventTypeFromTitle(title);
        events.push({
          title,
          eventType,
          startDate,
          endDate: endDate && endDate >= startDate ? endDate : startDate,
          affectsAttendance: eventType !== 'college_event' && eventType !== 'internal_assessment',
          substituteDayOfWeek: null,
          description: line.slice(0, 200),
        });
      }
    }
  }

  return deduplicateAndSortCalendarEntries(events);
}

export async function parseAcademicCalendarDocument(params: {
  base64Data?: string;
  mimeType?: string;
  filename?: string;
  textContent?: string;
}): Promise<ParsedCalendarEntry[]> {
  const filename = params.filename || 'calendar';
  if (/\.(docx?)$/i.test(filename)) {
    throw new GeminiServiceError(
      'Word documents (.doc/.docx) are not supported directly. Please save as PDF, take a screenshot image, or upload an .xlsx/.csv file.',
      400
    );
  }
  const mimeType = normalizeMimeType(params.mimeType || '', filename);
  const isSpreadsheet =
    mimeType.includes('spreadsheet') ||
    mimeType.includes('excel') ||
    mimeType === 'text/csv' ||
    /\.(xlsx|xls|csv|txt)$/i.test(filename);
  const isPdf = mimeType === 'application/pdf' || filename.toLowerCase().endsWith('.pdf');

  let textSource = params.textContent || '';
  let pdfPages: ExtractedPdfPage[] = [];
  let pdfHasMeaningfulText = false;

  if (!textSource && params.base64Data) {
    if (isSpreadsheet) {
      const directCal = await tryParseStructuredCalendarSpreadsheet(
        params.base64Data,
        mimeType,
        filename
      );
      if (directCal.length > 0) {
        return deduplicateAndSortCalendarEntries(directCal);
      }
      try {
        textSource = await extractTextFromSpreadsheet(params.base64Data, mimeType, filename);
      } catch {
        // ignore and report below if empty
      }
    } else if (isPdf) {
      const pdf = await parsePdfContent(Buffer.from(params.base64Data, 'base64'));
      textSource = pdf.text;
      pdfPages = pdf.pages;
      pdfHasMeaningfulText = pdf.hasMeaningfulText;
    }
  }

  const validTypes = new Set([
    'public_holiday',
    'college_holiday',
    'semester_holiday',
    'exam',
    'internal_assessment',
    'special_working_day',
    'college_event',
    'vacation',
  ]);

  const yearHint = detectAcademicYearHint(textSource || filename);

  const normalizeCalendarPayload = (rawParsed: unknown, rawText: string): ParsedCalendarEntry[] | null => {
    const rawItems = Array.isArray(rawParsed)
      ? rawParsed
      : rawParsed &&
        typeof rawParsed === 'object' &&
        Array.isArray((rawParsed as Record<string, unknown>).entries)
      ? ((rawParsed as Record<string, unknown>).entries as unknown[])
      : extractJsonArrayFromResponse(rawText);

    const list = rawItems
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => {
        const title = String(
          item.title || item.event || item.occasion || item.name || item.activity || item.description || ''
        ).trim();
        const rawStart = String(
          item.startDate || item.start_date || item.start || item.from || item.date || ''
        ).trim();
        const startDate = normalizeDateString(rawStart, yearHint.startYear);
        if (!title || !startDate) return null;
        const rawType = String(item.eventType || item.event_type || item.type || '').trim();
        const eventType = validTypes.has(rawType)
          ? (rawType as ParsedCalendarEntry['eventType'])
          : inferEventTypeFromTitle(title);
        const rawEnd = String(item.endDate || item.end_date || item.end || item.to || '').trim();
        const endDate = normalizeDateString(rawEnd, yearHint.endYear || yearHint.startYear) || startDate;
        return {
          title,
          eventType,
          startDate,
          endDate: endDate < startDate ? startDate : endDate,
          affectsAttendance:
            typeof item.affectsAttendance === 'boolean'
              ? item.affectsAttendance
              : eventType !== 'college_event' && eventType !== 'internal_assessment',
          substituteDayOfWeek:
            item.substituteDayOfWeek !== null && item.substituteDayOfWeek !== undefined
              ? Math.min(6, Math.max(0, Number(item.substituteDayOfWeek)))
              : null,
          description: String(item.description || '').trim(),
        };
      })
      .filter((x): x is ParsedCalendarEntry => x !== null);

    return list.length > 0 ? list : null;
  };

  const buildCalendarPrompt = (sectionLabel: string) => `Extract EVERY date, holiday, exam period, internal assessment, practical/viva, vacation, semester break, commencement, last working day, orientation, fest, workshop, special working day, and college event from ${sectionLabel}.
Return ONLY compact JSON (omit "description" and omit "substituteDayOfWeek" unless it is a special working day):
{"entries":[{"title":"Event name","eventType":"public_holiday|college_holiday|semester_holiday|exam|internal_assessment|special_working_day|college_event|vacation","startDate":"YYYY-MM-DD","endDate":"YYYY-MM-DD","affectsAttendance":true}]}
RULES:
- Extract ALL events across ALL months/weeks/pages shown (odd AND even/next semester). Do NOT skip or summarize entries.
- Use exact YYYY-MM-DD. Academic year context: ${yearHint.label} (July–Dec uses ${yearHint.startYear}, Jan–June uses ${yearHint.endYear} unless printed).
- Include accurate startDate and endDate for multi-day ranges.
- affectsAttendance=true for holidays, vacations, semester breaks, exams, and special working days; false for informational milestones/orientations/internal assessments where regular classes continue.
- For special working days following another day's timetable, add "substituteDayOfWeek" (0=Sun..6=Sat).
- Do NOT invent events not shown in the document.`;

  const calendarSchema = {
    type: Type.OBJECT,
    properties: {
      entries: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            eventType: { type: Type.STRING },
            startDate: { type: Type.STRING },
            endDate: { type: Type.STRING },
            affectsAttendance: { type: Type.BOOLEAN },
            substituteDayOfWeek: { type: Type.INTEGER, nullable: true },
            description: { type: Type.STRING },
          },
          required: ['title', 'eventType', 'startDate', 'endDate', 'affectsAttendance'],
        },
      },
    },
    required: ['entries'],
  };

  const ai = getGeminiClient();
  const hasAnyAiKey = Boolean(getGroqApiKey() || ai);
  const sysInstruction =
    'You are a thorough academic calendar parser. Extract EVERY single event, holiday, exam, vacation, and semester milestone from ALL pages and ALL months of the document without omitting next-semester dates. Return a JSON object with an "entries" array.';

  let firstAiError: Error | null = null;

  const extractViaTextChunks = async (
    pages: ExtractedPdfPage[],
    rawText: string
  ): Promise<{ entries: ParsedCalendarEntry[]; error: Error | null }> => {
    const chunks = buildTextChunks(pages, rawText, 7500);
    const collected: ParsedCalendarEntry[] = [];
    let chunkErr: Error | null = null;

    for (let i = 0; i < chunks.length; i++) {
      if (i > 0 && hasAnyAiKey) {
        await sleep(900);
      }

      const label =
        chunks.length > 1
          ? `section ${i + 1} of ${chunks.length} of this full-year academic calendar`
          : 'this academic calendar';
      const chunkPrompt = `${buildCalendarPrompt(label)}\n\nDocument content:\n${chunks[i]}`;
      let chunkResolved = false;

      if (hasAnyAiKey) {
        for (let attempt = 0; attempt < 2 && !chunkResolved; attempt++) {
          try {
            const chunkResult = await generateStructuredResult<ParsedCalendarEntry[]>({
              ai,
              contents: chunkPrompt,
              systemInstruction: sysInstruction,
              responseSchema: calendarSchema,
              normalizeResult: normalizeCalendarPayload,
            });
            if (chunkResult && chunkResult.length > 0) {
              collected.push(...chunkResult);
              chunkResolved = true;
            } else {
              break;
            }
          } catch (err) {
            if (err instanceof GeminiServiceError && err.statusCode === 401) {
              throw err;
            }
            if (
              attempt === 0 &&
              err instanceof GeminiServiceError &&
              err.statusCode === 429
            ) {
              await sleep(2200);
              continue;
            }
            if (!chunkErr) {
              chunkErr = err instanceof Error ? err : new Error(String(err));
            }
            break;
          }
        }
      }

      if (!chunkResolved) {
        const chunkFallback = fallbackParseCalendar(chunks[i], yearHint);
        if (chunkFallback.length > 0) {
          collected.push(...chunkFallback);
        }
      }
    }

    if (collected.length > 0) {
      return { entries: deduplicateAndSortCalendarEntries(collected), error: chunkErr };
    }

    const fallbackEvents = fallbackParseCalendar(rawText, yearHint);
    return { entries: fallbackEvents, error: chunkErr };
  };

  const extractViaPdfPageImages = async (
    pdfBase64: string
  ): Promise<{ entries: ParsedCalendarEntry[]; error: Error | null }> => {
    const pageImages = await renderPdfPageImages(Buffer.from(pdfBase64, 'base64'), {
      maxPages: 12,
      scale: 1.75,
    });
    if (pageImages.length === 0) return { entries: [], error: null };

    const collected: ParsedCalendarEntry[] = [];
    const fallbackPages: RenderedPdfPageImage[] = [];
    let visionError: Error | null = null;
    let visionRateLimited = false;

    for (let i = 0; i < pageImages.length; i++) {
      const img = pageImages[i];
      if (!hasAnyAiKey || visionRateLimited) {
        fallbackPages.push(img);
        continue;
      }

      if (i > 0) {
        await sleep(600);
      }
      const pageLabel =
        pageImages.length > 1
          ? `page ${img.pageNumber} of ${pageImages.length} of this full-year academic calendar`
          : 'this academic calendar page';

      try {
        const pageResult = await generateStructuredResult<ParsedCalendarEntry[]>({
          ai,
          contents: {
            parts: [
              { inlineData: { mimeType: img.mimeType, data: img.base64Data } },
              { text: buildCalendarPrompt(pageLabel) },
            ],
          },
          systemInstruction: sysInstruction,
          responseSchema: calendarSchema,
          normalizeResult: normalizeCalendarPayload,
        });
        if (pageResult && pageResult.length > 0) {
          collected.push(...pageResult);
        } else {
          fallbackPages.push(img);
        }
      } catch (err) {
        if (err instanceof GeminiServiceError && err.statusCode === 401) {
          throw err;
        }
        if (err instanceof GeminiServiceError && err.statusCode === 429) {
          visionRateLimited = true;
        }
        if (!visionError) {
          visionError = err instanceof Error ? err : new Error(String(err));
        }
        fallbackPages.push(img);
      }
    }

    // Automatically recover every page that hit rate limits or returned empty via local OCR + separate text model bucket
    if (fallbackPages.length > 0) {
      const ocrPages = await runLocalOcrOnImages(fallbackPages);
      if (ocrPages.length > 0) {
        const ocrText = ocrPages.map((p) => `--- Page ${p.num} ---\n${p.text}`).join('\n\n');
        const ocrResult = await extractViaTextChunks(ocrPages, ocrText);
        if (ocrResult.entries.length > 0) {
          collected.push(...ocrResult.entries);
        } else if (!visionError && ocrResult.error) {
          visionError = ocrResult.error;
        }
      }
    }

    if (collected.length > 0) {
      return {
        entries: deduplicateAndSortCalendarEntries(collected),
        error: null,
      };
    }

    return { entries: [], error: visionError };
  };

  // Text / Spreadsheet / Text-PDF path: chunk multi-page full-year documents so nothing is truncated
  if (textSource && textSource.trim() && (!isPdf || pdfHasMeaningfulText)) {
    const textResult = await extractViaTextChunks(pdfPages, textSource);
    if (textResult.entries.length > 0) {
      return textResult.entries;
    }
    firstAiError = textResult.error;

    // If text-layer PDF yielded zero extractable events (e.g. visual grid/table PDF), render pages for Vision + OCR
    if (isPdf && params.base64Data) {
      const visionResult = await extractViaPdfPageImages(params.base64Data);
      if (visionResult.entries.length > 0) {
        return visionResult.entries;
      }
      if (!firstAiError && visionResult.error) {
        firstAiError = visionResult.error;
      }
    }

    if (firstAiError) {
      if (firstAiError instanceof GeminiServiceError) throw firstAiError;
      throw new GeminiServiceError(firstAiError.message, 500);
    }
  } else if (params.base64Data) {
    // Scanned/image-only PDF: automatically render every page to PNG and extract via Vision (with local OCR fallback)
    if (isPdf) {
      const visionResult = await extractViaPdfPageImages(params.base64Data);
      if (visionResult.entries.length > 0) {
        return visionResult.entries;
      }
      if (visionResult.error) {
        if (visionResult.error instanceof GeminiServiceError) throw visionResult.error;
        throw new GeminiServiceError(visionResult.error.message, 500);
      }
    }

    let imageVisionError: Error | null = null;
    if (hasAnyAiKey) {
      try {
        const parts: Array<any> = [
          {
            inlineData: {
              mimeType,
              data: params.base64Data,
            },
          },
          { text: buildCalendarPrompt('this academic calendar image/document') },
        ];

        const result = await generateStructuredResult<ParsedCalendarEntry[]>({
          ai,
          contents: { parts },
          systemInstruction: sysInstruction,
          responseSchema: calendarSchema,
          normalizeResult: normalizeCalendarPayload,
        });

        if (result && result.length > 0) {
          return deduplicateAndSortCalendarEntries(result);
        }
      } catch (err) {
        if (err instanceof GeminiServiceError && err.statusCode === 401) {
          throw err;
        }
        imageVisionError = err instanceof Error ? err : new Error(String(err));
      }
    }

    // Direct image OCR fallback via tesseract.js -> Groq text models / date parser
    if (mimeType.startsWith('image/')) {
      const ocrPages = await runLocalOcrOnImages([{ pageNumber: 1, base64Data: params.base64Data }]);
      if (ocrPages.length > 0) {
        const ocrText = ocrPages.map((p) => p.text).join('\n\n');
        const ocrResult = await extractViaTextChunks(ocrPages, ocrText);
        if (ocrResult.entries.length > 0) {
          return ocrResult.entries;
        }
        if (!imageVisionError && ocrResult.error) {
          imageVisionError = ocrResult.error;
        }
      }
    }

    if (imageVisionError) {
      if (imageVisionError instanceof GeminiServiceError) throw imageVisionError;
      throw new GeminiServiceError(imageVisionError.message, 500);
    }
  } else {
    throw new GeminiServiceError('No academic calendar file or text content was provided.', 400);
  }

  throw new GeminiServiceError(
    !hasAnyAiKey
      ? 'No AI API key is configured. Add your Groq key (named "Groq" or "GROQ_API_KEY") or GEMINI_API_KEY in Settings > Secrets, or paste the calendar text.'
      : isPdf && !pdfHasMeaningfulText
      ? 'This PDF has no selectable text and automatic page image scanning found no readable calendar dates. Try uploading clearer PNG/JPG screenshots or pasting the text.'
      : 'No calendar dates could be extracted from this file. Try uploading clearer page images or pasting the text directly.',
    422
  );
}

function normalizeTimeString(raw: string): string {
  const cleaned = raw.trim().replace(/\./g, ':');
  const match = cleaned.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?/i);
  if (!match) return '09:00';
  let h = Number(match[1]);
  const m = Math.min(59, Math.max(0, Number(match[2])));
  const ampm = match[3]?.toLowerCase();
  if (ampm === 'pm' && h < 12) h += 12;
  if (ampm === 'am' && h === 12) h = 0;
  h = Math.min(23, Math.max(0, h));
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function mapColumnarRowsToTimetable(rows: string[][]): ParsedTimetableEntry[] {
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const findCol = (candidates: string[]) =>
    header.findIndex((h) => candidates.some((c) => h.includes(c)));

  const subjIdx = findCol(['subject', 'course', 'classname', 'title']);
  const dayIdx = findCol(['day', 'weekday']);
  const startIdx = findCol(['start', 'from', 'begin']);
  const endIdx = findCol(['end', 'to', 'finish']);
  if (subjIdx < 0 || dayIdx < 0 || startIdx < 0) return [];

  const codeIdx = findCol(['code']);
  const instrIdx = findCol(['instructor', 'faculty', 'teacher', 'prof']);
  const roomIdx = findCol(['room', 'venue', 'hall', 'lab']);
  const typeIdx = findCol(['type', 'session']);

  const parsed: ParsedTimetableEntry[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const subjectName = (r[subjIdx] || '').trim();
    const dayRaw = (r[dayIdx] || '').trim();
    const startRaw = (r[startIdx] || '').trim();
    if (!subjectName || !dayRaw || !/\d{1,2}[:.]\d{2}/.test(startRaw)) continue;

    const endRaw = endIdx >= 0 ? (r[endIdx] || '').trim() : '';
    const startTime = normalizeTimeString(startRaw);
    let endTime = endRaw && /\d{1,2}[:.]\d{2}/.test(endRaw) ? normalizeTimeString(endRaw) : '';
    if (!endTime) {
      const [sh, sm] = startTime.split(':').map(Number);
      endTime = `${String((sh + 1) % 24).padStart(2, '0')}:${String(sm).padStart(2, '0')}`;
    }

    const typeVal = typeIdx >= 0 ? (r[typeIdx] || '').toLowerCase() : '';
    const sessionType: 'lecture' | 'lab' | 'tutorial' =
      typeVal.includes('lab') || subjectName.toLowerCase().includes('lab')
        ? 'lab'
        : typeVal.includes('tut')
        ? 'tutorial'
        : 'lecture';

    parsed.push({
      subjectName,
      subjectCode: codeIdx >= 0 ? (r[codeIdx] || '').trim() : '',
      instructor: instrIdx >= 0 ? (r[instrIdx] || '').trim() : '',
      dayOfWeek: parseDayOfWeekValue(dayRaw),
      startTime,
      endTime,
      room: roomIdx >= 0 ? (r[roomIdx] || '').trim() : '',
      sessionType,
    });
  }
  return parsed;
}

async function readSpreadsheetRows(
  base64Data: string,
  mimeType: string,
  filename: string
): Promise<string[][]> {
  const buffer = Buffer.from(base64Data, 'base64');
  const lower = filename.toLowerCase();
  if (mimeType === 'text/csv' || lower.endsWith('.csv')) {
    const text = buffer.toString('utf-8').trim();
    if (!text) return [];
    return text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map(splitCsvLine);
  }

  if (lower.endsWith('.xlsx') || mimeType.includes('spreadsheet')) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];
    if (!sheet) return [];
    const rows: string[][] = [];
    sheet.eachRow((row) => {
      const vals: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, colNum) => {
        vals[colNum - 1] = getCellDisplayText(cell);
      });
      if (vals.some((v) => v && v.trim())) {
        rows.push(vals);
      }
    });
    return rows;
  }
  return [];
}

async function tryParseStructuredTimetableSpreadsheet(
  base64Data: string,
  mimeType: string,
  filename: string
): Promise<ParsedTimetableEntry[]> {
  try {
    const rows = await readSpreadsheetRows(base64Data, mimeType, filename);
    return mapColumnarRowsToTimetable(rows);
  } catch {
    return [];
  }
}

async function tryParseStructuredCalendarSpreadsheet(
  base64Data: string,
  mimeType: string,
  filename: string
): Promise<ParsedCalendarEntry[]> {
  try {
    const rows = await readSpreadsheetRows(base64Data, mimeType, filename);
    if (rows.length < 2) return [];
    const header = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const findCol = (candidates: string[]) =>
      header.findIndex((h) => candidates.some((c) => h.includes(c)));

    const titleIdx = findCol(['title', 'event', 'occasion', 'holiday', 'description', 'name']);
    const startIdx = findCol(['start', 'date', 'from']);
    const endIdx = findCol(['end', 'to']);
    const typeIdx = findCol(['type', 'category']);
    if (titleIdx < 0 || startIdx < 0) return [];

    const parsed: ParsedCalendarEntry[] = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const title = (r[titleIdx] || '').trim();
      const startDate = normalizeDateString(r[startIdx] || '');
      if (!title || !startDate) continue;
      const endDate =
        (endIdx >= 0 ? normalizeDateString(r[endIdx] || '') : null) || startDate;
      const eventType = inferEventTypeFromTitle(
        `${typeIdx >= 0 ? r[typeIdx] || '' : ''} ${title}`
      );
      parsed.push({
        title,
        eventType,
        startDate,
        endDate: endDate < startDate ? startDate : endDate,
        affectsAttendance:
          eventType !== 'college_event' && eventType !== 'internal_assessment',
        substituteDayOfWeek: null,
        description: '',
      });
    }
    return parsed;
  } catch {
    return [];
  }
}

export interface ParsedAbsencePlanEntry {
  date: string; // YYYY-MM-DD
  scope: 'full_day' | 'subject';
  subjectId: number | null;
  subjectName: string;
  reason: string;
}

export interface ParsedAbsencePlanResult {
  summary: string;
  entries: ParsedAbsencePlanEntry[];
}

function addDaysUTC(dateISO: string, days: number): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function getWeekdayNameUTC(dateISO: string): string {
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const [y, m, d] = dateISO.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  return names[dt.getUTCDay()];
}

function matchEnrolledSubject(
  rawId: unknown,
  rawName: unknown,
  subjects: Array<{ id: number; name: string; code: string }>
): { id: number; name: string } | null {
  if (subjects.length === 0) return null;

  const numId = Number(rawId);
  if (Number.isInteger(numId) && numId > 0) {
    const byId = subjects.find((s) => s.id === numId);
    if (byId) return { id: byId.id, name: byId.name };
  }

  const query = String(rawName || '').trim().toLowerCase();
  if (
    !query ||
    query === 'full day' ||
    query === 'all' ||
    query === 'all subjects' ||
    query === 'all classes' ||
    query === 'none' ||
    query === 'n/a' ||
    query === 'na'
  ) {
    return null;
  }

  // Exact name or code match
  const exact = subjects.find(
    (s) => s.name.trim().toLowerCase() === query || (s.code && s.code.trim().toLowerCase() === query)
  );
  if (exact) return { id: exact.id, name: exact.name };

  // Substring match
  const substr = subjects.find(
    (s) =>
      s.name.trim().toLowerCase().includes(query) ||
      query.includes(s.name.trim().toLowerCase()) ||
      (s.code && query.includes(s.code.trim().toLowerCase()))
  );
  if (substr) return { id: substr.id, name: substr.name };

  // Acronym / initials match (e.g. "DS" for "Data Structures", "OS" for "Operating Systems")
  const acronymMatch = subjects.find((s) => {
    const words = s.name
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 0 && !['and', 'of', 'the', 'for', 'in', 'to'].includes(w.toLowerCase()));
    const initials = words.map((w) => w[0].toLowerCase()).join('');
    return initials.length >= 2 && initials === query.replace(/[^a-z0-9]/g, '');
  });
  if (acronymMatch) return { id: acronymMatch.id, name: acronymMatch.name };

  return null;
}

export async function parseAbsencePlanText(params: {
  promptText: string;
  referenceDate: string;
  semesterStartDate?: string;
  semesterEndDate?: string;
  workingDays?: number[];
  subjects: Array<{ id: number; name: string; code: string }>;
}): Promise<ParsedAbsencePlanResult> {
  const cleanPrompt = params.promptText.trim();
  if (!cleanPrompt) {
    throw new GeminiServiceError('Please type your absence plan before generating the tracker.', 400);
  }

  const refDate = /^\d{4}-\d{2}-\d{2}$/.test(params.referenceDate)
    ? params.referenceDate
    : new Date().toISOString().slice(0, 10);
  const refYear = Number(refDate.slice(0, 4)) || new Date().getFullYear();

  const calendarHintLines: string[] = [];
  for (let i = 0; i < 21; i++) {
    const d = addDaysUTC(refDate, i);
    const label = i === 0 ? ' (TODAY)' : i === 1 ? ' (TOMORROW)' : '';
    calendarHintLines.push(`- ${d}: ${getWeekdayNameUTC(d)}${label}`);
  }

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const workingDayText = (params.workingDays && params.workingDays.length > 0
    ? params.workingDays
    : [1, 2, 3, 4, 5]
  )
    .map((d) => dayNames[d] || '')
    .filter(Boolean)
    .join(', ');

  const subjectCatalogText =
    params.subjects.length > 0
      ? params.subjects
          .map((s) => `- id=${s.id}, name="${s.name}"${s.code ? `, code="${s.code}"` : ''}`)
          .join('\n')
      : '(No subjects enrolled yet — treat absences as full_day)';

  const prompt = `Convert the student's typed absence request into a structured Absence Tracker plan in JSON.

Context:
- Today's date: ${refDate} (${getWeekdayNameUTC(refDate)})
- Upcoming 3-week date lookup:
${calendarHintLines.join('\n')}
- Semester window: ${params.semesterStartDate || 'not set'} to ${params.semesterEndDate || 'not set'}
- College working days: ${workingDayText}
- Enrolled subjects:
${subjectCatalogText}

Student's typed request:
"""
${cleanPrompt}
"""

Output a JSON object with:
- "summary": A short 1-sentence plain summary of the absence plan you understood.
- "entries": An array of individual planned absence rows, where each item has:
  - "date": Exact date in YYYY-MM-DD format. If the student gave a range (e.g. "Dec 10 to Dec 12" or "Monday through Wednesday"), emit ONE entry per date in that inclusive range.
  - "endDate": Optional YYYY-MM-DD (leave empty or equal to "date" if already expanded one row per date).
  - "scope": "subject" if the student specifically named one or more subjects/classes to skip, or "full_day" if taking the whole day / all classes off.
  - "subjectId": Exact integer id from the enrolled subjects list when scope="subject", or null when scope="full_day".
  - "subjectName": Exact subject name when scope="subject", or "" when scope="full_day".
  - "reason": Short clean reason inferred from the prompt (e.g. "Hackathon", "Medical appointment", "Family event", or "" if none stated).

Rules:
- Resolve relative dates like "today", "tomorrow", "day after tomorrow", "this Friday", "next Monday", "next week" strictly using the 3-week lookup above anchored to ${refDate}.
- If a month and day are written without a year (e.g. "Dec 15" or "Jan 5"), pick the upcoming occurrence relative to ${refDate}.
- If multiple subjects are mentioned on the same date (e.g. "skip Java and OS tomorrow"), emit separate entries for each subject on that date.
- Only return dates that can be reasonably inferred from the text. If the text has no recognizable dates or days, return an empty entries array and explain briefly in summary.`;

  const ai = getGeminiClient();
  const result = await generateStructuredResult<ParsedAbsencePlanResult>({
    ai,
    contents: prompt,
    systemInstruction:
      'You are a precise academic absence-plan parser. Convert natural-language student leave requests into exact dated tracker entries matching their enrolled subjects and local calendar.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING },
        entries: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              date: { type: Type.STRING },
              endDate: { type: Type.STRING, nullable: true },
              scope: { type: Type.STRING },
              subjectId: { type: Type.INTEGER, nullable: true },
              subjectName: { type: Type.STRING },
              reason: { type: Type.STRING },
            },
            required: ['date', 'scope', 'reason'],
          },
        },
      },
      required: ['summary', 'entries'],
    },
    normalizeResult: (rawParsed) => {
      if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
        return null;
      }
      const root = rawParsed as Record<string, unknown>;
      if (!Array.isArray(root.entries)) {
        return null;
      }

      const expanded: ParsedAbsencePlanEntry[] = [];
      for (const rawItem of root.entries) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const startISO = normalizeDateString(String(item.date || ''), refYear);
        if (!startISO) continue;

        const endRaw = item.endDate ? normalizeDateString(String(item.endDate), refYear) : null;
        const endISO = endRaw && endRaw >= startISO ? endRaw : startISO;

        const rawScope = String(item.scope || '').toLowerCase();
        const matchedSubject =
          rawScope === 'full_day' && !item.subjectName && item.subjectId == null
            ? null
            : matchEnrolledSubject(item.subjectId, item.subjectName, params.subjects);

        const scope: 'full_day' | 'subject' = matchedSubject ? 'subject' : 'full_day';
        const reason = String(item.reason || '').trim().slice(0, 200);

        let cursor = startISO;
        let guard = 0;
        while (cursor <= endISO && guard < 31 && expanded.length < 60) {
          expanded.push({
            date: cursor,
            scope,
            subjectId: matchedSubject ? matchedSubject.id : null,
            subjectName: matchedSubject ? matchedSubject.name : '',
            reason,
          });
          cursor = addDaysUTC(cursor, 1);
          guard++;
        }
      }

      // Deduplicate identical (date, subjectId) and sort chronologically
      const dedupedMap = new Map<string, ParsedAbsencePlanEntry>();
      for (const entry of expanded) {
        const key = `${entry.date}|${entry.subjectId ?? 'full'}`;
        if (!dedupedMap.has(key)) {
          dedupedMap.set(key, entry);
        }
      }

      const entries = Array.from(dedupedMap.values()).sort((a, b) => a.date.localeCompare(b.date));
      const summary =
        String(root.summary || '').trim() ||
        (entries.length > 0
          ? `Prepared ${entries.length} planned absence ${entries.length === 1 ? 'entry' : 'entries'}.`
          : 'No specific dates were found in your text. Add dates or adjust your description.');

      return { summary, entries };
    },
  });

  return (
    result || {
      summary: 'No planned absence dates could be extracted. Try including specific dates or days.',
      entries: [],
    }
  );
}

export interface ProductivityAgentAction {
  type: 'create_productivity_block' | 'create_planned_absence' | 'update_subject_credits';
  title?: string;
  category?: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  priority?: 'low' | 'medium' | 'high';
  notes?: string;
  reason?: string;
  subjectId?: number | null;
  credits?: number;
  syncToGoogleCalendar?: boolean;
}

export interface ProductivityAgentResult {
  reply: string;
  actions: ProductivityAgentAction[];
}

export async function runProductivityAgent(params: {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  referenceDate: string;
  defaultMinAttendance: number;
  subjects: Array<{
    id: number;
    name: string;
    code: string;
    credits: number;
    currentPercentage: number | null;
    requiredPercentage: number;
    conducted: number;
    attended: number;
    safeConsecutiveSkipsNow: number;
  }>;
  upcomingDays: Array<{
    date: string;
    dayName: string;
    reason: string;
    eligibleForProductivityLeave: boolean;
    scheduledClassCount: number;
    hasOneCredit: boolean;
    hasLab: boolean;
    oneCreditSubjectNames: string[];
    labSubjectNames: string[];
    atRiskSubjectNames: string[];
    subjectNames: string[];
  }>;
  existingProductivity: Array<{
    id: number;
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    category: string;
    completed: boolean;
  }>;
}): Promise<ProductivityAgentResult> {
  const cleanMessage = params.message.trim();
  if (!cleanMessage) {
    throw new GeminiServiceError('Please type a planning message for the assistant.', 400);
  }

  const minFloor = Math.max(75, params.defaultMinAttendance || 75);
  const subjectsText =
    params.subjects.length > 0
      ? params.subjects
          .map(
            (s) =>
              `- id=${s.id}: ${s.name}${s.code ? ` (${s.code})` : ''} | ${s.credits} credit${s.credits === 1 ? ' [STRICT: NEVER SKIP]' : ''} | current=${s.currentPercentage !== null ? `${s.currentPercentage.toFixed(1)}%` : 'no classes yet'} (${s.attended}/${s.conducted}) | req>=${Math.max(75, s.requiredPercentage)}% | safeSkipsNow=${s.safeConsecutiveSkipsNow}`
          )
          .join('\n')
      : '(No subjects added yet)';

  const daysText = params.upcomingDays
    .slice(0, 30)
    .map(
      (d) =>
        `- ${d.date} (${d.dayName}): status=${d.reason} | leaveEligible=${d.eligibleForProductivityLeave} | classes=${d.scheduledClassCount}${d.hasOneCredit ? ` | BLOCKED_1_CREDIT:[${d.oneCreditSubjectNames.join(',')}]` : ''}${d.hasLab ? ` | BLOCKED_LAB:[${d.labSubjectNames.join(',')}]` : ''}${d.atRiskSubjectNames.length > 0 ? ` | BELOW_${minFloor}%_RISK:[${d.atRiskSubjectNames.join(',')}]` : ''}${d.subjectNames.length > 0 ? ` | subjects:[${d.subjectNames.join(',')}]` : ''}`
    )
    .join('\n');

  const existingProdText =
    params.existingProductivity.length > 0
      ? params.existingProductivity
          .slice(0, 20)
          .map((p) => `- ${p.date} ${p.startTime}-${p.endTime}: ${p.title} (${p.category}${p.completed ? ', done' : ''})`)
          .join('\n')
      : '(None yet)';

  const historyText = params.history
    .slice(-8)
    .map((h) => `${h.role === 'user' ? 'Student' : 'Planner'}: ${h.text}`)
    .join('\n');

  const systemInstruction = `You are AttendWise Productivity Planner, a conversational AI student scheduling assistant.
You ALWAYS obey the student's strict college attendance strategy:
1. NEVER recommend taking a productivity leave / skipping classes on any day with a 1-credit subject (credits === 1).
2. NEVER recommend taking a productivity leave / skipping classes on any day with a Lab session.
3. Attendance MUST NEVER drop below ${minFloor}% (especially 75% dismissal threshold). If attendance is uninitialized or below ${minFloor}%, do NOT plan absences — schedule evening/after-class or non-working-day focus blocks instead.
4. When the student tells you to plan/schedule something (e.g., coding sprint, project block, hackathon, study session, evening focus, marking a subject as 1 credit, or booking a safe leave day), actually emit the concrete action(s) in JSON "actions" so the app executes the plan immediately!
5. If "syncToGoogleCalendar": true is set, tell the student it is added to their AttendWise schedule and ready in the Google Calendar confirmation dialog (do not claim it was already written before they confirm).

Output ONLY a valid JSON object with:
- "reply": Conversational, specific answer referencing exact dates, subjects, and attendance safety rules (2-4 concise sentences).
- "actions": Array of actions to execute:
  - Create focus/productivity block: { "type": "create_productivity_block", "title": string, "category": "coding"|"project"|"hackathon"|"learning"|"goal"|"other", "date": "YYYY-MM-DD", "startTime": "HH:MM", "endTime": "HH:MM", "priority": "low"|"medium"|"high", "notes": string, "syncToGoogleCalendar": boolean }
  - Plan safe day off (ONLY when eligibleForProductivityLeave=true AND no 1-credit AND no lab AND keeps >=75%): { "type": "create_planned_absence", "date": "YYYY-MM-DD", "reason": string, "subjectId": null }
  - Mark subject credit count if student specifies: { "type": "update_subject_credits", "subjectId": integer, "credits": integer }`;

  const prompt = `Reference date (today): ${params.referenceDate}

Student Subjects & Attendance Status:
${subjectsText}

Upcoming 30-Day Availability & Rules Audit:
${daysText}

Existing Productivity Schedule:
${existingProdText}

${historyText ? `Recent Conversation:\n${historyText}\n\n` : ''}Current Student Request:
"${cleanMessage}"`;

  const responseSchema = {
    type: 'object',
    properties: {
      reply: { type: 'string' },
      actions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string' },
            title: { type: 'string' },
            category: { type: 'string' },
            date: { type: 'string' },
            startTime: { type: 'string' },
            endTime: { type: 'string' },
            priority: { type: 'string' },
            notes: { type: 'string' },
            reason: { type: 'string' },
            subjectId: { type: 'integer' },
            credits: { type: 'integer' },
            syncToGoogleCalendar: { type: 'boolean' },
          },
          required: ['type'],
        },
      },
    },
    required: ['reply', 'actions'],
  };

  const normalizeAgentPayload = (rawParsed: unknown): ProductivityAgentResult | null => {
    if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) return null;
    const obj = rawParsed as Record<string, unknown>;
    const reply = String(obj.reply || '').trim();
    if (!reply) return null;

    const rawActions = Array.isArray(obj.actions) ? obj.actions : [];
    const actions: ProductivityAgentAction[] = [];

    for (const rawAct of rawActions) {
      if (!rawAct || typeof rawAct !== 'object') continue;
      const act = rawAct as Record<string, unknown>;
      const type = String(act.type || '');
      if (type === 'create_productivity_block') {
        const title = String(act.title || '').trim().slice(0, 140);
        const date = normalizeDateString(String(act.date || ''), Number(params.referenceDate.slice(0, 4)) || 2026);
        if (!title || !date) continue;
        const startTime = normalizeTimeString(String(act.startTime || '18:00'));
        let endTime = normalizeTimeString(String(act.endTime || '19:30'));
        if (endTime <= startTime) {
          const [sh, sm] = startTime.split(':').map(Number);
          endTime = `${String(Math.min(23, (sh || 18) + 1)).padStart(2, '0')}:${String(sm || 0).padStart(2, '0')}`;
        }
        const catRaw = String(act.category || 'coding').toLowerCase();
        const category = ['coding', 'project', 'hackathon', 'learning', 'goal', 'other'].includes(catRaw)
          ? catRaw
          : 'coding';
        const prioRaw = String(act.priority || 'medium').toLowerCase();
        const priority: 'low' | 'medium' | 'high' =
          prioRaw === 'high' || prioRaw === 'low' ? prioRaw : 'medium';

        actions.push({
          type: 'create_productivity_block',
          title,
          category,
          date,
          startTime,
          endTime,
          priority,
          notes: String(act.notes || '').trim().slice(0, 400),
          syncToGoogleCalendar: Boolean(act.syncToGoogleCalendar),
        });
      } else if (type === 'create_planned_absence') {
        const date = normalizeDateString(String(act.date || ''), Number(params.referenceDate.slice(0, 4)) || 2026);
        if (!date) continue;
        actions.push({
          type: 'create_planned_absence',
          date,
          reason: String(act.reason || 'Planned productivity sprint').trim().slice(0, 200),
          subjectId:
            typeof act.subjectId === 'number' && Number.isInteger(act.subjectId) && act.subjectId > 0
              ? act.subjectId
              : null,
        });
      } else if (type === 'update_subject_credits') {
        const subjectId = Number(act.subjectId);
        const credits = Number(act.credits);
        if (Number.isInteger(subjectId) && subjectId > 0 && Number.isFinite(credits)) {
          actions.push({
            type: 'update_subject_credits',
            subjectId,
            credits: Math.min(10, Math.max(1, Math.round(credits))),
          });
        }
      }
    }

    return { reply, actions };
  };

  const ai = getGeminiClient();
  if (ai) {
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: 'gemini-helium',
          input: prompt,
          system_instruction: systemInstruction,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: responseSchema,
          },
          store: false,
        }),
        45000
      );
      const rawText = (interaction.output_text ?? '').trim();
      const parsed = normalizeAgentPayload(extractJsonObjectOrArray(rawText));
      if (parsed) return parsed;
    } catch (err) {
      const groqKey = getGroqApiKey();
      if (!groqKey) {
        const parsedErr = parseUpstreamError(err);
        throw new GeminiServiceError(parsedErr.message, parsedErr.code);
      }
      console.warn('Gemini Interactions agent fallback to Groq:', err instanceof Error ? err.message : err);
    }
  }

  const groqKey = getGroqApiKey();
  if (groqKey) {
    const rawText = await callGroqAPI(prompt, systemInstruction);
    const parsed = normalizeAgentPayload(extractJsonObjectOrArray(rawText));
    if (parsed) return parsed;
    throw new GeminiServiceError('The AI assistant returned an unexpected format. Please rephrase your request.', 500);
  }

  throw new GeminiServiceError(
    'No Gemini or Groq API key is configured in Settings > Secrets for the Productivity Assistant.',
    503
  );
}

export interface DiscoveredWebEvent {
  id: string;
  title: string;
  date: string; // YYYY-MM-DD
  startTime: string; // HH:MM
  endTime: string; // HH:MM
  venue: string;
  location: string;
  organizer: string;
  mode: 'online' | 'in-person' | 'hybrid';
  category: 'hackathon' | 'coding' | 'learning' | 'project';
  applyUrl: string;
  description: string;
  sourceName?: string;
  monthLabel: string;
  monthBucket: 'this_month' | 'next_month';
}

export interface EventSearchResult {
  events: DiscoveredWebEvent[];
  sources: Array<{ url: string; title?: string }>;
  groundingSources: Array<{ url: string; title: string }>;
  browsedSites: string[];
  windowLabel: string;
  note?: string;
}

interface RawLiveFeedEvent {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  venue: string;
  organizer: string;
  mode: 'online' | 'in-person' | 'hybrid';
  category: 'hackathon' | 'coding' | 'learning' | 'project';
  applyUrl: string;
  description: string;
  sourceName: string;
  sourceUrl: string;
  tags?: string[];
}

function stripHtmlTags(raw: string): string {
  return (raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseMonthDayRangeEndISO(rangeStr: string, refYear: number): string | null {
  if (!rangeStr) return null;
  const parts = rangeStr.split('-').map((s) => s.trim());
  const candidate = parts[parts.length - 1] || '';
  const cleaned = candidate.replace(/,/g, '');
  const dt = new Date(`${cleaned} ${/\b\d{4}\b/.test(cleaned) ? '' : refYear} UTC`);
  if (Number.isNaN(dt.getTime())) return null;
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

function isPrivateOrDisallowedIp(ip: string): boolean {
  if (!ip) return true;
  const clean = ip.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean === '::1' || clean === '::') return true;
  if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) return true;
  const mappedV4 = clean.startsWith('::ffff:') ? clean.slice(7) : clean;
  if (net.isIPv4(mappedV4)) {
    const parts = mappedV4.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL | null> {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost')
    ) {
      return null;
    }
    if (net.isIP(host)) {
      if (isPrivateOrDisallowedIp(host)) return null;
      return parsed;
    }
    const resolved = await dns.lookup(host, { all: true }).catch(() => []);
    if (!resolved || resolved.length === 0) return null;
    if (resolved.some((r) => isPrivateOrDisallowedIp(r.address))) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function safePublicFetchText(
  rawUrl: string,
  options?: { accept?: string; timeoutMs?: number; maxBytes?: number }
): Promise<{ url: string; status: number; text: string; contentType: string } | null> {
  const timeoutMs = options?.timeoutMs ?? 8000;
  const maxBytes = options?.maxBytes ?? 1_500_000;
  let currentUrl = rawUrl;

  for (let hop = 0; hop < 4; hop++) {
    const safeUrl = await assertSafePublicUrl(currentUrl);
    if (!safeUrl) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(safeUrl.toString(), {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: options?.accept || 'text/html,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        redirect: 'manual',
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return null;
        currentUrl = new URL(loc, safeUrl).toString();
        continue;
      }

      if (!res.ok) return null;
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const buf = Buffer.from(await res.arrayBuffer());
      const sliced = buf.byteLength > maxBytes ? buf.subarray(0, maxBytes) : buf;
      return {
        url: safeUrl.toString(),
        status: res.status,
        text: sliced.toString('utf8'),
        contentType,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function safePublicFetchJson(rawUrl: string): Promise<unknown | null> {
  const res = await safePublicFetchText(rawUrl, {
    accept: 'application/json,text/plain;q=0.8',
    timeoutMs: 8000,
    maxBytes: 1_500_000,
  });
  if (!res) return null;
  try {
    return JSON.parse(res.text);
  } catch {
    return null;
  }
}

const GENERIC_EVENT_STOPWORDS = new Set([
  'event', 'events', 'upcoming', 'online', 'offline', 'inperson', 'hybrid', 'website', 'site',
  'find', 'search', 'browse', 'looking', 'for', 'the', 'and', 'with', 'this', 'next', 'month',
  'months', 'evening', 'weekend', 'free', 'student', 'students', 'college', 'tech', 'developer',
  'developers', 'meetup', 'meetups', 'workshop', 'workshops', 'hackathon', 'hackathons', 'any',
  'near', 'around', 'best', 'top', 'good', 'all', 'global', 'india', 'bengaluru', 'bangalore',
  'go', 'send', 'show', 'give', 'please', 'related', 'topic', 'theme', 'content',
]);

const TOPIC_SYNONYMS: Record<string, string[]> = {
  cybersecurity: ['cyber', 'ctf', 'security', 'infosec', 'hacking', 'pentest', 'soc', 'vulnerability', 'malware', 'osint'],
  cyber: ['cybersecurity', 'ctf', 'security', 'infosec', 'hacking', 'pentest'],
  ctf: ['cybersecurity', 'security', 'jeopardy', 'attack', 'pwn', 'crypto', 'reverse'],
  security: ['cybersecurity', 'ctf', 'infosec', 'pentest', 'soc', 'appsec'],
  ai: ['artificial', 'intelligence', 'genai', 'llm', 'agent', 'agents', 'machine', 'ml', 'rag', 'gemini', 'openai'],
  ml: ['machine', 'learning', 'deep', 'data', 'ai', 'neural', 'kaggle'],
  robotics: ['robot', 'ros', 'drone', 'iot', 'embedded', 'arduino', 'hardware', 'mechatronics', 'autonomous'],
  iot: ['robotics', 'hardware', 'embedded', 'sensor', 'arduino', 'raspberry'],
  web3: ['blockchain', 'crypto', 'solidity', 'ethereum', 'solana', 'defi', 'smart', 'contract'],
  blockchain: ['web3', 'crypto', 'solidity', 'ethereum', 'solana', 'defi'],
  ui: ['ux', 'design', 'figma', 'designathon', 'product', 'prototype', 'wireframe'],
  ux: ['ui', 'design', 'figma', 'designathon', 'product', 'usability'],
  design: ['ui', 'ux', 'figma', 'designathon', 'graphic', 'creative', 'prototype'],
  dsa: ['algorithm', 'algorithms', 'competitive', 'coding', 'codeforces', 'leetcode', 'contest', 'icpc'],
  competitive: ['dsa', 'algorithm', 'coding', 'codeforces', 'contest', 'cp'],
  coding: ['code', 'programming', 'developer', 'software', 'dsa', 'algorithm', 'contest', 'build'],
  cloud: ['aws', 'gcp', 'azure', 'kubernetes', 'docker', 'devops', 'cncf', 'serverless'],
  devops: ['cloud', 'kubernetes', 'docker', 'ci', 'cd', 'sre', 'linux'],
  startup: ['founder', 'pitch', 'entrepreneurship', 'venture', 'saas', 'product', 'bplan'],
  finance: ['fintech', 'quant', 'trading', 'case', 'business', 'valuation', 'economics'],
  data: ['analytics', 'science', 'sql', 'python', 'ml', 'bi', 'kaggle'],
};

interface TopicSearchSignals {
  cleanedTopic: string;
  targetUrl: string | null;
  targetHostname: string | null;
  subQueries: string[];
  coreTerms: string[];
  expandedTerms: string[];
  locWords: string[];
  wantsCyber: boolean;
  wantsCodingCp: boolean;
}

function parseTargetWebsiteAndTopic(rawTopic: string, rawWebsite: string, rawLocation: string): TopicSearchSignals {
  let websiteCandidate = (rawWebsite || '').trim();
  let topicText = (rawTopic || '').trim();

  // Detect URL or domain typed directly inside topic if website input wasn't given
  if (!websiteCandidate && topicText) {
    const urlMatch = topicText.match(/https?:\/\/[^\s,]+/i);
    if (urlMatch) {
      websiteCandidate = urlMatch[0];
      topicText = topicText.replace(urlMatch[0], ' ').trim();
    } else {
      const domainMatch = topicText.match(
        /\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|dev|io|co|in|net|edu|ma|ai|tech)(?:\/[^\s,]*)?)\b/i
      );
      if (domainMatch && !/\b(?:node\.js|next\.js|react\.js|vue\.js|three\.js|express\.js)\b/i.test(domainMatch[1])) {
        websiteCandidate = domainMatch[1];
        topicText = topicText.replace(domainMatch[0], ' ').trim();
      }
    }
  }

  // Clean noise phrases if user wrote "browse unstop.com for cybersecurity"
  topicText = topicText
    .replace(/\b(?:go to|browse|search on|open|visit|website|site)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let targetUrl: string | null = null;
  let targetHostname: string | null = null;
  if (websiteCandidate) {
    const prefixed = /^https?:\/\//i.test(websiteCandidate)
      ? websiteCandidate
      : `https://${websiteCandidate}`;
    try {
      const parsed = new URL(prefixed);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.includes('.')) {
        targetUrl = parsed.toString();
        targetHostname = parsed.hostname.replace(/^www\./i, '').toLowerCase();
      }
    } catch {
      targetUrl = null;
      targetHostname = null;
    }
  }

  const rawPhrases = topicText
    .split(/[,;/|]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);

  const tokens = topicText
    .toLowerCase()
    .split(/[^a-z0-9+#]+/)
    .filter((w) => w.length >= 2);

  const coreTerms = Array.from(
    new Set(tokens.filter((t) => !GENERIC_EVENT_STOPWORDS.has(t)))
  );

  const expandedSet = new Set<string>(coreTerms);
  for (const term of coreTerms) {
    const syns = TOPIC_SYNONYMS[term];
    if (syns) {
      for (const s of syns) expandedSet.add(s);
    }
  }

  // Build concise search sub-queries for API ?search= parameters
  const subQueryCandidates: string[] = [];
  for (const p of rawPhrases) {
    const phraseWords = p
      .toLowerCase()
      .split(/[^a-z0-9+#]+/)
      .filter((w) => w.length >= 2 && !GENERIC_EVENT_STOPWORDS.has(w));
    if (phraseWords.length > 0) {
      subQueryCandidates.push(phraseWords.slice(0, 3).join(' '));
    }
  }
  if (subQueryCandidates.length === 0 && coreTerms.length > 0) {
    subQueryCandidates.push(coreTerms.slice(0, 2).join(' '));
  }
  if (coreTerms.length > 1) {
    subQueryCandidates.push(coreTerms[0]);
  }
  const subQueries = Array.from(new Set(subQueryCandidates.filter(Boolean))).slice(0, 3);

  const locWords = (rawLocation || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && w !== 'online' && w !== 'global' && w !== 'hybrid' && w !== 'mode');

  const allLower = `${topicText} ${targetHostname || ''}`.toLowerCase();
  const wantsCyber = /\b(cyber|cybersecurity|ctf|security|infosec|hack|pentest|bug\s*bounty|ctftime)\b/i.test(allLower);
  const wantsCodingCp = /\b(dsa|competitive|codeforces|icpc|algorithm|coding\s*contest|cp)\b/i.test(allLower);

  return {
    cleanedTopic: topicText,
    targetUrl,
    targetHostname,
    subQueries,
    coreTerms,
    expandedTerms: Array.from(expandedSet),
    locWords,
    wantsCyber,
    wantsCodingCp,
  };
}

function inferCategoryFromText(text: string): 'hackathon' | 'coding' | 'learning' | 'project' {
  const lower = text.toLowerCase();
  if (/hack|ideathon|buildathon|ctf|designathon|innovation/.test(lower)) return 'hackathon';
  if (/workshop|bootcamp|webinar|seminar|talk|conference|summit|session|study/.test(lower)) return 'learning';
  if (/project|open\s*source|sprint|maker/.test(lower)) return 'project';
  return 'coding';
}

function extractDateTimeFromIsoOrText(
  raw: string,
  refYear: number
): { date: string; time: string } | null {
  if (!raw) return null;
  const isoMatch = raw.match(/(\d{4}-\d{2}-\d{2})(?:[T\s](\d{2}:\d{2}))?/);
  if (isoMatch) {
    return {
      date: isoMatch[1],
      time: isoMatch[2] || '18:00',
    };
  }
  const normalized = normalizeDateString(raw, refYear);
  if (normalized) {
    return { date: normalized, time: '18:00' };
  }
  return null;
}

function extractJsonLdEventsFromHtml(
  html: string,
  pageUrl: string,
  refDate: string,
  windowEndISO: string,
  refYear: number
): RawLiveFeedEvent[] {
  const results: RawLiveFeedEvent[] = [];
  const host = (() => {
    try {
      return new URL(pageUrl).hostname.replace(/^www\./i, '');
    } catch {
      return 'Web';
    }
  })();

  const visitNode = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) {
      node.forEach(visitNode);
      return;
    }
    if (typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;

    if (Array.isArray(obj['@graph'])) visitNode(obj['@graph']);
    if (Array.isArray(obj.itemListElement)) visitNode(obj.itemListElement);
    if (Array.isArray(obj.events)) visitNode(obj.events);
    if (obj.item && typeof obj.item === 'object') visitNode(obj.item);

    const rawType = String(obj['@type'] || '');
    const isEvent = /Event|Hackathon|EducationEvent|SocialEvent|BusinessEvent/i.test(rawType);
    if (!isEvent) return;

    const title = stripHtmlTags(String(obj.name || obj.headline || '')).slice(0, 140);
    if (!title) return;

    const parsedStart = extractDateTimeFromIsoOrText(String(obj.startDate || ''), refYear);
    if (!parsedStart || parsedStart.date < refDate || parsedStart.date > windowEndISO) return;

    const parsedEnd = extractDateTimeFromIsoOrText(String(obj.endDate || ''), refYear);
    let applyUrl = String(obj.url || obj['@id'] || pageUrl).trim();
    try {
      applyUrl = new URL(applyUrl, pageUrl).toString();
    } catch {
      applyUrl = pageUrl;
    }
    if (!/^https?:\/\//i.test(applyUrl)) return;

    let venue = 'Online';
    let mode: 'online' | 'in-person' | 'hybrid' = 'online';
    const attMode = String(obj.eventAttendanceMode || '').toLowerCase();
    if (attMode.includes('offline')) mode = 'in-person';
    else if (attMode.includes('mixed')) mode = 'hybrid';

    const loc = obj.location;
    if (typeof loc === 'string') {
      venue = stripHtmlTags(loc) || venue;
    } else if (loc && typeof loc === 'object') {
      const locObj = loc as Record<string, unknown>;
      const addr = locObj.address && typeof locObj.address === 'object'
        ? (locObj.address as Record<string, unknown>)
        : null;
      const parts = [
        locObj.name ? String(locObj.name) : '',
        addr?.addressLocality ? String(addr.addressLocality) : '',
        addr?.addressCountry ? String(addr.addressCountry) : '',
      ].filter(Boolean);
      if (parts.length > 0) venue = stripHtmlTags(parts.join(', ')).slice(0, 90);
      if (String(locObj['@type'] || '').toLowerCase() === 'virtual') mode = 'online';
    }

    const orgObj = obj.organizer && typeof obj.organizer === 'object'
      ? (obj.organizer as Record<string, unknown>)
      : null;
    const organizer = stripHtmlTags(String(orgObj?.name || obj.organizer || host)).slice(0, 80);
    const description = stripHtmlTags(String(obj.description || '')).slice(0, 240);

    const startTime =
      parsedStart.time >= '17:00' && parsedStart.time <= '21:30' ? parsedStart.time : '18:00';
    let endTime = parsedEnd?.time || '20:30';
    if (endTime <= startTime || startTime === '18:00') endTime = '20:30';

    results.push({
      title,
      date: parsedStart.date,
      startTime,
      endTime,
      venue,
      organizer: organizer || host,
      mode,
      category: inferCategoryFromText(`${title} ${description}`),
      applyUrl,
      description: description || `Event listed on ${host}.`,
      sourceName: host,
      sourceUrl: pageUrl,
    });
  };

  const ldMatches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of ldMatches) {
    try {
      const json = JSON.parse(m[1].trim());
      visitNode(json);
    } catch {
      // Ignore malformed JSON-LD script blocks
    }
  }

  // Also inspect Next.js __NEXT_DATA__ embedded events (e.g. Luma, modern event platforms)
  const ndMatch = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (ndMatch && results.length === 0) {
    try {
      const ndJson = JSON.parse(ndMatch[1]);
      const visitNext = (val: unknown, depth = 0) => {
        if (!val || depth > 6) return;
        if (Array.isArray(val)) {
          for (const item of val) visitNext(item, depth + 1);
          return;
        }
        if (typeof val !== 'object') return;
        const rec = val as Record<string, unknown>;
        const evObj = rec.event && typeof rec.event === 'object'
          ? (rec.event as Record<string, unknown>)
          : rec;
        const evTitle = String(evObj.name || evObj.title || '').trim();
        const evStart = String(evObj.start_at || evObj.startDate || '').trim();
        const slugUrl = String(evObj.url || '');
        if (evTitle && /^\d{4}-\d{2}-\d{2}/.test(evStart)) {
          const parsed = extractDateTimeFromIsoOrText(evStart, refYear);
          if (parsed && parsed.date >= refDate && parsed.date <= windowEndISO) {
            let applyUrl = pageUrl;
            if (slugUrl) {
              try {
                applyUrl = new URL(slugUrl.startsWith('http') ? slugUrl : `/${slugUrl.replace(/^\//, '')}`, pageUrl).toString();
              } catch {
                applyUrl = pageUrl;
              }
            }
            const locType = String(evObj.location_type || '').toLowerCase();
            results.push({
              title: evTitle.slice(0, 140),
              date: parsed.date,
              startTime: parsed.time >= '17:00' && parsed.time <= '21:30' ? parsed.time : '18:00',
              endTime: '20:30',
              venue: locType === 'online' ? 'Online' : String((evObj.geo_address_info as Record<string, unknown> | undefined)?.city || host),
              organizer: host,
              mode: locType === 'online' ? 'online' : 'in-person',
              category: inferCategoryFromText(evTitle),
              applyUrl,
              description: stripHtmlTags(String(evObj.description || '')).slice(0, 220) || `Event on ${host}.`,
              sourceName: host,
              sourceUrl: pageUrl,
            });
          }
        }
        for (const k of Object.keys(rec)) {
          if (k === 'events' || k === 'initialData' || k === 'data' || k === 'pageProps' || k === 'props' || k === 'items') {
            visitNext(rec[k], depth + 1);
          }
        }
      };
      visitNext(ndJson);
    } catch {
      // Ignore malformed __NEXT_DATA__
    }
  }

  return results;
}

function extractAnchorEventsFromHtml(
  html: string,
  pageUrl: string,
  refDate: string,
  windowEndISO: string,
  refYear: number
): { directEvents: RawLiveFeedEvent[]; followUpLinks: string[] } {
  const directEvents: RawLiveFeedEvent[] = [];
  const followUpLinks: string[] = [];
  let baseUrl: URL;
  try {
    baseUrl = new URL(pageUrl);
  } catch {
    return { directEvents, followUpLinks };
  }
  const host = baseUrl.hostname.replace(/^www\./i, '');

  const seenUrls = new Set<string>();
  const anchorRegex = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{1,1200}?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const rawHref = match[1].trim();
    if (!rawHref || /^(?:javascript:|mailto:|tel:)/i.test(rawHref)) continue;
    let absUrl: string;
    try {
      const resolved = new URL(rawHref, baseUrl);
      if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') continue;
      absUrl = resolved.toString();
    } catch {
      continue;
    }
    if (seenUrls.has(absUrl)) continue;
    seenUrls.add(absUrl);

    const anchorText = stripHtmlTags(match[2]).slice(0, 180);
    if (anchorText.length < 6) continue;

    // Look at nearby snippet (+/- 220 chars around link) for date clues
    const startIdx = Math.max(0, match.index - 120);
    const endIdx = Math.min(html.length, match.index + match[0].length + 220);
    const nearbyText = stripHtmlTags(html.slice(startIdx, endIdx));

    const dateMatch = nearbyText.match(
      /\b(\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,?\s*\d{4})?|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?:,?\s*\d{4})?)\b/i
    );
    if (dateMatch) {
      const normDate = normalizeDateString(dateMatch[1], refYear);
      if (normDate && normDate >= refDate && normDate <= windowEndISO) {
        directEvents.push({
          title: anchorText.slice(0, 120),
          date: normDate,
          startTime: '18:00',
          endTime: '20:30',
          venue: host,
          organizer: host,
          mode: /online|virtual|zoom/i.test(nearbyText) ? 'online' : 'hybrid',
          category: inferCategoryFromText(`${anchorText} ${nearbyText}`),
          applyUrl: absUrl,
          description: nearbyText.slice(0, 220),
          sourceName: host,
          sourceUrl: pageUrl,
        });
        continue;
      }
    }

    // Collect promising same-host event links for shallow inspection
    try {
      const linkHost = new URL(absUrl).hostname.replace(/^www\./i, '');
      if (
        linkHost === host &&
        /(?:event|hack|workshop|meetup|competition|contest|summit|conference|e\/|p\/)/i.test(absUrl + ' ' + anchorText) &&
        followUpLinks.length < 10
      ) {
        followUpLinks.push(absUrl);
      }
    } catch {
      // ignore
    }
  }

  return { directEvents, followUpLinks };
}

async function crawlCustomWebsiteForEvents(
  targetUrl: string,
  refDate: string,
  windowEndISO: string,
  signals: TopicSearchSignals
): Promise<{ events: RawLiveFeedEvent[]; sources: Array<{ url: string; title: string }> }> {
  const events: RawLiveFeedEvent[] = [];
  const sources: Array<{ url: string; title: string }> = [];
  const refYear = Number(refDate.slice(0, 4)) || new Date().getUTCFullYear();

  const page = await safePublicFetchText(targetUrl);
  if (!page) return { events, sources };

  const titleMatch = page.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? stripHtmlTags(titleMatch[1]).slice(0, 90) : (signals.targetHostname || 'Target Website');
  sources.push({ url: page.url, title: pageTitle || signals.targetHostname || page.url });

  // 1. Extract structured JSON-LD & __NEXT_DATA__ events
  const ldEvents = extractJsonLdEventsFromHtml(page.text, page.url, refDate, windowEndISO, refYear);
  events.push(...ldEvents);

  // 2. Extract HTML link cards with dates + inspect up to 4 candidate sub-pages if needed
  const { directEvents, followUpLinks } = extractAnchorEventsFromHtml(
    page.text,
    page.url,
    refDate,
    windowEndISO,
    refYear
  );
  events.push(...directEvents);

  if (events.length < 4 && followUpLinks.length > 0) {
    const prioritizedLinks = followUpLinks
      .sort((a, b) => {
        const aHits = signals.expandedTerms.filter((t) => a.toLowerCase().includes(t)).length;
        const bHits = signals.expandedTerms.filter((t) => b.toLowerCase().includes(t)).length;
        return bHits - aHits;
      })
      .slice(0, 4);

    const subPages = await Promise.all(prioritizedLinks.map((u) => safePublicFetchText(u, { timeoutMs: 5000 })));
    for (const sp of subPages) {
      if (!sp) continue;
      const subLd = extractJsonLdEventsFromHtml(sp.text, sp.url, refDate, windowEndISO, refYear);
      events.push(...subLd);
    }
  }

  return { events, sources };
}

async function fetchLivePublicTechEvents(
  refDate: string,
  windowEndISO: string,
  signals: TopicSearchSignals
): Promise<{
  candidates: RawLiveFeedEvent[];
  sources: Array<{ url: string; title: string }>;
  browsedSites: string[];
}> {
  const candidates: RawLiveFeedEvent[] = [];
  const sourceMap = new Map<string, string>();
  const browsedSet = new Set<string>();
  const refYear = Number(refDate.slice(0, 4)) || new Date().getUTCFullYear();

  const targetHost = signals.targetHostname || '';
  const hasExplicitSite = Boolean(targetHost);
  const queryList = signals.subQueries.length > 0 ? signals.subQueries : [''];

  const isTarget = (domain: string) =>
    !hasExplicitSite || targetHost === domain || targetHost.endsWith(`.${domain}`);

  const tasks: Array<Promise<void>> = [];

  // 0. If user specified ANY website URL/domain directly (including Luma city/topic pages or external event websites), crawl it!
  if (signals.targetUrl) {
    browsedSet.add(targetHost || signals.targetUrl);
    tasks.push(
      crawlCustomWebsiteForEvents(signals.targetUrl, refDate, windowEndISO, signals).then((crawled) => {
        candidates.push(...crawled.events);
        for (const s of crawled.sources) sourceMap.set(s.url, s.title);
      })
    );
  }

  // 1. Devpost Hackathons — dynamically pass user search terms!
  if (isTarget('devpost.com')) {
    browsedSet.add('devpost.com');
    const devpostTerms = queryList.slice(0, 2);
    for (const q of devpostTerms) {
      const apiUrl = q
        ? `https://devpost.com/api/hackathons?search=${encodeURIComponent(q)}&status[]=upcoming&status[]=open`
        : 'https://devpost.com/api/hackathons?status[]=upcoming&status[]=open';
      tasks.push(
        safePublicFetchJson(apiUrl).then((devpostData) => {
          if (!devpostData || typeof devpostData !== 'object') return;
          const list = (devpostData as { hackathons?: Array<Record<string, unknown>> }).hackathons || [];
          if (list.length > 0) {
            sourceMap.set(
              q ? `https://devpost.com/hackathons?search=${encodeURIComponent(q)}` : 'https://devpost.com/hackathons',
              q ? `Devpost: ${q}` : 'Devpost Hackathons'
            );
          }
          for (const h of list) {
            const title = String(h.title || '').trim();
            const applyUrl = String(h.url || '').trim();
            if (!title || !/^https?:\/\//i.test(applyUrl)) continue;
            const period = String(h.submission_period_dates || '');
            const parsedEnd = parseMonthDayRangeEndISO(period, refYear);
            const date = parsedEnd && parsedEnd >= refDate && parsedEnd <= windowEndISO
              ? parsedEnd
              : refDate;
            if (date < refDate || date > windowEndISO) continue;
            const locObj = (h.displayed_location && typeof h.displayed_location === 'object'
              ? h.displayed_location
              : {}) as Record<string, unknown>;
            const venue = String(locObj.location || 'Online').trim();
            const isOnline = venue.toLowerCase().includes('online');
            const themes = Array.isArray(h.themes)
              ? h.themes
                  .map((t) => (t && typeof t === 'object' ? String((t as Record<string, unknown>).name || '') : ''))
                  .filter(Boolean)
              : [];
            candidates.push({
              title,
              date,
              startTime: '18:00',
              endTime: '21:00',
              venue: venue || 'Online',
              organizer: 'Devpost',
              mode: isOnline ? 'online' : 'hybrid',
              category: 'hackathon',
              applyUrl,
              description: [
                period ? `Schedule: ${period}.` : '',
                themes.length > 0 ? `Themes: ${themes.slice(0, 4).join(', ')}.` : '',
                String(h.time_left_to_submission || '').trim(),
              ]
                .filter(Boolean)
                .join(' ')
                .slice(0, 240),
              sourceName: 'devpost.com',
              sourceUrl: 'https://devpost.com/hackathons',
              tags: themes,
            });
          }
        })
      );
    }
  }

  // 2. Unstop Opportunities — hackathons, workshops, coding competitions, design, robotics, quizzes!
  if (isTarget('unstop.com')) {
    browsedSet.add('unstop.com');
    const unstopTerms = queryList.slice(0, 2);
    for (const q of unstopTerms) {
      const apiUrl = `https://unstop.com/api/public/opportunity/search-result?opportunity=all&searchTerm=${encodeURIComponent(q)}&page=1&per_page=20`;
      tasks.push(
        safePublicFetchJson(apiUrl).then((unstopData) => {
          if (!unstopData || typeof unstopData !== 'object') return;
          const inner = (unstopData as { data?: { data?: Array<Record<string, unknown>> } }).data;
          const list = inner?.data || [];
          if (list.length > 0) {
            sourceMap.set(
              q ? `https://unstop.com/hackathons?search=${encodeURIComponent(q)}` : 'https://unstop.com/',
              q ? `Unstop: ${q}` : 'Unstop Opportunities'
            );
          }
          for (const u of list) {
            const title = stripHtmlTags(String(u.title || '')).slice(0, 140);
            const seoUrl = String(u.seo_url || '').trim();
            const pubUrl = String(u.public_url || '').trim();
            const applyUrl = /^https?:\/\//i.test(seoUrl)
              ? seoUrl
              : pubUrl
              ? `https://unstop.com/${pubUrl.replace(/^\//, '')}`
              : '';
            if (!title || !applyUrl) continue;

            const regReq = (u.regnRequirements && typeof u.regnRequirements === 'object'
              ? u.regnRequirements
              : {}) as Record<string, unknown>;
            const rawDate = String(regReq.end_regn_dt || u.end_date || '');
            const dateMatch = rawDate.match(/\d{4}-\d{2}-\d{2}/);
            const date = dateMatch ? dateMatch[0] : '';
            if (!date || date < refDate || date > windowEndISO) continue;

            const region = String(u.region || '').toLowerCase();
            const mode: 'online' | 'in-person' | 'hybrid' =
              region === 'online' ? 'online' : region === 'offline' ? 'in-person' : 'hybrid';
            const orgObj = (u.organisation && typeof u.organisation === 'object'
              ? u.organisation
              : {}) as Record<string, unknown>;
            const organizer = stripHtmlTags(String(orgObj.name || 'Unstop')).slice(0, 90);
            const desc = stripHtmlTags(String(u.details || '')).slice(0, 220);
            const typeStr = String(u.type || u.subtype || '').toLowerCase();
            const locList = Array.isArray(u.locations)
              ? u.locations.map((x) => String(x || '')).filter(Boolean).join(', ')
              : '';
            const venue = mode === 'online' ? 'Online (Unstop)' : locList || organizer || 'India / Campus';

            const tagNames = Array.isArray(u.tags)
              ? u.tags.map((t) => (t && typeof t === 'object' ? String((t as Record<string, unknown>).name || '') : String(t || ''))).filter(Boolean)
              : [];

            candidates.push({
              title,
              date,
              startTime: '18:00',
              endTime: '20:30',
              venue,
              organizer,
              mode,
              category: inferCategoryFromText(`${typeStr} ${title}`),
              applyUrl,
              description: desc || `${typeStr || 'Competition'} hosted by ${organizer}.`,
              sourceName: 'unstop.com',
              sourceUrl: 'https://unstop.com/',
              tags: [typeStr, ...tagNames].filter(Boolean),
            });
          }
        })
      );
    }
  }

  // 3. Google Developer Groups (GDG Community) — search by topic + location!
  if (isTarget('gdg.community.dev')) {
    browsedSet.add('gdg.community.dev');
    const gdgSearchTerm = signals.subQueries[0] || signals.locWords[0] || '';
    const gdgUrls = Array.from(
      new Set([
        gdgSearchTerm
          ? `https://gdg.community.dev/api/event_slim/?status=Live&page_size=25&search=${encodeURIComponent(gdgSearchTerm)}`
          : 'https://gdg.community.dev/api/event_slim/?status=Live&page_size=25',
        ...(signals.locWords[0]
          ? [`https://gdg.community.dev/api/event_slim/?status=Live&page_size=20&search=${encodeURIComponent(signals.locWords[0])}`]
          : []),
      ])
    );

    for (const gdgUrl of gdgUrls) {
      tasks.push(
        safePublicFetchJson(gdgUrl).then((data) => {
          if (!data || typeof data !== 'object') return;
          const results = (data as { results?: Array<Record<string, unknown>> }).results || [];
          if (results.length > 0) {
            sourceMap.set('https://gdg.community.dev/', 'GDG Community Events');
          }
          for (const g of results) {
            const title = String(g.title || '').trim();
            const applyUrl = String(g.static_url || g.url || '').trim();
            const startIso = String(g.start_date || '');
            if (!title || !/^https?:\/\//i.test(applyUrl) || !/^\d{4}-\d{2}-\d{2}/.test(startIso)) continue;
            const startDt = new Date(startIso);
            if (Number.isNaN(startDt.getTime())) continue;
            const date = startDt.toISOString().slice(0, 10);
            if (date < refDate || date > windowEndISO) continue;

            const rawHH = startDt.getUTCHours();
            const rawMM = startDt.getUTCMinutes();
            const endDt = g.end_date ? new Date(String(g.end_date)) : null;
            const startTime =
              rawHH >= 17 && rawHH <= 21
                ? `${String(rawHH).padStart(2, '0')}:${String(rawMM).padStart(2, '0')}`
                : '18:00';
            let endTime =
              endDt && !Number.isNaN(endDt.getTime()) && rawHH >= 17 && rawHH <= 21
                ? `${String(endDt.getUTCHours()).padStart(2, '0')}:${String(endDt.getUTCMinutes()).padStart(2, '0')}`
                : '20:00';
            if (endTime <= startTime) endTime = '20:30';

            const aud = String(g.audience_type || '').toUpperCase();
            const mode: 'online' | 'in-person' | 'hybrid' = aud.includes('HYBRID')
              ? 'hybrid'
              : aud.includes('VIRTUAL') || aud.includes('ONLINE')
              ? 'online'
              : 'in-person';

            const desc = stripHtmlTags(String(g.description_translated || g.description || '')).slice(0, 220);
            const chapter = String(g.chapter_title || 'GDG Chapter').trim();
            candidates.push({
              title,
              date,
              startTime,
              endTime,
              venue: mode === 'online' ? 'Online (GDG Virtual)' : chapter,
              organizer: chapter,
              mode,
              category: inferCategoryFromText(title),
              applyUrl,
              description: desc || `${chapter} developer session.`,
              sourceName: 'gdg.community.dev',
              sourceUrl: 'https://gdg.community.dev/',
            });
          }
        })
      );
    }
  }

  // 4. Devfolio Hackathons
  if (isTarget('devfolio.co')) {
    browsedSet.add('devfolio.co');
    tasks.push(
      safePublicFetchJson('https://api.devfolio.co/api/hackathons?filter=application_open&page=1&limit=25').then(
        (devfolioData) => {
          if (!devfolioData || typeof devfolioData !== 'object') return;
          const list = (devfolioData as { result?: Array<Record<string, unknown>> }).result || [];
          if (list.length > 0) {
            sourceMap.set('https://devfolio.co/hackathons', 'Devfolio Hackathons');
          }
          for (const d of list) {
            const title = String(d.name || '').trim();
            const slug = String(d.slug || '').trim();
            const applyUrl = slug ? `https://${slug}.devfolio.co` : '';
            const startsAt = String(d.starts_at || '');
            if (!title || !applyUrl || !/^\d{4}-\d{2}-\d{2}/.test(startsAt)) continue;
            const date = startsAt.slice(0, 10);
            if (date < refDate || date > windowEndISO) continue;
            const isOnline = Boolean(d.is_online);
            const venue = isOnline
              ? 'Online (Devfolio)'
              : String(d.city || d.location || 'India / Global').trim().slice(0, 100);
            const desc = stripHtmlTags(String(d.tagline || d.desc || '')).slice(0, 220);
            candidates.push({
              title,
              date,
              startTime: '18:00',
              endTime: '21:00',
              venue,
              organizer: 'Devfolio',
              mode: isOnline ? 'online' : 'in-person',
              category: 'hackathon',
              applyUrl,
              description: desc || 'Open registration student & developer hackathon.',
              sourceName: 'devfolio.co',
              sourceUrl: 'https://devfolio.co/hackathons',
            });
          }
        }
      )
    );
  }

  // 5. CTFtime Cybersecurity Events
  if (isTarget('ctftime.org') || (!hasExplicitSite && (signals.wantsCyber || signals.coreTerms.length === 0))) {
    browsedSet.add('ctftime.org');
    const startEpoch = Math.floor(new Date(`${refDate}T00:00:00Z`).getTime() / 1000);
    const endEpoch = Math.floor(new Date(`${windowEndISO}T23:59:59Z`).getTime() / 1000);
    tasks.push(
      safePublicFetchJson(`https://ctftime.org/api/v1/events/?limit=25&start=${startEpoch}&finish=${endEpoch}`).then(
        (ctfData) => {
          if (!Array.isArray(ctfData)) return;
          if (ctfData.length > 0) sourceMap.set('https://ctftime.org/event/list/upcoming', 'CTFtime Upcoming CTFs');
          for (const item of ctfData) {
            if (!item || typeof item !== 'object') continue;
            const c = item as Record<string, unknown>;
            const title = String(c.title || '').trim();
            const applyUrl = String(c.url || c.ctftime_url || '').trim();
            const startIso = String(c.start || '');
            if (!title || !/^https?:\/\//i.test(applyUrl) || !/^\d{4}-\d{2}-\d{2}/.test(startIso)) continue;
            const date = startIso.slice(0, 10);
            if (date < refDate || date > windowEndISO) continue;
            const orgArr = Array.isArray(c.organizers) ? c.organizers : [];
            const orgName =
              orgArr[0] && typeof orgArr[0] === 'object'
                ? String((orgArr[0] as Record<string, unknown>).name || 'CTFtime')
                : 'CTFtime';
            const onsite = Boolean(c.onsite);
            const loc = onsite ? String(c.location || 'Onsite') : 'Online (CTFtime)';
            candidates.push({
              title,
              date,
              startTime: '18:00',
              endTime: '21:00',
              venue: loc,
              organizer: orgName,
              mode: onsite ? 'in-person' : 'online',
              category: 'hackathon',
              applyUrl,
              description: stripHtmlTags(String(c.description || `${c.format || 'Jeopardy'} cybersecurity CTF challenge.`)).slice(0, 220),
              sourceName: 'ctftime.org',
              sourceUrl: String(c.ctftime_url || 'https://ctftime.org/'),
              tags: ['cybersecurity', 'ctf', 'security', String(c.format || '')].filter(Boolean),
            });
          }
        }
      )
    );
  }

  // 6. Codeforces Competitive Programming Contests
  if (isTarget('codeforces.com') || (!hasExplicitSite && signals.wantsCodingCp)) {
    browsedSet.add('codeforces.com');
    tasks.push(
      safePublicFetchJson('https://codeforces.com/api/contest.list?gym=false').then((cfData) => {
        if (!cfData || typeof cfData !== 'object') return;
        const list = (cfData as { result?: Array<Record<string, unknown>> }).result || [];
        const upcoming = list.filter((x) => x.phase === 'BEFORE' && typeof x.startTimeSeconds === 'number');
        if (upcoming.length > 0) sourceMap.set('https://codeforces.com/contests', 'Codeforces Contests');
        for (const c of upcoming.slice(0, 15)) {
          const dt = new Date(Number(c.startTimeSeconds) * 1000);
          const date = dt.toISOString().slice(0, 10);
          if (date < refDate || date > windowEndISO) continue;
          const id = c.id;
          candidates.push({
            title: String(c.name || 'Codeforces Contest').trim(),
            date,
            startTime: '18:00',
            endTime: '20:00',
            venue: 'Online (Codeforces)',
            organizer: 'Codeforces',
            mode: 'online',
            category: 'coding',
            applyUrl: `https://codeforces.com/contest/${id}`,
            description: 'Live rated competitive programming & algorithms contest (DSA / problem solving).',
            sourceName: 'codeforces.com',
            sourceUrl: 'https://codeforces.com/contests',
            tags: ['coding', 'dsa', 'algorithms', 'competitive programming'],
          });
        }
      })
    );
  }

  // 7. Luma City / Tech Discovery pages (lu.ma / luma.com)
  const wantsLuma =
    isTarget('lu.ma') ||
    isTarget('luma.com') ||
    (!hasExplicitSite &&
      (signals.locWords.includes('bengaluru') ||
        signals.locWords.includes('bangalore') ||
        signals.coreTerms.some((t) => ['ai', 'startup', 'founder', 'design', 'ui', 'ux', 'product', 'web3'].includes(t))));

  if (wantsLuma && !signals.targetUrl?.includes('lu.ma') && !signals.targetUrl?.includes('luma.com')) {
    browsedSet.add('lu.ma');
    const lumaPage = signals.locWords.includes('bengaluru') || signals.locWords.includes('bangalore')
      ? 'https://lu.ma/bengaluru'
      : 'https://luma.com/discover';
    tasks.push(
      crawlCustomWebsiteForEvents(lumaPage, refDate, windowEndISO, signals).then((crawled) => {
        candidates.push(...crawled.events);
        for (const s of crawled.sources) sourceMap.set(s.url, s.title);
      })
    );
  }

  await Promise.all(tasks);

  // Deduplicate and score strictly against user's typed content/theme & target website
  const seen = new Set<string>();
  const deduped = candidates.filter((c) => {
    const k = `${c.date}|${c.title.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);

    if (c.mode === 'in-person' && signals.locWords.length > 0) {
      const hay = `${c.venue} ${c.organizer} ${c.description}`.toLowerCase();
      const matchesCity = signals.locWords.some((w) => hay.includes(w));
      if (!matchesCity && !hay.includes('online') && !hay.includes('india')) {
        return false;
      }
    }
    return true;
  });

  const scored = deduped.map((c) => {
    const titleLower = c.title.toLowerCase();
    const tagsLower = (c.tags || []).join(' ').toLowerCase();
    const bodyLower = `${c.venue} ${c.organizer} ${c.description}`.toLowerCase();
    let topicHits = 0;
    let score = 0;

    for (const term of signals.coreTerms) {
      if (titleLower.includes(term)) {
        score += 6;
        topicHits++;
      } else if (tagsLower.includes(term)) {
        score += 4;
        topicHits++;
      } else if (bodyLower.includes(term)) {
        score += 2;
        topicHits++;
      }
    }

    for (const syn of signals.expandedTerms) {
      if (signals.coreTerms.includes(syn)) continue;
      if (titleLower.includes(syn) || tagsLower.includes(syn)) {
        score += 3;
        topicHits++;
      } else if (bodyLower.includes(syn)) {
        score += 1;
        topicHits++;
      }
    }

    // Website match boost
    if (targetHost) {
      try {
        const applyHost = new URL(c.applyUrl).hostname.replace(/^www\./i, '').toLowerCase();
        const srcHost = new URL(c.sourceUrl).hostname.replace(/^www\./i, '').toLowerCase();
        if (applyHost.endsWith(targetHost) || srcHost.endsWith(targetHost)) {
          score += 10;
        }
      } catch {
        // ignore
      }
    }

    if (c.mode === 'online' || c.mode === 'hybrid') score += 1;
    if (/^[a-z0-9\s\p{P}]+$/iu.test(c.title)) score += 1;
    return { item: c, score, topicHits };
  });

  // Strict topic relevance rule: when the user typed specific theme/topic keywords,
  // filter out completely unrelated 0-hit events so off-topic defaults never masquerade as results!
  const hasSpecificTopic = signals.coreTerms.length > 0;
  const matchedOnly = hasSpecificTopic
    ? scored.filter((s) => s.topicHits > 0)
    : scored;

  const finalPool =
    matchedOnly.length > 0
      ? matchedOnly
      : hasExplicitSite
      ? scored
      : [];

  finalPool.sort((a, b) => b.topicHits - a.topicHits || b.score - a.score || a.item.date.localeCompare(b.item.date));

  return {
    candidates: finalPool.map((s) => s.item),
    sources: Array.from(sourceMap.entries()).map(([url, title]) => ({ url, title })),
    browsedSites: Array.from(browsedSet),
  };
}

export async function searchUpcomingEvents(params: {
  referenceDate: string;
  topic?: string;
  location?: string;
  website?: string;
}): Promise<EventSearchResult> {
  const refDate = /^\d{4}-\d{2}-\d{2}$/.test(params.referenceDate)
    ? params.referenceDate
    : new Date().toISOString().slice(0, 10);
  const refObj = new Date(`${refDate}T00:00:00Z`);
  const nextMonthObj = new Date(Date.UTC(refObj.getUTCFullYear(), refObj.getUTCMonth() + 1, 1));
  const nextMonthEndObj = new Date(Date.UTC(refObj.getUTCFullYear(), refObj.getUTCMonth() + 2, 0));

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const thisMonthPrefix = refDate.slice(0, 7);
  const thisMonthName = `${monthNames[refObj.getUTCMonth()]} ${refObj.getUTCFullYear()}`;
  const nextMonthName = `${monthNames[nextMonthObj.getUTCMonth()]} ${nextMonthObj.getUTCFullYear()}`;
  const windowEndISO = nextMonthEndObj.toISOString().slice(0, 10);

  const signals = parseTargetWebsiteAndTopic(
    params.topic || '',
    params.website || '',
    params.location || ''
  );
  const topicStr = signals.cleanedTopic || 'coding hackathons, developer meetups, AI workshops, and student tech events';
  const locStr = params.location?.trim() || 'Online and India / global student events';

  const finalizeEventList = (
    rawEvents: unknown[],
    sources: Array<{ url: string; title?: string }>
  ): DiscoveredWebEvent[] => {
    const events: DiscoveredWebEvent[] = [];
    const refYear = refObj.getUTCFullYear();

    for (let i = 0; i < rawEvents.length; i++) {
      const item = rawEvents[i];
      if (!item || typeof item !== 'object') continue;
      const ev = item as Record<string, unknown>;
      const title = String(ev.title || '').trim().slice(0, 140);
      if (!title) continue;

      const date = normalizeDateString(String(ev.date || ''), refYear);
      if (!date || date < refDate || date > windowEndISO) continue;

      let applyUrl = String(ev.applyUrl || ev.url || '').trim();
      if (!/^https?:\/\//i.test(applyUrl)) {
        const lowerTitle = title.toLowerCase();
        const matchedSource = sources.find((s) =>
          lowerTitle.split(/\s+/).some((w) => w.length > 3 && (s.title || s.url).toLowerCase().includes(w))
        );
        applyUrl = matchedSource?.url || sources[0]?.url || '';
      }
      if (!/^https?:\/\//i.test(applyUrl)) continue;

      const startTime = normalizeTimeString(String(ev.startTime || '18:00'));
      let endTime = normalizeTimeString(String(ev.endTime || '20:30'));
      if (endTime <= startTime) {
        const [sh, sm] = startTime.split(':').map(Number);
        endTime = `${String(Math.min(23, (sh || 18) + 2)).padStart(2, '0')}:${String(sm || 0).padStart(2, '0')}`;
      }

      const modeRaw = String(ev.mode || 'online').toLowerCase();
      const mode: DiscoveredWebEvent['mode'] =
        modeRaw.includes('in') || modeRaw.includes('offline')
          ? 'in-person'
          : modeRaw.includes('hybrid')
          ? 'hybrid'
          : 'online';

      const catRaw = String(ev.category || 'hackathon').toLowerCase();
      const category: DiscoveredWebEvent['category'] =
        catRaw === 'coding' || catRaw === 'learning' || catRaw === 'project'
          ? catRaw
          : 'hackathon';

      const evMonthIdx = Number(date.slice(5, 7)) - 1;
      const evYear = date.slice(0, 4);
      const resolvedVenue = String(
        ev.venue || ev.location || (mode === 'online' ? 'Online' : 'Venue TBA')
      )
        .trim()
        .slice(0, 100);

      let sourceName = String(ev.sourceName || '').trim();
      if (!sourceName) {
        try {
          sourceName = new URL(applyUrl).hostname.replace(/^www\./i, '');
        } catch {
          sourceName = 'Web';
        }
      }

      events.push({
        id: `web-${date}-${i}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12)}`,
        title,
        date,
        startTime,
        endTime,
        venue: resolvedVenue,
        location: resolvedVenue,
        organizer: String(ev.organizer || '').trim().slice(0, 100),
        mode,
        category,
        applyUrl,
        description: String(ev.description || '').trim().slice(0, 260),
        sourceName,
        monthLabel: `${monthNames[evMonthIdx] || ''} ${evYear}`.trim(),
        monthBucket: date.slice(0, 7) === thisMonthPrefix ? 'this_month' : 'next_month',
      });
    }

    events.sort((a, b) => a.date.localeCompare(b.date));
    return events;
  };

  // Run live direct browsing + structured platform feeds in parallel with Gemini Google Search (if configured)
  const liveFeedPromise = fetchLivePublicTechEvents(refDate, windowEndISO, signals);

  const ai = getGeminiClient();
  let geminiEvents: DiscoveredWebEvent[] = [];
  let geminiSources: Array<{ url: string; title?: string }> = [];

  if (ai) {
    const siteDirective = signals.targetHostname
      ? `\nTarget Website Filter: Search specifically on ${signals.targetUrl || signals.targetHostname} (use site:${signals.targetHostname} when searching).`
      : '';
    const searchPrompt = `Search the live web for real upcoming EVENING or weekend events, hackathons, competitions, and workshops strictly matching the user's requested content/theme between ${refDate} and ${windowEndISO} (${thisMonthName} and ${nextMonthName}).
Requested Content / Theme: "${topicStr}"
City / Mode preference: "${locStr}"${siteDirective}

Return ONLY valid JSON:
{
  "events": [
    {
      "title": "Exact official event name matching the requested theme",
      "date": "YYYY-MM-DD (must fall between ${refDate} and ${windowEndISO})",
      "startTime": "HH:MM (24h, default evening like 18:00 if evening/flexible)",
      "endTime": "HH:MM (24h, e.g. 20:30)",
      "venue": "Venue name or Online platform",
      "organizer": "Organizer or community name",
      "mode": "online" | "in-person" | "hybrid",
      "category": "hackathon" | "coding" | "learning" | "project",
      "applyUrl": "Exact direct https:// registration or official event URL from search results",
      "description": "1-2 sentence summary relevant to ${topicStr}"
    }
  ]
}

CRITICAL RULES:
- Every event MUST genuinely match "${topicStr}"${signals.targetHostname ? ` and come from ${signals.targetHostname}` : ''}.
- Every event MUST have an authentic https:// registration/event URL from Google Search results.
- Cover both ${thisMonthName} and ${nextMonthName} when available (aim for 6-10 real upcoming events).`;

    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: 'gemini-helium',
          input: searchPrompt,
          system_instruction:
            'You are a live web event scout. Use Google Search to browse the exact topic, theme, and website requested by the user and return real upcoming events with verified registration URLs.',
          tools: [{ type: 'google_search' }],
          store: false,
        }),
        45000
      );

      const seenUrls = new Set<string>();
      for (const step of interaction.steps ?? []) {
        if (step.type === 'model_output') {
          for (const block of step.content ?? []) {
            if (block.type === 'text') {
              for (const ann of block.annotations ?? []) {
                if (ann.type === 'url_citation' && ann.url && !seenUrls.has(ann.url)) {
                  seenUrls.add(ann.url);
                  geminiSources.push({ url: ann.url, title: ann.title });
                }
              }
            }
          }
        }
      }

      let rawText = (interaction.output_text ?? '').trim();
      let parsed = extractJsonObjectOrArray(rawText);

      const hasEventsArray =
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        Array.isArray((parsed as Record<string, unknown>).events);

      if (!hasEventsArray && !Array.isArray(parsed) && rawText) {
        const structuringInteraction = await withTimeout(
          ai.interactions.create({
            model: 'gemini-helium',
            input: `Extract the discovered upcoming events into strict JSON using ONLY events and URLs present below.\n\nGrounded Text:\n${rawText}\n\nVerified Citation URLs:\n${geminiSources.map((s) => `- ${s.title || 'Link'}: ${s.url}`).join('\n')}`,
            system_instruction: 'Convert the provided web search summary and verified URLs into clean event JSON without inventing any dates or links.',
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: {
                type: 'object',
                properties: {
                  events: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        title: { type: 'string' },
                        date: { type: 'string' },
                        startTime: { type: 'string' },
                        endTime: { type: 'string' },
                        venue: { type: 'string' },
                        organizer: { type: 'string' },
                        mode: { type: 'string' },
                        category: { type: 'string' },
                        applyUrl: { type: 'string' },
                        description: { type: 'string' },
                      },
                      required: ['title', 'date', 'applyUrl'],
                    },
                  },
                },
                required: ['events'],
              },
            },
            store: false,
          }),
          25000
        );
        rawText = (structuringInteraction.output_text ?? '').trim();
        parsed = extractJsonObjectOrArray(rawText);
      }

      const rawEvents = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).events)
        ? ((parsed as Record<string, unknown>).events as unknown[])
        : [];

      geminiEvents = finalizeEventList(rawEvents, geminiSources);
    } catch (err) {
      console.warn('Gemini Google Search event discovery falling back to live web crawl:', err instanceof Error ? err.message : err);
    }
  }

  const liveFeed = await liveFeedPromise;
  const mergedSourcesMap = new Map<string, string>();
  for (const s of [...geminiSources, ...liveFeed.sources]) {
    if (s.url && !mergedSourcesMap.has(s.url)) {
      mergedSourcesMap.set(s.url, s.title || s.url);
    }
  }
  const mergedSources = Array.from(mergedSourcesMap.entries()).map(([url, title]) => ({ url, title }));
  const browsedSites = Array.from(
    new Set([
      ...(geminiEvents.length > 0 ? ['Google Web Search'] : []),
      ...liveFeed.browsedSites,
    ])
  );

  if (geminiEvents.length >= 4 && !signals.targetHostname) {
    return {
      events: geminiEvents,
      sources: mergedSources,
      groundingSources: mergedSources,
      browsedSites,
      windowLabel: `${thisMonthName} & ${nextMonthName}`,
    };
  }

  // Combine Gemini results (if any) with live web/site crawl results
  const combinedRaw: unknown[] = [...geminiEvents];
  const seenKey = new Set(geminiEvents.map((e) => `${e.date}|${e.title.toLowerCase()}`));

  const liveThisMonth = liveFeed.candidates.filter((c) => c.date.slice(0, 7) === thisMonthPrefix).slice(0, 6);
  const liveNextMonth = liveFeed.candidates.filter((c) => c.date.slice(0, 7) !== thisMonthPrefix).slice(0, 6);
  const selectedLive = [...liveThisMonth, ...liveNextMonth, ...liveFeed.candidates].slice(0, 12);

  for (const c of selectedLive) {
    const k = `${c.date}|${c.title.toLowerCase()}`;
    if (!seenKey.has(k)) {
      seenKey.add(k);
      combinedRaw.push(c);
    }
  }

  // Optional Groq AI ranking/summary ONLY over verified live-crawled events
  const groqKey = getGroqApiKey();
  if (groqKey && geminiEvents.length === 0 && liveFeed.candidates.length > 3) {
    try {
      const topCandidates = liveFeed.candidates.slice(0, 20);
      const curationPrompt = `From the REAL live-fetched upcoming events below (happening between ${refDate} and ${windowEndISO}), pick up to 10 best matches for:
Content / Theme: "${topicStr}"
City / Mode: "${locStr}"${signals.targetHostname ? `\nPreferred Website: "${signals.targetHostname}"` : ''}

Try to include events across BOTH ${thisMonthName} AND ${nextMonthName} when available.
IMPORTANT: Copy each chosen event's exact "applyUrl", "date", and "title" verbatim — NEVER invent URLs or dates!

LIVE EVENTS JSON:
${JSON.stringify(
  topCandidates.map((c) => ({
    title: c.title,
    date: c.date,
    startTime: c.startTime,
    endTime: c.endTime,
    venue: c.venue,
    organizer: c.organizer,
    mode: c.mode,
    category: c.category,
    applyUrl: c.applyUrl,
    description: c.description,
    sourceName: c.sourceName,
  }))
)}

Return ONLY valid JSON: { "events": [ ...same fields... ] }`;

      const rawAiText = await callGroqAPI(
        curationPrompt,
        'You curate real upcoming events strictly matching the user theme and website. Return JSON without inventing any links or dates.'
      );
      const parsedCurated = extractJsonObjectOrArray(rawAiText);
      const curatedArr = Array.isArray(parsedCurated)
        ? parsedCurated
        : parsedCurated &&
          typeof parsedCurated === 'object' &&
          Array.isArray((parsedCurated as Record<string, unknown>).events)
        ? ((parsedCurated as Record<string, unknown>).events as unknown[])
        : [];

      const candidateByUrl = new Map(topCandidates.map((c) => [c.applyUrl, c]));
      const verifiedCurated = curatedArr
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(
              item &&
                typeof item === 'object' &&
                candidateByUrl.has(String((item as Record<string, unknown>).applyUrl || '').trim())
            )
        )
        .map((item) => {
          const url = String(item.applyUrl || '').trim();
          const orig = candidateByUrl.get(url);
          return {
            ...orig,
            ...item,
            venue: String(item.venue || orig?.venue || 'Online').trim(),
            organizer: String(item.organizer || orig?.organizer || '').trim(),
            description: String(item.description || orig?.description || '').trim(),
            sourceName: orig?.sourceName,
          };
        });

      const finalized = finalizeEventList(verifiedCurated, mergedSources);
      if (finalized.length > 0) {
        return {
          events: finalized,
          sources: mergedSources,
          groundingSources: mergedSources,
          browsedSites,
          windowLabel: `${thisMonthName} & ${nextMonthName}`,
        };
      }
    } catch (err) {
      console.warn('Groq curation fallback to deterministic ranking:', err instanceof Error ? err.message : err);
    }
  }

  const finalEvents = finalizeEventList(combinedRaw, mergedSources).slice(0, 12);
  let note: string | undefined;
  if (finalEvents.length === 0) {
    note = signals.targetHostname
      ? `Searched ${signals.targetHostname} for "${topicStr}" between ${refDate} and ${windowEndISO}, but no matching upcoming dated events were exposed in that page's public feed/HTML. Try leaving Website blank to browse across all event sites, or point to an event listing URL (e.g. https://lu.ma/bengaluru or unstop.com).`
      : `No upcoming verified events matched "${topicStr}" in ${thisMonthName}–${nextMonthName}. Try a shorter keyword (e.g. "cybersecurity", "robotics", "AI", "design") or specify an event site like unstop.com or devpost.com.`;
  }

  return {
    events: finalEvents,
    sources: mergedSources,
    groundingSources: mergedSources,
    browsedSites,
    windowLabel: `${thisMonthName} & ${nextMonthName}`,
    note,
  };
}

export interface ScannedEmailInput {
  id: string;
  subject: string;
  from: string;
  date: string;
  isoDate?: string;
  snippet: string;
  bodyExcerpt: string;
  links?: string[];
}

export interface EmailScheduleFinding {
  emailId: string;
  subject: string;
  from: string;
  emailType:
    | 'registration'
    | 'invitation'
    | 'interview'
    | 'deadline'
    | 'cancellation'
    | 'reschedule'
    | 'other';
  eventTitle: string;
  extractedDate: string;
  extractedStartTime: string;
  extractedEndTime: string;
  link?: string;
  statusSummary: string;
}

export interface ProposedScheduleFix {
  id: string;
  type: 'add' | 'reschedule' | 'cancel_existing';
  emailId: string;
  emailSubject: string;
  reason: string;
  targetProductivityId?: number;
  title: string;
  category: 'hackathon' | 'coding' | 'project' | 'learning' | 'goal';
  date: string;
  startTime: string;
  endTime: string;
  priority: 'low' | 'medium' | 'high';
  notes: string;
  attendanceNote: string;
  conflictWarning?: string;
  link?: string;
}

export interface EmailSyncAnalysisResult {
  summary: string;
  scannedCount: number;
  relevantCount: number;
  findings: EmailScheduleFinding[];
  proposedFixes: ProposedScheduleFix[];
}

function extractFirstTimeRange(text: string): { startTime: string; endTime: string } {
  const m = text.match(
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i
  );
  const to24 = (hRaw: number, minRaw: number, mer?: string): string => {
    let h = hRaw;
    const min = Math.min(59, Math.max(0, minRaw || 0));
    const lowerMer = (mer || '').toLowerCase();
    if (lowerMer === 'pm' && h < 12) h += 12;
    if (lowerMer === 'am' && h === 12) h = 0;
    return `${String(Math.min(23, Math.max(0, h))).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  };

  if (m) {
    const startMer = m[3] || m[6];
    const startTime = to24(Number(m[1]), Number(m[2] || 0), startMer);
    let endTime = to24(Number(m[4]), Number(m[5] || 0), m[6]);
    if (endTime <= startTime) {
      const [sh, sm] = startTime.split(':').map(Number);
      endTime = `${String(Math.min(23, (sh || 18) + 2)).padStart(2, '0')}:${String(sm || 0).padStart(2, '0')}`;
    }
    return { startTime, endTime };
  }

  const single = text.match(/\b(\d{1,2}):(\d{2})\s*(am|pm)?\b|\b(\d{1,2})\s*(am|pm)\b/i);
  if (single) {
    const hr = Number(single[1] || single[4]);
    const mn = Number(single[2] || 0);
    const mer = single[3] || single[5];
    if (hr >= 0 && hr <= 23) {
      const startTime = to24(hr, mn, mer);
      const [sh, sm] = startTime.split(':').map(Number);
      const endTime = `${String(Math.min(23, (sh || 18) + 2)).padStart(2, '0')}:${String(sm || 0).padStart(2, '0')}`;
      return { startTime, endTime };
    }
  }

  return { startTime: '18:00', endTime: '20:00' };
}

function extractBestDateFromEmailText(text: string, refDate: string, refYear: number): string | null {
  const isoMatch = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    const d = normalizeDateString(isoMatch[1], refYear);
    if (d && d >= refDate) return d;
  }

  const namedDateMatch = text.match(
    /\b(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*(?:\s*,?\s*20\d{2})?|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?(?:\s*,?\s*20\d{2})?)\b/i
  );
  if (namedDateMatch) {
    const d = normalizeDateString(namedDateMatch[1], refYear);
    if (d && d >= refDate) return d;
  }

  return null;
}

function titleTokenOverlap(a: string, b: string): number {
  const tokA = new Set(
    a
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3)
  );
  const tokB = new Set(
    b
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3)
  );
  let hits = 0;
  for (const w of tokA) {
    if (tokB.has(w)) hits++;
  }
  return hits;
}

export async function analyzeEmailsAndFixSchedule(params: {
  emails: ScannedEmailInput[];
  referenceDate: string;
  defaultMinAttendance: number;
  upcomingDays: Array<{
    date: string;
    dayName: string;
    reason: string;
    eligibleForProductivityLeave: boolean;
    scheduledClassCount: number;
    hasOneCredit: boolean;
    hasLab: boolean;
    oneCreditSubjectNames: string[];
    labSubjectNames: string[];
    atRiskSubjectNames: string[];
    subjectNames: string[];
  }>;
  existingProductivity: Array<{
    id: number;
    title: string;
    category: string;
    date: string;
    startTime: string;
    endTime: string;
    priority: 'low' | 'medium' | 'high';
    notes: string;
    completed: boolean;
  }>;
}): Promise<EmailSyncAnalysisResult> {
  const refDate = /^\d{4}-\d{2}-\d{2}$/.test(params.referenceDate)
    ? params.referenceDate
    : new Date().toISOString().slice(0, 10);
  const refYear = Number(refDate.slice(0, 4)) || 2026;
  const minFloor = Math.max(75, params.defaultMinAttendance || 75);

  const emails = params.emails.slice(0, 30);
  if (emails.length === 0) {
    return {
      summary: 'No recent emails found in Gmail to scan.',
      scannedCount: 0,
      relevantCount: 0,
      findings: [],
      proposedFixes: [],
    };
  }

  const dayLookup = new Map(params.upcomingDays.map((d) => [d.date, d]));
  const nextSafeEveningOrFreeDay = (afterDate = refDate): string => {
    const match = params.upcomingDays.find(
      (d) =>
        d.date >= afterDate &&
        (d.eligibleForProductivityLeave || d.scheduledClassCount === 0)
    );
    return match?.date || params.upcomingDays.find((d) => d.date >= afterDate)?.date || refDate;
  };

  const evaluateAttendanceSafety = (
    targetDate: string,
    startTime: string,
    endTime: string,
    isFixedExternalTime: boolean
  ): {
    finalDate: string;
    finalStartTime: string;
    finalEndTime: string;
    attendanceNote: string;
    conflictWarning?: string;
  } => {
    const day = dayLookup.get(targetDate);
    let finalDate = targetDate;
    let finalStart = normalizeTimeString(startTime || '18:00');
    let finalEnd = normalizeTimeString(endTime || '20:00');
    if (finalEnd <= finalStart) {
      const [sh, sm] = finalStart.split(':').map(Number);
      const safeHour = Number.isFinite(sh) ? sh : 18;
      const safeMin = Number.isFinite(sm) ? sm : 0;
      const endTotal = Math.min(23 * 60 + 59, safeHour * 60 + safeMin + 120);
      finalEnd = `${String(Math.floor(endTotal / 60)).padStart(2, '0')}:${String(endTotal % 60).padStart(2, '0')}`;
    }

    if (!day) {
      return {
        finalDate,
        finalStartTime: finalStart,
        finalEndTime: finalEnd,
        attendanceNote: 'Scheduled on target date.',
      };
    }

    const hasProtectedClasses =
      day.scheduledClassCount > 0 && !day.eligibleForProductivityLeave;

    if (!hasProtectedClasses) {
      return {
        finalDate,
        finalStartTime: finalStart,
        finalEndTime: finalEnd,
        attendanceNote:
          day.scheduledClassCount === 0
            ? `Safe off-day / holiday (${day.dayName})`
            : `Attendance-safe day (≥${minFloor}%, no 1-credit or lab)`,
      };
    }

    const blockedWhy: string[] = [];
    if (day.hasOneCredit) blockedWhy.push(`1-credit (${day.oneCreditSubjectNames.join(', ')})`);
    if (day.hasLab) blockedWhy.push(`Lab (${day.labSubjectNames.join(', ')})`);
    if (day.atRiskSubjectNames.length > 0) {
      blockedWhy.push(`<${minFloor}% risk (${day.atRiskSubjectNames.join(', ')})`);
    }
    const reasonLabel = blockedWhy.join(' & ') || `>=${minFloor}% class protection`;

    // If during normal daytime classes (before 17:30), protect attendance!
    if (finalStart < '17:30') {
      if (!isFixedExternalTime) {
        finalStart = '18:00';
        finalEnd = '20:00';
        return {
          finalDate,
          finalStartTime: finalStart,
          finalEndTime: finalEnd,
          attendanceNote: `Moved to evening (18:00–20:00) so you do not miss ${reasonLabel}.`,
        };
      }
      return {
        finalDate,
        finalStartTime: finalStart,
        finalEndTime: finalEnd,
        attendanceNote: `Protected rule alert: attend your classes for ${reasonLabel}.`,
        conflictWarning: `Event time (${finalStart}–${finalEnd}) overlaps ${reasonLabel}. Keep classes covered before attending.`,
      };
    }

    return {
      finalDate,
      finalStartTime: finalStart,
      finalEndTime: finalEnd,
      attendanceNote: `Evening slot outside class hours — protects ${reasonLabel}.`,
    };
  };

  // Helper to run deterministic regex extraction if AI returns empty or fails
  const heuristicAnalyzeEmails = (): EmailSyncAnalysisResult => {
    const findings: EmailScheduleFinding[] = [];
    const proposedFixes: ProposedScheduleFix[] = [];
    const emailById = new Map(emails.map((e) => [e.id, e]));

    for (const em of emails) {
      const combined = `${em.subject}\n${em.snippet}\n${em.bodyExcerpt}`;
      const lower = combined.toLowerCase();
      const looksScheduleRelevant =
        /\b(hackathon|workshop|webinar|meetup|interview|assessment|shortlisted|registered|registration|confirmed|confirmation|rsvp|ticket|submission|deadline|cancelled|canceled|rescheduled|postponed|seminar|bootcamp|coding\s*contest|codeforces|unstop|devpost|lu\.ma|luma|eventbrite)\b/i.test(
          combined
        );
      if (!looksScheduleRelevant) continue;

      const isCancellation = /\b(cancelled|canceled|called\s+off|withdrawn)\b/i.test(lower);
      const isReschedule = /\b(rescheduled|postponed|new\s+date|moved\s+to|time\s+changed)\b/i.test(lower);
      const isInterview = /\b(interview|assessment|coding\s*round|shortlisted|test\s*link)\b/i.test(lower);
      const isDeadline = /\b(deadline|last\s*date|due\s*date|submission)\b/i.test(lower);
      const isRegistration = /\b(registered|registration|confirmed|confirmation|ticket|seat\s*booked|you['’]?re\s+in)\b/i.test(lower);

      const emailType: EmailScheduleFinding['emailType'] = isCancellation
        ? 'cancellation'
        : isReschedule
        ? 'reschedule'
        : isInterview
        ? 'interview'
        : isDeadline
        ? 'deadline'
        : isRegistration
        ? 'registration'
        : 'invitation';

      const extractedDate =
        extractBestDateFromEmailText(combined, refDate, refYear) ||
        (isCancellation ? '' : nextSafeEveningOrFreeDay(refDate));
      const { startTime, endTime } = extractFirstTimeRange(combined);
      const primaryLink = em.links?.[0];
      const cleanTitle = em.subject
        .replace(/^(re|fwd|fw)\s*:\s*/gi, '')
        .replace(/^(registration confirmed|you'?re registered|invitation|reminder)\s*[-:]\s*/i, '')
        .trim()
        .slice(0, 110);

      findings.push({
        emailId: em.id,
        subject: em.subject,
        from: em.from,
        emailType,
        eventTitle: cleanTitle || em.subject.slice(0, 110),
        extractedDate: extractedDate || refDate,
        extractedStartTime: startTime,
        extractedEndTime: endTime,
        link: primaryLink,
        statusSummary: isCancellation
          ? 'Email reports event/session cancellation.'
          : isReschedule
          ? 'Email reports updated date/time.'
          : isRegistration
          ? 'Confirmed registration / ticket found in inbox.'
          : isInterview
          ? 'Interview or assessment schedule found.'
          : isDeadline
          ? 'Submission / project deadline found.'
          : 'Upcoming event invite found.',
      });

      const matchedExisting = params.existingProductivity.find(
        (p) =>
          p.notes.includes(`[Gmail:${em.id}]`) ||
          titleTokenOverlap(p.title, cleanTitle) >= 2
      );

      if (isCancellation && matchedExisting) {
        proposedFixes.push({
          id: `fix-cancel-${em.id}-${matchedExisting.id}`,
          type: 'cancel_existing',
          emailId: em.id,
          emailSubject: em.subject,
          reason: `Email confirms "${matchedExisting.title}" was cancelled.`,
          targetProductivityId: matchedExisting.id,
          title: matchedExisting.title,
          category: (matchedExisting.category as ProposedScheduleFix['category']) || 'goal',
          date: matchedExisting.date,
          startTime: matchedExisting.startTime,
          endTime: matchedExisting.endTime,
          priority: matchedExisting.priority,
          notes: matchedExisting.notes,
          attendanceNote: 'Frees up slot in your productivity schedule.',
          link: primaryLink,
        });
        continue;
      }

      if (isReschedule && matchedExisting && extractedDate) {
        const safety = evaluateAttendanceSafety(extractedDate, startTime, endTime, isInterview);
        proposedFixes.push({
          id: `fix-resched-${em.id}-${matchedExisting.id}`,
          type: 'reschedule',
          emailId: em.id,
          emailSubject: em.subject,
          reason: `Rescheduled from ${matchedExisting.date} (${matchedExisting.startTime}) based on email update.`,
          targetProductivityId: matchedExisting.id,
          title: matchedExisting.title,
          category: (matchedExisting.category as ProposedScheduleFix['category']) || 'hackathon',
          date: safety.finalDate,
          startTime: safety.finalStartTime,
          endTime: safety.finalEndTime,
          priority: isInterview ? 'high' : matchedExisting.priority,
          notes: `[Gmail:${em.id}] ${primaryLink || ''} ${matchedExisting.notes}`.trim().slice(0, 390),
          attendanceNote: safety.attendanceNote,
          conflictWarning: safety.conflictWarning,
          link: primaryLink,
        });
        continue;
      }

      if (!matchedExisting && extractedDate && !isCancellation) {
        const safety = evaluateAttendanceSafety(extractedDate, startTime, endTime, isInterview || isRegistration);
        const cat: ProposedScheduleFix['category'] = /hack/i.test(combined)
          ? 'hackathon'
          : /project|submission/i.test(combined)
          ? 'project'
          : /workshop|bootcamp|seminar|meetup|webinar/i.test(combined)
          ? 'learning'
          : /interview|assessment|coding|dsa|contest/i.test(combined)
          ? 'coding'
          : 'goal';
        proposedFixes.push({
          id: `fix-add-${em.id}`,
          type: 'add',
          emailId: em.id,
          emailSubject: em.subject,
          reason: `${isRegistration ? 'Confirmed registration' : isInterview ? 'Scheduled interview/assessment' : isDeadline ? 'Tracked deadline prep' : 'Event from email'} on ${safety.finalDate}.`,
          title: `${cleanTitle || 'Email Event'}`.slice(0, 120),
          category: cat,
          date: safety.finalDate,
          startTime: safety.finalStartTime,
          endTime: safety.finalEndTime,
          priority: isInterview || isDeadline || isRegistration ? 'high' : 'medium',
          notes: `[Gmail:${em.id}]${isRegistration ? ' [Going]' : ''} ${primaryLink ? primaryLink : ''}`.trim().slice(0, 390),
          attendanceNote: safety.attendanceNote,
          conflictWarning: safety.conflictWarning,
          link: primaryLink,
        });
      }

      void emailById;
    }

    return {
      summary:
        proposedFixes.length > 0
          ? `Scanned ${emails.length} recent emails, tracked ${findings.length} schedule email${findings.length === 1 ? '' : 's'}, and prepared ${proposedFixes.length} attendance-safe schedule fix${proposedFixes.length === 1 ? '' : 'es'}.`
          : `Scanned ${emails.length} recent emails (${findings.length} schedule-related found; no pending schedule fixes needed).`,
      scannedCount: emails.length,
      relevantCount: findings.length,
      findings,
      proposedFixes: proposedFixes.slice(0, 12),
    };
  };

  const compactEmailsText = emails
    .map(
      (e) =>
        `ID=${e.id} | Received=${e.isoDate || e.date} | From=${e.from} | Subject=${e.subject} | Links=[${(e.links || []).slice(0, 3).join(', ')}] | Body=${e.bodyExcerpt || e.snippet}`
    )
    .join('\n---\n');

  const compactDaysText = params.upcomingDays
    .slice(0, 45)
    .map(
      (d) =>
        `${d.date} (${d.dayName}): leaveSafe=${d.eligibleForProductivityLeave}, classes=${d.scheduledClassCount}${d.hasOneCredit ? ', HAS_1_CREDIT' : ''}${d.hasLab ? ', HAS_LAB' : ''}${d.atRiskSubjectNames.length > 0 ? ', BELOW_75_RISK' : ''}`
    )
    .join('\n');

  const compactExistingText =
    params.existingProductivity.length > 0
      ? params.existingProductivity
          .slice(0, 40)
          .map(
            (p) =>
              `id=${p.id} | ${p.date} ${p.startTime}-${p.endTime} | ${p.title} (${p.category}, priority=${p.priority}) | notes=${p.notes}`
          )
          .join('\n')
      : '(None yet)';

  const systemInstruction = `You are AttendWise Email-to-Schedule Assistant.
Your job is to inspect the student's scanned Gmail messages and propose safe fixes to their productivity schedule while STRICTLY protecting:
1. All 1-credit courses (NEVER skip classes).
2. All Lab sessions (NEVER skip classes).
3. Minimum ${minFloor}% attendance (do NOT schedule daytime events conflicting with classes; place prep/focus blocks in the evening 18:00-21:00 or on leaveSafe=true/0-class days, and if an existing lower-priority task overlaps a newly confirmed event, propose rescheduling that task to the next safe day).

Analyze emails for: hackathon/workshop/meetup registrations, confirmations, invites, interviews, assessments, deadlines, cancellations, or reschedules. Ignore marketing spam, receipts, OTPs, and social alerts unless an explicit confirmed user event is present.
Never emit duplicates for items already matching existingProductivity (check [Gmail:<id>] tags and titles) UNLESS the email cancels or reschedules it.

Return ONLY valid JSON:
{
  "summary": "1-2 concise plain sentences summarizing findings and proposed fixes",
  "findings": [
    {
      "emailId": "exact ID from input",
      "emailType": "registration"|"invitation"|"interview"|"deadline"|"cancellation"|"reschedule"|"other",
      "eventTitle": "clean concise title",
      "extractedDate": "YYYY-MM-DD",
      "extractedStartTime": "HH:MM",
      "extractedEndTime": "HH:MM",
      "link": "https://... or empty string",
      "statusSummary": "short 1-sentence summary"
    }
  ],
  "proposedFixes": [
    {
      "type": "add"|"reschedule"|"cancel_existing",
      "emailId": "exact ID from input",
      "targetProductivityId": integer or null,
      "title": "clean block/event title",
      "category": "hackathon"|"coding"|"project"|"learning"|"goal",
      "date": "YYYY-MM-DD (>= ${refDate})",
      "startTime": "HH:MM",
      "endTime": "HH:MM",
      "priority": "low"|"medium"|"high",
      "reason": "why this schedule fix is recommended",
      "isFixedTime": boolean,
      "link": "https://... or empty string"
    }
  ]
}`;

  const prompt = `Reference date (today): ${refDate}

EXISTING PRODUCTIVITY SCHEDULE:
${compactExistingText}

UPCOMING ATTENDANCE-SAFE DAYS:
${compactDaysText}

SCANNED EMAILS (${emails.length}):
${compactEmailsText}`;

  const normalizeAiOutput = (rawParsed: unknown): EmailSyncAnalysisResult | null => {
    if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) return null;
    const root = rawParsed as Record<string, unknown>;
    const emailMap = new Map(emails.map((e) => [e.id, e]));
    const prodMap = new Map(params.existingProductivity.map((p) => [p.id, p]));

    const rawFindings = Array.isArray(root.findings) ? root.findings : [];
    const findings: EmailScheduleFinding[] = [];
    for (const item of rawFindings) {
      if (!item || typeof item !== 'object') continue;
      const f = item as Record<string, unknown>;
      const emailId = String(f.emailId || '').trim();
      const srcEmail = emailMap.get(emailId);
      if (!srcEmail) continue;
      const rawType = String(f.emailType || 'other').toLowerCase();
      const emailType: EmailScheduleFinding['emailType'] =
        rawType === 'registration' ||
        rawType === 'invitation' ||
        rawType === 'interview' ||
        rawType === 'deadline' ||
        rawType === 'cancellation' ||
        rawType === 'reschedule'
          ? rawType
          : 'other';
      const extractedDate =
        normalizeDateString(String(f.extractedDate || ''), refYear) || srcEmail.isoDate || refDate;
      const startTime = normalizeTimeString(String(f.extractedStartTime || '18:00'));
      const endTime = normalizeTimeString(String(f.extractedEndTime || '20:00'));
      const link = String(f.link || srcEmail.links?.[0] || '').trim();

      findings.push({
        emailId,
        subject: srcEmail.subject,
        from: srcEmail.from,
        emailType,
        eventTitle: String(f.eventTitle || srcEmail.subject).trim().slice(0, 120),
        extractedDate,
        extractedStartTime: startTime,
        extractedEndTime: endTime,
        link: /^https?:\/\//i.test(link) ? link : undefined,
        statusSummary: String(f.statusSummary || srcEmail.snippet).trim().slice(0, 200),
      });
    }

    const rawFixes = Array.isArray(root.proposedFixes) ? root.proposedFixes : [];
    const proposedFixes: ProposedScheduleFix[] = [];
    const seenKeys = new Set<string>();

    for (const item of rawFixes) {
      if (!item || typeof item !== 'object') continue;
      const fx = item as Record<string, unknown>;
      const rawType = String(fx.type || 'add').toLowerCase();
      const type: ProposedScheduleFix['type'] =
        rawType === 'reschedule' || rawType === 'cancel_existing' ? rawType : 'add';

      const emailId = String(fx.emailId || '').trim();
      const srcEmail = emailMap.get(emailId);
      if (!srcEmail) continue;

      const targetIdNum = Number(fx.targetProductivityId);
      const targetExisting =
        Number.isInteger(targetIdNum) && targetIdNum > 0 ? prodMap.get(targetIdNum) : undefined;

      if ((type === 'reschedule' || type === 'cancel_existing') && !targetExisting) {
        continue;
      }

      const rawDate = normalizeDateString(String(fx.date || ''), refYear);
      const targetDate =
        rawDate && rawDate >= refDate
          ? rawDate
          : targetExisting?.date || nextSafeEveningOrFreeDay(refDate);
      const startTime = normalizeTimeString(String(fx.startTime || targetExisting?.startTime || '18:00'));
      const endTime = normalizeTimeString(String(fx.endTime || targetExisting?.endTime || '20:00'));
      const title = String(fx.title || targetExisting?.title || srcEmail.subject).trim().slice(0, 130);
      if (!title) continue;

      if (type === 'add') {
        const duplicate = params.existingProductivity.some(
          (p) =>
            p.notes.includes(`[Gmail:${emailId}]`) ||
            (p.date === targetDate && p.title.toLowerCase().trim() === title.toLowerCase().trim())
        );
        if (duplicate) continue;
      }

      const safety =
        type === 'cancel_existing'
          ? {
              finalDate: targetExisting!.date,
              finalStartTime: targetExisting!.startTime,
              finalEndTime: targetExisting!.endTime,
              attendanceNote: 'Removes cancelled event and frees your schedule.',
              conflictWarning: undefined,
            }
          : evaluateAttendanceSafety(
              targetDate,
              startTime,
              endTime,
              Boolean(fx.isFixedTime)
            );

      const catRaw = String(fx.category || 'coding').toLowerCase();
      const category: ProposedScheduleFix['category'] =
        catRaw === 'hackathon' || catRaw === 'project' || catRaw === 'learning' || catRaw === 'goal'
          ? catRaw
          : 'coding';
      const prioRaw = String(fx.priority || 'medium').toLowerCase();
      const priority: ProposedScheduleFix['priority'] =
        prioRaw === 'high' || prioRaw === 'low' ? prioRaw : 'medium';

      const linkRaw = String(fx.link || srcEmail.links?.[0] || '').trim();
      const safeLink = /^https?:\/\//i.test(linkRaw) ? linkRaw : undefined;
      const fixId = `fix-${type}-${emailId}-${targetExisting?.id ?? 'new'}`;
      if (seenKeys.has(fixId)) continue;
      seenKeys.add(fixId);

      proposedFixes.push({
        id: fixId,
        type,
        emailId,
        emailSubject: srcEmail.subject,
        reason: String(fx.reason || 'Detected schedule update in email.').trim().slice(0, 220),
        targetProductivityId: targetExisting?.id,
        title,
        category,
        date: safety.finalDate,
        startTime: safety.finalStartTime,
        endTime: safety.finalEndTime,
        priority,
        notes:
          type === 'cancel_existing'
            ? targetExisting!.notes
            : `[Gmail:${emailId}]${findings.find((f) => f.emailId === emailId)?.emailType === 'registration' ? ' [Going]' : ''} ${safeLink || ''}`.trim().slice(0, 390),
        attendanceNote: safety.attendanceNote,
        conflictWarning: safety.conflictWarning,
        link: safeLink,
      });
    }

    // Check for any newly added confirmed/high-priority block colliding with an existing lower-priority task
    for (const addFix of proposedFixes.filter((f) => f.type === 'add')) {
      const colliding = params.existingProductivity.find(
        (p) =>
          !p.completed &&
          p.date === addFix.date &&
          !(addFix.endTime <= p.startTime || addFix.startTime >= p.endTime) &&
          p.title.toLowerCase().trim() !== addFix.title.toLowerCase().trim() &&
          !proposedFixes.some((f) => f.targetProductivityId === p.id)
      );
      if (colliding) {
        const altDate = nextSafeEveningOrFreeDay(addDaysUTC(addFix.date, 1));
        const altSafety = evaluateAttendanceSafety(altDate, colliding.startTime, colliding.endTime, false);
        proposedFixes.push({
          id: `fix-resched-conflict-${colliding.id}`,
          type: 'reschedule',
          emailId: addFix.emailId,
          emailSubject: addFix.emailSubject,
          reason: `Overlaps "${addFix.title}" on ${addFix.date} — moved to next attendance-safe slot.`,
          targetProductivityId: colliding.id,
          title: colliding.title,
          category: (colliding.category as ProposedScheduleFix['category']) || 'coding',
          date: altSafety.finalDate,
          startTime: altSafety.finalStartTime,
          endTime: altSafety.finalEndTime,
          priority: colliding.priority,
          notes: colliding.notes,
          attendanceNote: altSafety.attendanceNote,
        });
      }
    }

    const summaryText =
      String(root.summary || '').trim() ||
      `Scanned ${emails.length} emails, tracked ${findings.length} relevant item${findings.length === 1 ? '' : 's'}, and prepared ${proposedFixes.length} schedule fix${proposedFixes.length === 1 ? '' : 'es'}.`;

    return {
      summary: summaryText,
      scannedCount: emails.length,
      relevantCount: findings.length,
      findings,
      proposedFixes: proposedFixes.slice(0, 14),
    };
  };

  const ai = getGeminiClient();
  if (ai) {
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: 'gemini-helium',
          input: prompt,
          system_instruction: systemInstruction,
          store: false,
        }),
        40000
      );
      const parsed = normalizeAiOutput(extractJsonObjectOrArray((interaction.output_text ?? '').trim()));
      if (parsed) return parsed;
    } catch (err) {
      console.warn('Gemini email-to-schedule analysis fallback:', err instanceof Error ? err.message : err);
    }
  }

  const groqKey = getGroqApiKey();
  if (groqKey) {
    try {
      const rawText = await callGroqAPI(prompt, systemInstruction);
      const parsed = normalizeAiOutput(extractJsonObjectOrArray(rawText));
      if (parsed) return parsed;
    } catch (err) {
      console.warn('Groq email-to-schedule analysis fallback:', err instanceof Error ? err.message : err);
    }
  }

  return heuristicAnalyzeEmails();
}

export type VoiceAllowedTab =
  | 'dashboard'
  | 'calendar'
  | 'attendance'
  | 'absence'
  | 'productivity'
  | 'analytics'
  | 'settings';

const VOICE_ALLOWED_TABS = new Set<string>([
  'dashboard',
  'calendar',
  'attendance',
  'absence',
  'productivity',
  'analytics',
  'settings',
]);

export interface VoiceAssistantContext {
  student_name: string;
  today_date: string;
  default_min_attendance: number;
  overall_percentage: number | null;
  total_attended: number;
  total_conducted: number;
  total_missed: number;
  subjects: Array<{
    name: string;
    code: string;
    credits: number;
    attended: number;
    conducted: number;
    percentage: number | null;
    required: number;
    status: string;
    safe_skips_now: number;
    safe_skips_semester: number;
    classes_needed_to_recover: number | null;
  }>;
  today_classes: Array<{
    subject: string;
    code: string;
    startTime: string;
    endTime: string;
    room: string;
    sessionType: string;
    status: string;
  }>;
}

export interface VoiceAssistantResult {
  reply: string;
  transcript?: string;
  navigateTo: VoiceAllowedTab | null;
  source: 'gemini' | 'groq' | 'local';
}

function detectRequestedTab(lower: string): VoiceAllowedTab | null {
  const navIntent = /\b(open|show|go to|navigate|take me to|switch to)\b/.test(lower);
  if (!navIntent) return null;
  if (/\bcalendar|schedule|timetable\b/.test(lower)) return 'calendar';
  if (/\babsence|leave|holiday|off day|bunk planner\b/.test(lower)) return 'absence';
  if (/\bproductivity|task|free day|hackathon|event\b/.test(lower)) return 'productivity';
  if (/\banalytic|chart|graph|report|trend\b/.test(lower)) return 'analytics';
  if (/\bsetting|profile|reminder|notification|theme\b/.test(lower)) return 'settings';
  if (/\battendance|subject|course\b/.test(lower)) return 'attendance';
  if (/\bdashboard|home|overview\b/.test(lower)) return 'dashboard';
  return null;
}

function answerVoiceLocally(question: string, ctx: VoiceAssistantContext): VoiceAssistantResult {
  const q = question.trim();
  const lower = q.toLowerCase();

  const requestedTab = detectRequestedTab(lower);
  if (requestedTab) {
    const labelMap: Record<VoiceAllowedTab, string> = {
      dashboard: 'Dashboard',
      calendar: 'Calendar',
      attendance: 'Attendance',
      absence: 'Absence Planner',
      productivity: 'Productivity',
      analytics: 'Analytics',
      settings: 'Settings',
    };
    return {
      reply: `Opening ${labelMap[requestedTab]} for you.`,
      navigateTo: requestedTab,
      source: 'local',
    };
  }

  // Specific subject match
  const matchedSubject = ctx.subjects.find((s) => {
    const name = s.name.toLowerCase();
    const code = s.code.toLowerCase();
    return (
      (code && code.length >= 2 && lower.includes(code)) ||
      (name && name.length >= 3 && lower.includes(name)) ||
      name
        .split(/\s+/)
        .filter((w) => w.length >= 4)
        .some((w) => lower.includes(w))
    );
  });

  if (matchedSubject) {
    if (matchedSubject.percentage === null || matchedSubject.conducted === 0) {
      return {
        reply: `${matchedSubject.name} has no classes recorded yet.`,
        navigateTo: null,
        source: 'local',
      };
    }
    const creditNote =
      matchedSubject.credits === 1
        ? ' This is a 1-credit subject, so avoid skipping it.'
        : '';
    if (matchedSubject.percentage < matchedSubject.required) {
      const recoveryText =
        matchedSubject.classes_needed_to_recover !== null
          ? ` You need to attend the next ${matchedSubject.classes_needed_to_recover} classes in a row to reach ${matchedSubject.required}%.`
          : ` It may not be possible to reach ${matchedSubject.required}% this semester without extra classes.`;
      return {
        reply: `You are at ${matchedSubject.percentage.toFixed(1)}% in ${matchedSubject.name} (${matchedSubject.attended} of ${matchedSubject.conducted}).${recoveryText}${creditNote}`,
        navigateTo: null,
        source: 'local',
      };
    }
    return {
      reply: `You are at ${matchedSubject.percentage.toFixed(1)}% in ${matchedSubject.name} (${matchedSubject.attended} of ${matchedSubject.conducted}). You can safely miss ${matchedSubject.safe_skips_now} consecutive class${matchedSubject.safe_skips_now === 1 ? '' : 'es'} right now.${creditNote}`,
      navigateTo: null,
      source: 'local',
    };
  }

  // Today's classes
  if (/\b(today|class|classes|lecture|lab|schedule|next)\b/.test(lower)) {
    const active = ctx.today_classes.filter((c) => c.status !== 'cancelled');
    if (active.length === 0) {
      return {
        reply:
          ctx.subjects.length === 0
            ? 'You have not added your subjects or timetable yet. Say open attendance to set them up.'
            : `You have no classes scheduled for today (${ctx.today_date}).`,
        navigateTo: null,
        source: 'local',
      };
    }
    const summary = active
      .slice(0, 6)
      .map((c) => {
        const room = c.room ? ` in ${c.room}` : '';
        return `${c.subject} at ${c.startTime}${room}`;
      })
      .join(', ');
    const more = active.length > 6 ? `, plus ${active.length - 6} more` : '';
    return {
      reply: `You have ${active.length} class${active.length === 1 ? '' : 'es'} today: ${summary}${more}.`,
      navigateTo: null,
      source: 'local',
    };
  }

  // Below required / at-risk
  if (/\b(risk|below|low|danger|short|recover|warning|critical|problem|worst)\b/.test(lower)) {
    const below = ctx.subjects.filter(
      (s) => s.percentage !== null && s.percentage < s.required
    );
    if (below.length === 0) {
      return {
        reply:
          ctx.overall_percentage === null
            ? 'No attendance has been recorded yet.'
            : `Good news — none of your subjects are below their required percentage. Overall you are at ${ctx.overall_percentage.toFixed(1)}%.`,
        navigateTo: null,
        source: 'local',
      };
    }
    const list = below
      .slice(0, 4)
      .map((s) =>
        s.classes_needed_to_recover !== null
          ? `${s.name} at ${s.percentage?.toFixed(1)}% (need ${s.classes_needed_to_recover} classes)`
          : `${s.name} at ${s.percentage?.toFixed(1)}%`
      )
      .join(', ');
    return {
      reply: `You have ${below.length} subject${below.length === 1 ? '' : 's'} below target: ${list}.`,
      navigateTo: null,
      source: 'local',
    };
  }

  // Safe skips
  if (/\b(skip|bunk|miss|leave|absent|off)\b/.test(lower)) {
    const skippable = ctx.subjects
      .filter((s) => s.credits !== 1 && s.safe_skips_now > 0)
      .sort((a, b) => b.safe_skips_now - a.safe_skips_now);
    if (skippable.length === 0) {
      return {
        reply:
          'You do not have any safe consecutive skips right now without risking your required percentage or 1-credit classes.',
        navigateTo: null,
        source: 'local',
      };
    }
    const top = skippable
      .slice(0, 3)
      .map((s) => `${s.name} (${s.safe_skips_now} safe)`)
      .join(', ');
    return {
      reply: `Subjects with safe skips right now: ${top}. Avoid skipping labs or 1-credit courses.`,
      navigateTo: null,
      source: 'local',
    };
  }

  // Overall attendance default
  if (ctx.overall_percentage === null || ctx.total_conducted === 0) {
    return {
      reply:
        'You have not recorded any classes yet. Add your subjects and attendance in the Attendance tab, then ask me again.',
      navigateTo: null,
      source: 'local',
    };
  }
  const belowCount = ctx.subjects.filter(
    (s) => s.percentage !== null && s.percentage < s.required
  ).length;
  const riskLine =
    belowCount > 0
      ? ` ${belowCount} subject${belowCount === 1 ? ' is' : 's are'} below target.`
      : ' All recorded subjects are meeting their target.';
  return {
    reply: `Your overall attendance is ${ctx.overall_percentage.toFixed(1)}% (${ctx.total_attended} attended out of ${ctx.total_conducted} conducted).${riskLine}`,
    navigateTo: null,
    source: 'local',
  };
}

function normalizeVoiceAudioMime(rawMime: string): string {
  const base = (rawMime || '').split(';')[0].trim().toLowerCase();
  if (base === 'audio/x-m4a' || base === 'audio/m4a') return 'audio/mp4';
  if (base === 'audio/mp3') return 'audio/mpeg';
  return base || 'audio/webm';
}

function extractInteractionText(interaction: {
  output_text?: string;
  steps?: unknown[];
}): string {
  if (typeof interaction.output_text === 'string' && interaction.output_text.trim()) {
    return interaction.output_text.trim();
  }
  if (!Array.isArray(interaction.steps)) return '';
  const parts: string[] = [];
  for (const step of interaction.steps) {
    if (!step || typeof step !== 'object') continue;
    const s = step as { type?: string; content?: unknown };
    if (s.type !== 'model_output' || !Array.isArray(s.content)) continue;
    for (const block of s.content) {
      if (block && typeof block === 'object') {
        const b = block as { type?: string; text?: string };
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          parts.push(b.text.trim());
        }
      }
    }
  }
  return parts.join(' ').trim();
}

async function transcribeVoiceAudio(
  audioBase64: string,
  audioMimeType: string
): Promise<string> {
  const audioAi = getAudioGeminiClient();
  if (!audioAi) {
    throw new GeminiServiceError(
      'Voice transcription requires a Gemini API key in Settings > Secrets. You can still type your question below.',
      503
    );
  }

  const normalizedMime = normalizeVoiceAudioMime(audioMimeType);
  const attempts: Array<{ model: string; prompt: string }> = [
    {
      model: 'gemini-3.5-transcribe',
      prompt: 'Transcribe this audio accurately. Return only the spoken words.',
    },
    {
      model: 'gemini-helium',
      prompt:
        'Transcribe only the spoken words in this audio clip with no extra commentary. If there is no clear speech, return an empty string.',
    },
  ];

  let lastError: { code: number; message: string; transient: boolean } | null = null;

  for (const attempt of attempts) {
    try {
      const interaction = await withTimeout(
        audioAi.interactions.create({
          model: attempt.model,
          input: [
            {
              type: 'audio' as const,
              data: audioBase64,
              mime_type: normalizedMime,
            },
            {
              type: 'text' as const,
              text: attempt.prompt,
            },
          ],
          store: false,
        }),
        25000
      );

      const rawTranscript = extractInteractionText(interaction as { output_text?: string; steps?: unknown[] });
      return rawTranscript.replace(/^["'`]+|["'`]+$/g, '').trim().slice(0, 600);
    } catch (err) {
      const parsed = parseUpstreamError(err);
      lastError = parsed;
      console.warn(
        `Voice transcription failed (${attempt.model}, ${normalizedMime}, status ${parsed.code}):`,
        parsed.message
      );

      const isAuthError =
        parsed.code === 401 ||
        parsed.code === 403 ||
        parsed.message.toLowerCase().includes('api key');
      if (isAuthError) {
        throw new GeminiServiceError(
          'Voice transcription could not authenticate with the Gemini API key. Check Settings > Secrets, or type your question below.',
          401
        );
      }
      if (parsed.code === 429) {
        throw new GeminiServiceError(
          'Gemini rate limit reached. Please wait a moment and try again, or type your question below.',
          429
        );
      }
    }
  }

  if (lastError) {
    if (lastError.code === 504) {
      throw new GeminiServiceError(
        'Voice transcription timed out. Please try a shorter question or type below.',
        504
      );
    }
    throw new GeminiServiceError(
      `Unable to transcribe voice audio (${lastError.message}). Please try again or type your question below.`,
      lastError.code >= 400 && lastError.code < 600 ? lastError.code : 503
    );
  }

  throw new GeminiServiceError(
    'Unable to transcribe voice audio right now. Please type your question below or try again.',
    503
  );
}

export async function answerVoiceAssistantQuestion(params: {
  question?: string;
  audioBase64?: string;
  audioMimeType?: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  context: VoiceAssistantContext;
}): Promise<VoiceAssistantResult> {
  const { audioBase64, audioMimeType, history, context } = params;
  const hasAudio = Boolean(audioBase64 && audioMimeType);
  let effectiveQuestion = (params.question || '').trim();
  let transcript: string | undefined;

  if (hasAudio) {
    transcript = await transcribeVoiceAudio(audioBase64!, audioMimeType!);
    if (!transcript) {
      return {
        transcript: '',
        reply: 'I could not hear that clearly. Please try speaking again.',
        navigateTo: null,
        source: 'gemini',
      };
    }
    effectiveQuestion = transcript;
  }

  const systemInstruction = [
    'You are the built-in AttendWise voice assistant for a college student.',
    'Respond ONLY with a valid JSON object: {"reply": string, "navigateTo": string | null}.',
    'Allowed navigateTo values: "dashboard", "calendar", "attendance", "absence", "productivity", "analytics", "settings", or null.',
    'Keep "reply" concise (1 to 3 short spoken sentences), plain text without markdown, bullets, or emojis.',
    'Base every number strictly on the provided student data JSON. Do not invent classes or percentages.',
    'Remind the student not to skip 1-credit courses or labs lightly when relevant.',
  ].join(' ');

  const recentTurns = history
    .slice(-6)
    .map((t) => `${t.role === 'user' ? 'Student' : 'Assistant'}: ${t.text}`)
    .join('\n');

  const textPrompt = [
    `Student attendance data JSON:\n${JSON.stringify(context)}`,
    recentTurns ? `Recent conversation:\n${recentTurns}` : '',
    `Student question: ${effectiveQuestion}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const normalize = (raw: unknown): VoiceAssistantResult | null => {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    const reply = typeof obj.reply === 'string' ? obj.reply.replace(/[*_`#]+/g, '').trim() : '';
    if (!reply) return null;
    const navRaw = typeof obj.navigateTo === 'string' ? obj.navigateTo.trim().toLowerCase() : '';
    const navigateTo = VOICE_ALLOWED_TABS.has(navRaw) ? (navRaw as VoiceAllowedTab) : null;
    return {
      reply: reply.slice(0, 600),
      ...(transcript !== undefined ? { transcript } : {}),
      navigateTo: navigateTo ?? detectRequestedTab(effectiveQuestion.toLowerCase()),
      source: 'gemini',
    };
  };

  const ai = getGeminiClient();
  if (ai) {
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: 'gemini-helium',
          input: textPrompt,
          system_instruction: systemInstruction,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                reply: { type: 'string' },
                navigateTo: { type: ['string', 'null'] },
              },
              required: ['reply', 'navigateTo'],
            },
          },
          generation_config: { thinking_level: 'minimal' },
          store: false,
        }),
        20000
      );
      const parsed = normalize(extractJsonObjectOrArray(extractInteractionText(interaction as { output_text?: string; steps?: unknown[] })));
      if (parsed) return parsed;
    } catch (err) {
      console.warn('Voice assistant Gemini fallback:', err instanceof Error ? err.message : err);
    }
  }

  const groqKey = getGroqApiKey();
  if (groqKey) {
    try {
      const rawText = await callGroqAPI(textPrompt, systemInstruction);
      const parsed = normalize(extractJsonObjectOrArray(rawText));
      if (parsed) return { ...parsed, source: 'groq' };
    } catch (err) {
      console.warn('Voice assistant Groq fallback:', err instanceof Error ? err.message : err);
    }
  }

  const localResult = answerVoiceLocally(effectiveQuestion, context);
  return {
    ...localResult,
    ...(transcript !== undefined ? { transcript } : {}),
  };
}






