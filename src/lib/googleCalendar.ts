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
  }
): Promise<GoogleCalendarEventItem> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const summary = input.completed ? `[Done] ${input.title}` : input.title;
  const tagLine = input.attendwiseProdId ? `[AttendWise#${input.attendwiseProdId}]` : '';
  const description = [input.description || '', tagLine].filter(Boolean).join('\n').trim();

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
