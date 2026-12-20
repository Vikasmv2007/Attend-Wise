export interface GoogleCalendarEventItem {
  id: string;
  summary: string;
  description: string;
  date: string;
  startTime: string;
  endTime: string;
  isAllDay: boolean;
  htmlLink: string;
  updated: string;
  status: string;
  attendwiseProdId: number | null;
  completedInCalendar: boolean;
}

export class GoogleCalendarAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoogleCalendarAuthError';
  }
}

const GCAL_EVENTS_BASE = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

function pad2(n: number): string {
  return String(Math.abs(n)).padStart(2, '0');
}

export function getLocalTimezoneOffsetSuffix(): string {
  const offsetMin = -new Date().getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const hh = Math.floor(absMin / 60);
  const mm = absMin % 60;
  return `${sign}${pad2(hh)}:${pad2(mm)}`;
}

export function toRFC3339Local(date: string, time: string): string {
  const cleanTime = /^\d{2}:\d{2}$/.test(time) ? `${time}:00` : '09:00:00';
  return `${date}T${cleanTime}${getLocalTimezoneOffsetSuffix()}`;
}

function addOneDayISO(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function parseRawGCalEvent(raw: Record<string, unknown>): GoogleCalendarEventItem | null {
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!id) return null;

  const rawSummary = typeof raw.summary === 'string' && raw.summary.trim()
    ? raw.summary.trim()
    : 'Untitled Event';
  const completedPrefixMatch = /^\s*\[Done\]\s*/i.test(rawSummary);
  const summary = rawSummary.replace(/^\s*\[Done\]\s*/i, '').trim() || rawSummary;

  const description = typeof raw.description === 'string' ? raw.description : '';
  const status = typeof raw.status === 'string' ? raw.status : 'confirmed';
  const htmlLink = typeof raw.htmlLink === 'string' ? raw.htmlLink : '';
  const updated = typeof raw.updated === 'string' ? raw.updated : '';

  const startObj = (raw.start && typeof raw.start === 'object' ? raw.start : {}) as Record<string, unknown>;
  const endObj = (raw.end && typeof raw.end === 'object' ? raw.end : {}) as Record<string, unknown>;

  let date = '';
  let startTime = '09:00';
  let endTime = '10:00';
  let isAllDay = false;

  if (typeof startObj.dateTime === 'string') {
    const startDt = new Date(startObj.dateTime);
    if (!Number.isNaN(startDt.getTime())) {
      date = `${startDt.getFullYear()}-${pad2(startDt.getMonth() + 1)}-${pad2(startDt.getDate())}`;
      startTime = `${pad2(startDt.getHours())}:${pad2(startDt.getMinutes())}`;
    } else {
      date = startObj.dateTime.slice(0, 10);
      startTime = startObj.dateTime.slice(11, 16) || '09:00';
    }
    if (typeof endObj.dateTime === 'string') {
      const endDt = new Date(endObj.dateTime);
      if (!Number.isNaN(endDt.getTime())) {
        endTime = `${pad2(endDt.getHours())}:${pad2(endDt.getMinutes())}`;
      } else {
        endTime = endObj.dateTime.slice(11, 16) || '10:00';
      }
    }
    if (endTime <= startTime) {
      endTime = '23:59';
    }
  } else if (typeof startObj.date === 'string') {
    isAllDay = true;
    date = startObj.date.slice(0, 10);
    startTime = '09:00';
    endTime = '18:00';
  } else {
    return null;
  }

  const ext = (raw.extendedProperties && typeof raw.extendedProperties === 'object'
    ? raw.extendedProperties
    : {}) as Record<string, unknown>;
  const priv = (ext.private && typeof ext.private === 'object' ? ext.private : {}) as Record<
    string,
    unknown
  >;

  let attendwiseProdId: number | null = null;
  if (priv.attendwiseProdId !== undefined) {
    const parsed = Number(priv.attendwiseProdId);
    if (Number.isInteger(parsed) && parsed > 0) attendwiseProdId = parsed;
  }
  if (!attendwiseProdId && description) {
    const tagMatch = description.match(/\[AttendWise#(\d+)\]/);
    if (tagMatch) {
      const parsed = Number(tagMatch[1]);
      if (Number.isInteger(parsed) && parsed > 0) attendwiseProdId = parsed;
    }
  }

  const completedInCalendar =
    completedPrefixMatch ||
    priv.attendwiseCompleted === 'true' ||
    /\[AttendWise Completed\]/i.test(description);

  return {
    id,
    summary,
    description,
    date,
    startTime,
    endTime,
    isAllDay,
    htmlLink,
    updated,
    status,
    attendwiseProdId,
    completedInCalendar,
  };
}

async function gcalFetch(
  url: string,
  accessToken: string,
  init: RequestInit = {}
): Promise<Record<string, unknown>> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  if (res.status === 401 || res.status === 403) {
    throw new GoogleCalendarAuthError(
      'Google Calendar authorization expired or missing. Click "Connect Google Calendar" to grant access.'
    );
  }
  if (res.status === 204) {
    return {};
  }
  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error('Unexpected response from Google Calendar.');
    }
  }
  if (!res.ok) {
    const errObj =
      json.error && typeof json.error === 'object'
        ? (json.error as Record<string, unknown>)
        : {};
    const msg =
      typeof errObj.message === 'string'
        ? errObj.message
        : `Google Calendar API request failed (${res.status})`;
    throw new Error(msg);
  }
  return json;
}

