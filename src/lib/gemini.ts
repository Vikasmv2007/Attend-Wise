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
  let code = 500;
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
  const is503 = code === 503 || lower.includes('unavailable') || lower.includes('high demand');
  const is429 = code === 429 || lower.includes('resource_exhausted') || lower.includes('rate');
  const is500 = code === 500 || code === 502 || code === 504;

  if (is503) {
    return {
      code: 503,
      message:
        'The document OCR service is temporarily experiencing high demand. Please try uploading again in a few seconds, or add entries manually.',
      transient: true,
    };
  }
  if (is429) {
    return {
      code: 429,
      message:
        'Rate limit reached for document extraction. Please wait a moment and try again, or add entries manually.',
      transient: true,
    };
  }
  if (code === 403 || code === 400 || lower.includes('api_key_invalid')) {
    return {
      code,
      message:
        'Unable to authenticate document parsing with the configured Gemini API key. Check Settings > Secrets.',
      transient: false,
    };
  }

  return {
    code,
    message: is500
      ? 'Document extraction encountered a temporary server error. Please try again.'
      : message,
    transient: is500,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
      for (const v of Object.values(val as Record<string, unknown>)) {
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

async function generateAndExtract<T>(params: {
  contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
  systemInstruction: string;
  responseSchema: Record<string, unknown>;
  normalizeItems: (rawItems: unknown[]) => T[];
}): Promise<T[]> {
  const ai = getGeminiClient();
  const attempts: Array<{ model: string; useSchema: boolean; delayMs: number }> = [
    { model: 'gemini-4-hydrogen', useSchema: true, delayMs: 0 },
    { model: 'gemini-4-hydrogen', useSchema: true, delayMs: 1200 },
    { model: 'gemini-3.1-flash-lite', useSchema: true, delayMs: 1800 },
    { model: 'gemini-3.1-flash-lite', useSchema: false, delayMs: 2500 },
    { model: 'gemini-4-hydrogen', useSchema: false, delayMs: 3200 },
  ];

  let lastParsedError: { code: number; message: string; transient: boolean } | null = null;

  for (const step of attempts) {
    if (step.delayMs > 0) {
      const jitter = Math.floor(Math.random() * 350);
      await sleep(step.delayMs + jitter);
    }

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

      const res: GenerateContentResponse = await ai.models.generateContent({
        model: step.model,
        contents: params.contents,
        config: config as Parameters<GoogleGenAI['models']['generateContent']>[0]['config'],
      });

      const rawText = (res.text ?? '').trim();
      const rawItems = extractJsonArrayFromResponse(rawText);
      const normalized = params.normalizeItems(rawItems);

      if (normalized.length > 0) {
        return normalized;
      }
    } catch (err) {
      lastParsedError = parseUpstreamError(err);
      if (!lastParsedError.transient) {
        throw new GeminiServiceError(lastParsedError.message, lastParsedError.code);
      }
    }
  }

  if (lastParsedError) {
    throw new GeminiServiceError(lastParsedError.message, lastParsedError.code);
  }
  return [];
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

export async function parseTimetableDocument(params: {
  base64Data?: string;
  mimeType?: string;
  filename?: string;
  textContent?: string;
}): Promise<ParsedTimetableEntry[]> {
  const filename = params.filename || 'timetable';
  const mimeType = normalizeMimeType(params.mimeType || '', filename);
  const isSpreadsheet =
    mimeType.includes('spreadsheet') ||
    mimeType.includes('excel') ||
    mimeType === 'text/csv' ||
    /\.(xlsx|xls|csv|txt)$/i.test(filename);

  const prompt = `Extract EVERY scheduled class/lab/session from this college timetable into a JSON array.
Each object must have keys: subjectName, subjectCode, instructor, dayOfWeek (0=Sun,1=Mon,2=Tue,3=Wed,4=Thu,5=Fri,6=Sat), startTime (24h HH:MM), endTime (24h HH:MM), room, sessionType ("lecture"|"lab"|"tutorial").
Guidelines:
- Read ALL rows (MONDAY through SATURDAY) and ALL time columns.
- Check the subject/faculty legend table at the bottom if present to map initials (like MAT, DS, OS, DDCO, EDC, JAVA, PYT LAB, NPTEL/MOOC) to full subjectName, subjectCode, and instructor. If no legend match exists (e.g. NPTEL / MOOC or Pre-Placement Activities), keep the cell label as subjectName.
- If a cell spans multiple time columns (like a 2-hour lab or NPTEL/MOOC block), emit one entry with the combined startTime and endTime.
- If a sub-row beneath a class lists a room number (e.g. A 205, A 108, SH-2, A 211), include it in room.
- Convert 12h times like 1:25PM, 2:15PM, 4:05 PM to 24h ("13:25", "14:15", "16:05").
- Skip TEA BREAK and LUNCH cells.`;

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
      return directEntries;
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

  return generateAndExtract<ParsedTimetableEntry>({
    contents,
    systemInstruction:
      'You are an accurate college timetable OCR parser. Return a JSON array of objects with concise string values so every class fits cleanly.',
    responseSchema: {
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
    normalizeItems: (rawItems) =>
      rawItems
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => {
          const name = String(item.subjectName || item.subject || item.course || '').trim();
          if (!name) return null;
          const lowerName = name.toLowerCase();
          if (lowerName === 'lunch' || lowerName === 'tea break' || lowerName === 'break') {
            return null;
          }
          const sessRaw = String(item.sessionType || '').toLowerCase();
          const sessionType: 'lecture' | 'lab' | 'tutorial' =
            sessRaw === 'lab' || lowerName.includes('lab')
              ? 'lab'
              : sessRaw === 'tutorial'
              ? 'tutorial'
              : 'lecture';

          return {
            subjectName: name,
            subjectCode: String(item.subjectCode || item.code || '').trim(),
            instructor: String(item.instructor || item.faculty || '').trim(),
            dayOfWeek: parseDayOfWeekValue(item.dayOfWeek ?? item.day),
            startTime: normalizeTimeString(String(item.startTime || '09:00')),
            endTime: normalizeTimeString(String(item.endTime || '10:00')),
            room: String(item.room || '').trim(),
            sessionType,
          };
        })
        .filter((x): x is ParsedTimetableEntry => x !== null),
  });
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

  const prompt = `Extract all college academic calendar dates and events into a JSON array.
Each object must have: title, eventType, startDate (YYYY-MM-DD), endDate (YYYY-MM-DD), affectsAttendance (boolean), substituteDayOfWeek (integer 0-6 or null), description.
eventType must be one of: "public_holiday", "college_holiday", "semester_holiday", "exam", "internal_assessment", "special_working_day", "college_event", "vacation".`;

  let contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
  if (params.textContent && params.textContent.trim()) {
    contents = `${prompt}\n\nCalendar text:\n${params.textContent.trim()}`;
  } else if (isSpreadsheet && params.base64Data) {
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

  return generateAndExtract<ParsedCalendarEntry>({
    contents,
    systemInstruction:
      'You are an accurate academic calendar parser. Return a JSON array of calendar event objects.',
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
    normalizeItems: (rawItems) =>
      rawItems
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => {
          const title = String(item.title || '').trim();
          const startDate = String(item.startDate || '').trim();
          if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return null;
          const eventType = validTypes.has(String(item.eventType))
            ? (String(item.eventType) as ParsedCalendarEntry['eventType'])
            : 'college_event';
          const endRaw = String(item.endDate || '');
          const endDate = /^\d{4}-\d{2}-\d{2}$/.test(endRaw) ? endRaw : startDate;
          return {
            title,
            eventType,
            startDate,
            endDate: endDate < startDate ? startDate : endDate,
            affectsAttendance: Boolean(item.affectsAttendance),
            substituteDayOfWeek:
              item.substituteDayOfWeek !== null && item.substituteDayOfWeek !== undefined
                ? Math.min(6, Math.max(0, Number(item.substituteDayOfWeek)))
                : null,
            description: String(item.description || '').trim(),
          };
        })
        .filter((x): x is ParsedCalendarEntry => x !== null),
  });
}

function normalizeTimeString(raw: string): string {
  const cleaned = raw.trim().replace('.', ':');
  const match = cleaned.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?/i);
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

async function tryParseStructuredTimetableSpreadsheet(
  base64Data: string,
  mimeType: string,
  filename: string
): Promise<ParsedTimetableEntry[]> {
  try {
    const buffer = Buffer.from(base64Data, 'base64');
    const lower = filename.toLowerCase();
    if (mimeType === 'text/csv' || lower.endsWith('.csv')) {
      const text = buffer.toString('utf-8').trim();
      if (!text) return [];
      const rows = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map(splitCsvLine);
      return mapColumnarRowsToTimetable(rows);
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
      return mapColumnarRowsToTimetable(rows);
    }
  } catch {
    return [];
  }
  return [];
}
