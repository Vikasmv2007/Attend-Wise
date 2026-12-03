import { GenerateContentResponse, GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import ExcelJS from 'exceljs';

export class GeminiServiceError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number = 500) {
    super(message);
    this.statusCode = statusCode;
  }
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new GeminiServiceError(
      'GEMINI_API_KEY is not configured on the server. Please add it in Settings > Secrets.',
      500
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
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
        'Document extraction timed out while waiting for the Gemini OCR service. Please try again with a cropped image or paste the timetable text.',
      transient: true,
    };
  }
  if (is503) {
    return {
      code: 503,
      message: `The Gemini OCR service is temporarily experiencing high demand (${message}). Please try again in a few seconds, or add entries manually.`,
      transient: true,
    };
  }
  if (is429) {
    return {
      code: 429,
      message: `Rate limit reached for document extraction (${message}). Please wait a moment and try again, or add entries manually.`,
      transient: true,
    };
  }

  return {
    code,
    message: is500
      ? `Document extraction encountered a temporary server error (${message}). Please try again.`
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
      reject(new GeminiServiceError('OCR request timed out', 504));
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

export function extractJsonObjectOrArray(rawText: string): unknown {
  if (!rawText || !rawText.trim()) return [];
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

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
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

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

async function generateStructuredResult<T>(params: {
  contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
  systemInstruction: string;
  responseSchema: Record<string, unknown>;
  normalizeResult: (rawParsed: unknown, rawText: string) => T | null;
}): Promise<T | null> {
  const ai = getGeminiClient();
  const attempts: Array<{
    model: string;
    useSchema: boolean;
    useThinking: boolean;
    delayMs: number;
    timeoutMs: number;
  }> = [
    { model: 'gemini-3.5-flash-lite', useSchema: true, useThinking: false, delayMs: 0, timeoutMs: 22000 },
    { model: 'gemini-4-hydrogen', useSchema: true, useThinking: true, delayMs: 0, timeoutMs: 22000 },
    { model: 'gemini-3.1-flash-lite', useSchema: true, useThinking: false, delayMs: 250, timeoutMs: 18000 },
    { model: 'gemini-3.5-flash-lite', useSchema: false, useThinking: false, delayMs: 400, timeoutMs: 18000 },
    { model: 'gemini-4-hydrogen', useSchema: false, useThinking: false, delayMs: 800, timeoutMs: 18000 },
  ];

  const startedAt = Date.now();
  const maxWallMs = 58000;
  let lastParsedError: { code: number; message: string; transient: boolean } | null = null;
  let preferredTransientError: { code: number; message: string; transient: boolean } | null = null;
  const attemptSummaries: string[] = [];

  for (const step of attempts) {
    const elapsed = Date.now() - startedAt;
    const remainingBudget = maxWallMs - elapsed;
    if (remainingBudget < 2500) break;

    if (step.delayMs > 0) {
      await sleep(Math.min(step.delayMs, remainingBudget - 2000));
    }

    const attemptTimeout = Math.min(
      step.timeoutMs,
      Math.max(3000, maxWallMs - (Date.now() - startedAt))
    );

    try {
      const config: Record<string, unknown> = {
        systemInstruction: params.systemInstruction,
        responseMimeType: 'application/json',
      };
      if (step.model === 'gemini-4-hydrogen' && step.useThinking) {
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
      attemptSummaries.push(`${step.model}: empty/unparseable response`);
    } catch (err) {
      const parsed = parseUpstreamError(err);
      lastParsedError = parsed;
      if (parsed.transient && !preferredTransientError) {
        preferredTransientError = parsed;
      }
      const rawShort = err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140);
      attemptSummaries.push(`${step.model} (${parsed.code}): ${rawShort}`);

      const isAuthError =
        parsed.code === 401 ||
        parsed.code === 403 ||
        parsed.message.toLowerCase().includes('api key');
      if (isAuthError) {
        throw new GeminiServiceError(parsed.message, parsed.code);
      }
    }
  }

  const finalError = preferredTransientError || lastParsedError;
  if (finalError) {
    console.error('[Gemini OCR] All attempts failed:', attemptSummaries.join(' | '));
    throw new GeminiServiceError(finalError.message, finalError.code);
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

  let contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
  if (params.textContent && params.textContent.trim()) {
    contents = `${prompt}\n\nTimetable text:\n${params.textContent.trim()}`;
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
    const sheetText = await extractTextFromSpreadsheet(params.base64Data, mimeType, filename);
    contents = `${prompt}\n\nSpreadsheet content:\n${sheetText}`;
  } else if (params.base64Data) {
    contents = {
      parts: [
        {
          inlineData: {
            mimeType,
            data: params.base64Data,
          },
        },
        { text: prompt },
      ],
    };
  } else {
    throw new GeminiServiceError('No timetable file or text content was provided.', 400);
  }

  const result = await generateStructuredResult<ParsedTimetableDocumentResult>({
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

  return (
    result || {
      entries: [],
      subjects: [],
      metadata: { collegeName: '', department: '', semester: '', section: '' },
    }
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

export async function parseAcademicCalendarDocument(params: {
  base64Data?: string;
  mimeType?: string;
  filename?: string;
  textContent?: string;
}): Promise<ParsedCalendarEntry[]> {
  const filename = params.filename || 'calendar';
  const mimeType = normalizeMimeType(params.mimeType || '', filename);
  const isSpreadsheet =
    mimeType.includes('spreadsheet') ||
    mimeType.includes('excel') ||
    mimeType === 'text/csv' ||
    /\.(xlsx|xls|csv|txt)$/i.test(filename);

  const currentYear = new Date().getFullYear();
  const prompt = `Extract EVERY date, holiday, exam period, internal assessment, vacation, special working day, and college event from this academic calendar into a JSON array.
Each object must have: title, eventType, startDate (YYYY-MM-DD), endDate (YYYY-MM-DD), affectsAttendance (boolean), substituteDayOfWeek (integer 0-6 or null), description.
eventType must be one of: "public_holiday", "college_holiday", "semester_holiday", "exam", "internal_assessment", "special_working_day", "college_event", "vacation".
Rules:
- Convert all dates to YYYY-MM-DD (if only month & day appear, use the document's academic year or ${currentYear}).
- Set affectsAttendance = true for holidays, vacations, exams, and special working days where regular classes are cancelled or substituted; false for informational events or assessments where regular classes still run.
- For special working days mentioning another day's timetable (e.g. "Saturday follows Monday timetable"), set substituteDayOfWeek (0=Sun..6=Sat).`;

  let contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
  if (params.textContent && params.textContent.trim()) {
    contents = `${prompt}\n\nCalendar text:\n${params.textContent.trim()}`;
  } else if (isSpreadsheet && params.base64Data) {
    const directCal = await tryParseStructuredCalendarSpreadsheet(
      params.base64Data,
      mimeType,
      filename
    );
    if (directCal.length > 0) {
      return directCal;
    }
    const sheetText = await extractTextFromSpreadsheet(params.base64Data, mimeType, filename);
    contents = `${prompt}\n\nSpreadsheet content:\n${sheetText}`;
  } else if (params.base64Data) {
    contents = {
      parts: [
        {
          inlineData: {
            mimeType,
            data: params.base64Data,
          },
        },
        { text: prompt },
      ],
    };
  } else {
    throw new GeminiServiceError('No academic calendar file or text content was provided.', 400);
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

  const result = await generateStructuredResult<ParsedCalendarEntry[]>({
    contents,
    systemInstruction:
      'You are an accurate academic calendar parser. Return a JSON array containing every event and holiday present in the document.',
    responseSchema: {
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
    normalizeResult: (rawParsed, rawText) => {
      const rawItems = Array.isArray(rawParsed)
        ? rawParsed
        : extractJsonArrayFromResponse(rawText);

      const list = rawItems
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => {
          const title = String(item.title || item.event || item.occasion || '').trim();
          const startDate = normalizeDateString(String(item.startDate || item.date || ''));
          if (!title || !startDate) return null;
          const eventType = validTypes.has(String(item.eventType))
            ? (String(item.eventType) as ParsedCalendarEntry['eventType'])
            : inferEventTypeFromTitle(title);
          const endDate =
            normalizeDateString(String(item.endDate || '')) || startDate;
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
    },
  });

  return result || [];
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