export async function listGoogleCalendarEvents(
  accessToken: string,
  timeMinDate: string,
  timeMaxDate: string
): Promise<GoogleCalendarEventItem[]> {
  const params = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '250',
    timeMin: `${timeMinDate}T00:00:00${getLocalTimezoneOffsetSuffix()}`,
    timeMax: `${addOneDayISO(timeMaxDate)}T00:00:00${getLocalTimezoneOffsetSuffix()}`,
  });
  const data = await gcalFetch(`${GCAL_EVENTS_BASE}?${params.toString()}`, accessToken);
  const items = Array.isArray(data.items) ? data.items : [];
  return items
    .map((item) =>
      item && typeof item === 'object' ? parseRawGCalEvent(item as Record<string, unknown>) : null
    )
    .filter((ev): ev is GoogleCalendarEventItem => Boolean(ev && ev.status !== 'cancelled'));
}

export async function createGoogleCalendarEvent(
  accessToken: string,
  input: {
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    description?: string;
    attendwiseProdId?: number;
    completed?: boolean;
    reminderMinutes?: number;
  }
): Promise<GoogleCalendarEventItem> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const summary = input.completed ? `[Done] ${input.title}` : input.title;
  const tagLine = input.attendwiseProdId ? `[AttendWise#${input.attendwiseProdId}]` : '';
  const description = [input.description || '', tagLine].filter(Boolean).join('\n').trim();
  const lead =
    input.reminderMinutes && Number.isFinite(input.reminderMinutes)
      ? Math.min(180, Math.max(5, Math.round(input.reminderMinutes)))
      : 15;

  const body: Record<string, unknown> = {
    summary,
    description,
    start: {
      dateTime: toRFC3339Local(input.date, input.startTime),
      timeZone,
    },
    end: {
      dateTime: toRFC3339Local(
        input.date,
        input.endTime > input.startTime ? input.endTime : '23:59'
      ),
      timeZone,
    },
    reminders: {
      useDefault: false,
      overrides: [
        { method: 'popup', minutes: lead },
        { method: 'email', minutes: Math.max(lead, 30) },
      ],
    },
  };

  if (input.attendwiseProdId || input.completed !== undefined) {
    body.extendedProperties = {
      private: {
        ...(input.attendwiseProdId ? { attendwiseProdId: String(input.attendwiseProdId) } : {}),
        ...(input.completed !== undefined
          ? { attendwiseCompleted: input.completed ? 'true' : 'false' }
          : {}),
      },
    };
  }

  const created = await gcalFetch(GCAL_EVENTS_BASE, accessToken, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const parsed = parseRawGCalEvent(created);
  if (!parsed) {
    throw new Error('Google Calendar created event but returned unexpected data.');
  }
  return parsed;
}

export async function updateGoogleCalendarEvent(
  accessToken: string,
  eventId: string,
  input: {
    title?: string;
    date?: string;
    startTime?: string;
    endTime?: string;
    description?: string;
    completed?: boolean;
    reminderMinutes?: number;
  }
): Promise<GoogleCalendarEventItem> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) {
    patch.summary = input.completed ? `[Done] ${input.title}` : input.title;
  }
  if (input.description !== undefined) {
    patch.description = input.description;
  }
  if (input.date && input.startTime && input.endTime) {
    patch.start = { dateTime: toRFC3339Local(input.date, input.startTime), timeZone };
    patch.end = {
      dateTime: toRFC3339Local(
        input.date,
        input.endTime > input.startTime ? input.endTime : '23:59'
      ),
      timeZone,
    };
  }
  if (input.reminderMinutes && Number.isFinite(input.reminderMinutes)) {
    const lead = Math.min(180, Math.max(5, Math.round(input.reminderMinutes)));
    patch.reminders = {
      useDefault: false,
      overrides: [
        { method: 'popup', minutes: lead },
        { method: 'email', minutes: Math.max(lead, 30) },
      ],
    };
  }
  if (input.completed !== undefined) {
    patch.extendedProperties = {
      private: {
        attendwiseCompleted: input.completed ? 'true' : 'false',
      },
    };
  }

  const updated = await gcalFetch(
    `${GCAL_EVENTS_BASE}/${encodeURIComponent(eventId)}`,
    accessToken,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }
  );
  const parsed = parseRawGCalEvent(updated);
  if (!parsed) {
    throw new Error('Failed to parse updated Google Calendar event.');
  }
  return parsed;
}

export async function deleteGoogleCalendarEvent(
  accessToken: string,
  eventId: string
): Promise<void> {
  await gcalFetch(`${GCAL_EVENTS_BASE}/${encodeURIComponent(eventId)}`, accessToken, {
    method: 'DELETE',
  });
}

function formatCompactDateTime(date: string, time: string): string {
  const cleanDate = date.replace(/-/g, '').slice(0, 8);
  const cleanTime = /^\d{2}:\d{2}$/.test(time) ? `${time.replace(':', '')}00` : '090000';
  return `${cleanDate}T${cleanTime}`;
}

function resolveSafeEndHHMM(startTime: string | undefined, endTime: string | undefined, defaultStart: string): string {
  const safeStart = startTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(startTime) ? startTime : defaultStart;
  if (endTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(endTime) && endTime > safeStart) {
    return endTime;
  }
  const [sh, sm] = safeStart.split(':').map(Number);
  const total = Math.min(23 * 60 + 59, (sh || 0) * 60 + (sm || 0) + 60);
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

export function buildGoogleCalendarTemplateUrl(input: {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  description?: string;
}): string {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const safeStart = input.startTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(input.startTime) ? input.startTime : '18:00';
  const startStr = formatCompactDateTime(input.date, safeStart);
  const endHHMM = resolveSafeEndHHMM(safeStart, input.endTime, '18:00');
  const endStr = formatCompactDateTime(input.date, endHHMM);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: input.title.trim() || 'AttendWise Focus Session',
    dates: `${startStr}/${endStr}`,
    ctz: timeZone,
    details: (input.description || 'Scheduled via AttendWise').trim(),
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function escapeIcsText(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

export function exportProductivityToIcs(
  events: Array<{
    id: number;
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    notes?: string;
    completed?: boolean;
  }>,
  reminderMinutes: number = 15
): string {
  const lead = Math.min(180, Math.max(5, Math.round(reminderMinutes || 15)));
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AttendWise//Semester Planner//EN',
    'CALSCALE:GREGORIAN',
  ];
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  for (const ev of events) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ev.date)) continue;
    const safeStart = ev.startTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(ev.startTime) ? ev.startTime : '18:00';
    const dtStart = formatCompactDateTime(ev.date, safeStart);
    const endHHMM = resolveSafeEndHHMM(safeStart, ev.endTime, '18:00');
    const dtEnd = formatCompactDateTime(ev.date, endHHMM);
    const summary = ev.completed ? `[Done] ${ev.title}` : ev.title;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:attendwise-${ev.id}-${dtStart}@attendwise.app`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART:${dtStart}`);
    lines.push(`DTEND:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    if (ev.notes) {
      lines.push(`DESCRIPTION:${escapeIcsText(ev.notes)}`);
    }
    if (!ev.completed) {
      lines.push('BEGIN:VALARM');
      lines.push(`TRIGGER:-PT${lead}M`);
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText(`Reminder: ${summary} starts in ${lead} min`)}`);
      lines.push('END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export function exportScheduleWithClassesToIcs(
  classes: Array<{
    key: string;
    subjectName: string;
    subjectCode?: string;
    date: string;
    startTime: string;
    endTime: string;
    room?: string;
    sessionType?: string;
  }>,
  tasks: Array<{
    id: number;
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    notes?: string;
    completed?: boolean;
  }>,
  reminderMinutes: number = 15
): string {
  const lead = Math.min(180, Math.max(5, Math.round(reminderMinutes || 15)));
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AttendWise//Classes and Reminders//EN',
    'CALSCALE:GREGORIAN',
  ];
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

  for (const cls of classes) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cls.date)) continue;
    const safeStart = cls.startTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(cls.startTime) ? cls.startTime : '09:00';
    const dtStart = formatCompactDateTime(cls.date, safeStart);
    const endHHMM = resolveSafeEndHHMM(safeStart, cls.endTime, '09:00');
    const dtEnd = formatCompactDateTime(cls.date, endHHMM);
    const title = `[Class] ${cls.subjectName}${cls.subjectCode ? ` (${cls.subjectCode})` : ''}`;
    const desc = [
      cls.sessionType ? `Type: ${cls.sessionType}` : '',
      cls.room ? `Room: ${cls.room}` : '',
      'College class reminder via AttendWise — attend to protect ≥75% attendance.',
    ]
      .filter(Boolean)
      .join(' · ');
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:attendwise-class-${cls.key.replace(/[^a-zA-Z0-9-]/g, '')}@attendwise.app`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART:${dtStart}`);
    lines.push(`DTEND:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(title)}`);
    if (cls.room) lines.push(`LOCATION:${escapeIcsText(cls.room)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(desc)}`);
    lines.push('BEGIN:VALARM');
    lines.push(`TRIGGER:-PT${lead}M`);
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${escapeIcsText(`${cls.subjectName} starts in ${lead} min!`)}`);
    lines.push('END:VALARM');
    lines.push('END:VEVENT');
  }

  for (const ev of tasks) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ev.date)) continue;
    const safeStart = ev.startTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(ev.startTime) ? ev.startTime : '18:00';
    const dtStart = formatCompactDateTime(ev.date, safeStart);
    const endHHMM = resolveSafeEndHHMM(safeStart, ev.endTime, '18:00');
    const dtEnd = formatCompactDateTime(ev.date, endHHMM);
    const summary = ev.completed ? `[Done] ${ev.title}` : ev.title;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:attendwise-task-${ev.id}-${dtStart}@attendwise.app`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART:${dtStart}`);
    lines.push(`DTEND:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    if (ev.notes) lines.push(`DESCRIPTION:${escapeIcsText(ev.notes)}`);
    if (!ev.completed) {
      lines.push('BEGIN:VALARM');
      lines.push(`TRIGGER:-PT${lead}M`);
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText(`Reminder: ${summary} starts in ${lead} min`)}`);
      lines.push('END:VALARM');
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export function buildPhoneReminderMessage(params: {
  date: string;
  classes: Array<{
    subjectName: string;
    startTime: string;
    endTime: string;
    room?: string;
    sessionType?: string;
    currentPct?: number | null;
  }>;
  tasks: Array<{
    title: string;
    startTime: string;
    endTime: string;
    completed?: boolean;
  }>;
  warningNote?: string | null;
}): string {
  const lines: string[] = [`AttendWise Reminder · ${params.date}`];
  if (params.classes.length > 0) {
    lines.push('', `College Classes (${params.classes.length}):`);
    for (const c of params.classes) {
      const pctText =
        c.currentPct !== null && c.currentPct !== undefined
          ? ` [${c.currentPct.toFixed(0)}%]`
          : ' [0% logged]';
      const roomText = c.room ? ` @ ${c.room}` : '';
      const typeTag = c.sessionType === 'lab' ? ' (LAB)' : '';
      lines.push(`• ${c.startTime}-${c.endTime} ${c.subjectName}${typeTag}${roomText}${pctText}`);
    }
  } else {
    lines.push('', 'College Classes: None scheduled in timetable.');
  }
  if (params.warningNote) {
    lines.push('', `Alert: ${params.warningNote}`);
  }
  const activeTasks = params.tasks.filter((t) => !t.completed);
  if (activeTasks.length > 0) {
    lines.push('', `Productivity / Events (${activeTasks.length}):`);
    for (const t of activeTasks) {
      lines.push(`• ${t.startTime}-${t.endTime} ${t.title}`);
    }
  }
  return lines.join('\n');
}

export function normalizePhoneForUrl(rawPhone: string): string {
  return (rawPhone || '').replace(/[^\d+]/g, '');
}

export function buildSmsReminderUrl(phoneNumber: string, message: string): string {
  const cleanPhone = normalizePhoneForUrl(phoneNumber);
  return `sms:${cleanPhone}?body=${encodeURIComponent(message)}`;
}

export function buildWhatsAppReminderUrl(phoneNumber: string, message: string): string {
  const digitsOnly = (phoneNumber || '').replace(/\D/g, '');
  const base = digitsOnly ? `https://wa.me/${digitsOnly}` : 'https://wa.me/';
  return `${base}?text=${encodeURIComponent(message)}`;
}

export interface ParsedIcsEvent {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  notes: string;
  completed: boolean;
}

function unescapeIcsText(val: string): string {
  return val
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function parseIcsDateTimeValue(raw: string): { date: string; time: string } | null {
  const val = raw.trim();
  const dateTimeMatch = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
  if (dateTimeMatch) {
    const [, y, m, d, hh, mm] = dateTimeMatch;
    if (val.endsWith('Z')) {
      const utc = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm)));
      return {
        date: `${utc.getFullYear()}-${pad2(utc.getMonth() + 1)}-${pad2(utc.getDate())}`,
        time: `${pad2(utc.getHours())}:${pad2(utc.getMinutes())}`,
      };
    }
    return { date: `${y}-${m}-${d}`, time: `${hh}:${mm}` };
  }
  const dateOnlyMatch = val.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnlyMatch) {
    return { date: `${dateOnlyMatch[1]}-${dateOnlyMatch[2]}-${dateOnlyMatch[3]}`, time: '09:00' };
  }
  return null;
}

export function parseIcsEvents(icsText: string): ParsedIcsEvent[] {
  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);
  const results: ParsedIcsEvent[] = [];
  let inEvent = false;
  let current: Record<string, string> = {};

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === 'BEGIN:VEVENT') {
      inEvent = true;
      current = {};
      continue;
    }
    if (trimmed === 'END:VEVENT') {
      if (inEvent) {
        const start = parseIcsDateTimeValue(current.DTSTART || '');
        if (start && current.SUMMARY) {
          const end = parseIcsDateTimeValue(current.DTEND || '');
          const rawSummary = unescapeIcsText(current.SUMMARY);
          const completed = /^\s*\[Done\]\s*/i.test(rawSummary);
          const title = rawSummary.replace(/^\s*\[Done\]\s*/i, '').trim() || rawSummary;
          const startTime = start.time;
          let endTime = end?.time && end.time > startTime ? end.time : '19:30';
          if (endTime <= startTime) endTime = '23:59';
          results.push({
            title: title.slice(0, 140),
            date: start.date,
            startTime,
            endTime,
            notes: unescapeIcsText(current.DESCRIPTION || '').slice(0, 380),
            completed,
          });
        }
      }
      inEvent = false;
      current = {};
      continue;
    }
    if (!inEvent) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const propName = trimmed.slice(0, colonIdx).split(';')[0].toUpperCase();
    const propValue = trimmed.slice(colonIdx + 1);
    current[propName] = propValue;
  }

  return results;
}

