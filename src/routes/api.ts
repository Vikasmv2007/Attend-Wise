import { Request, Response, NextFunction, Router } from 'express';
import { AuthRequest, createSignedDemoSession, requireAuth } from '../middleware/auth.ts';
import * as repo from '../db/repository.ts';
import {
  DEFAULT_LOCATION_SETTINGS,
  DEFAULT_NOTIFICATION_PREFS,
} from '../db/schema.ts';
import {
  analyzeEmailsAndFixSchedule,
  answerVoiceAssistantQuestion,
  GeminiServiceError,
  parseAbsencePlanText,
  parseAcademicCalendarDocument,
  parseTimetableDocument,
  runProductivityAgent,
  type ScannedEmailInput,
  searchUpcomingEvents,
  type VoiceAssistantContext,
} from '../lib/gemini.ts';
import {
  computeOverallSummary,
  computeSubjectForecasts,
  findProductivityDays,
  getEffectiveSessionsForDate,
  type EngineInput,
} from '../lib/attendanceEngine.ts';
import type {
  AcademicEvent,
  AttendanceRecord,
  PlannedAbsence,
  ProductivityEvent,
  Subject,
  TimetableSlot,
} from '../types/attendwise.ts';

export const apiRouter = Router();

function formatLocalISODate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function createIpRateLimiter(maxRequests: number, windowMs: number, label: string) {
  const buckets = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (recent.length >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: `Too many ${label} requests. Please wait a moment and try again.` });
    }
    recent.push(now);
    buckets.set(key, recent);
    if (buckets.size > 5000) {
      for (const [k, list] of buckets.entries()) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) {
          buckets.delete(k);
        }
      }
    }
    return next();
  };
}

const demoSessionRateLimiter = createIpRateLimiter(20, 15 * 60 * 1000, 'demo sign-in');
const aiParseRateLimiter = createIpRateLimiter(30, 15 * 60 * 1000, 'document parsing');

apiRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  next();
});

apiRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

apiRouter.post('/auth/demo', demoSessionRateLimiter, (_req, res) => {
  const session = createSignedDemoSession();
  res.status(200).json(session);
});

// The hosted-site key is intentionally publishable (pk_live_), origin-scoped by Voqalize.
// This route must remain public: the hosted widget may appear before login.
apiRouter.get('/voice/hosted-config', (_req: AuthRequest, res: Response) => {
  const key = (process.env.VOQALIZE_HOSTED_PUBLIC_KEY || '').trim();
  if (!/^pk_live_[A-Za-z0-9_-]+$/.test(key)) {
    return res.json({ configured: false });
  }
  res.json({ configured: true, key });
});

apiRouter.use(requireAuth);

function parseId(raw: string | string[]): number | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseOptionalPositiveInt(val: unknown): { valid: boolean; value: number | null } {
  if (val === null || val === undefined || val === '') {
    return { valid: true, value: null };
  }
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    return { valid: false, value: null };
  }
  return { valid: true, value: n };
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isISODate(val: unknown): val is string {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val);
}

function isTimeStr(val: unknown): val is string {
  return typeof val === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(val);
}

function sanitizeColor(val: unknown): string {
  const raw = typeof val === 'string' ? val.trim() : '';
  return /^#[0-9a-fA-F]{3,8}$/.test(raw) ? raw : '#2563EB';
}

function sanitizeNotificationPrefs(raw: unknown) {
  if (!isPlainObject(raw)) return null;
  const rawReminder = Number(raw.reminderMinutesBefore);
  const reminderMinutesBefore = Number.isFinite(rawReminder)
    ? Math.min(120, Math.max(1, Math.round(rawReminder)))
    : DEFAULT_NOTIFICATION_PREFS.reminderMinutesBefore;
  const reminderChannel =
    raw.reminderChannel === 'sms' ||
    raw.reminderChannel === 'whatsapp' ||
    raw.reminderChannel === 'both'
      ? raw.reminderChannel
      : DEFAULT_NOTIFICATION_PREFS.reminderChannel ?? 'both';
  return {
    upcomingReminders:
      typeof raw.upcomingReminders === 'boolean'
        ? raw.upcomingReminders
        : DEFAULT_NOTIFICATION_PREFS.upcomingReminders,
    attendanceConfirmation:
      typeof raw.attendanceConfirmation === 'boolean'
        ? raw.attendanceConfirmation
        : DEFAULT_NOTIFICATION_PREFS.attendanceConfirmation,
    thresholdAlerts:
      typeof raw.thresholdAlerts === 'boolean'
        ? raw.thresholdAlerts
        : DEFAULT_NOTIFICATION_PREFS.thresholdAlerts,
    plannedAbsenceWarnings:
      typeof raw.plannedAbsenceWarnings === 'boolean'
        ? raw.plannedAbsenceWarnings
        : DEFAULT_NOTIFICATION_PREFS.plannedAbsenceWarnings,
    holidayAlerts:
      typeof raw.holidayAlerts === 'boolean'
        ? raw.holidayAlerts
        : DEFAULT_NOTIFICATION_PREFS.holidayAlerts,
    examReminders:
      typeof raw.examReminders === 'boolean'
        ? raw.examReminders
        : DEFAULT_NOTIFICATION_PREFS.examReminders,
    reminderMinutesBefore,
    phoneNumber:
      typeof raw.phoneNumber === 'string'
        ? raw.phoneNumber.trim().slice(0, 32)
        : DEFAULT_NOTIFICATION_PREFS.phoneNumber ?? '',
    phoneRemindersEnabled:
      typeof raw.phoneRemindersEnabled === 'boolean'
        ? raw.phoneRemindersEnabled
        : Boolean(DEFAULT_NOTIFICATION_PREFS.phoneRemindersEnabled),
    reminderChannel,
  };
}

function sanitizeLocationSettings(raw: unknown) {
  if (!isPlainObject(raw)) return null;

  let lat: number | null = null;
  if (raw.lat !== null && raw.lat !== undefined && raw.lat !== '') {
    const n = Number(raw.lat);
    if (!Number.isFinite(n) || n < -90 || n > 90) return null;
    lat = n;
  }

  let lng: number | null = null;
  if (raw.lng !== null && raw.lng !== undefined && raw.lng !== '') {
    const n = Number(raw.lng);
    if (!Number.isFinite(n) || n < -180 || n > 180) return null;
    lng = n;
  }

  const rawRadius = Number(raw.radiusMeters);
  const radiusMeters = Number.isFinite(rawRadius)
    ? Math.min(5000, Math.max(25, Math.round(rawRadius)))
    : DEFAULT_LOCATION_SETTINGS.radiusMeters;

  return {
    enabled:
      typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_LOCATION_SETTINGS.enabled,
    collegeName: typeof raw.collegeName === 'string' ? raw.collegeName.trim().slice(0, 180) : '',
    lat,
    lng,
    radiusMeters,
    askOnlyDuringClass:
      typeof raw.askOnlyDuringClass === 'boolean'
        ? raw.askOnlyDuringClass
        : DEFAULT_LOCATION_SETTINGS.askOnlyDuringClass,
  };
}

function safeErrorStatus(statusCode: number): number {
  if (statusCode === 403) return 401;
  if (statusCode === 502 || statusCode === 503 || statusCode === 504) return 500;
  return statusCode >= 400 && statusCode < 600 ? statusCode : 500;
}

apiRouter.get('/bootstrap', async (req: AuthRequest, res: Response) => {
  try {
    const workspace = await repo.getUserWorkspace(req.dbUser!.id);
    res.json(workspace);
  } catch (error: unknown) {
    console.error('Bootstrap error:', error);
    res.status(500).json({ error: 'Failed to load workspace' });
  }
});

apiRouter.put('/profile', async (req: AuthRequest, res: Response) => {
  try {
    const b = isPlainObject(req.body) ? req.body : {};
    const updates: Record<string, unknown> = {};

    if (typeof b.name === 'string') updates.name = b.name.slice(0, 120);
    if (typeof b.collegeName === 'string') updates.collegeName = b.collegeName.slice(0, 180);
    if (typeof b.department === 'string') updates.department = b.department.slice(0, 120);
    if (typeof b.semester === 'string') updates.semester = b.semester.slice(0, 60);
    if (typeof b.section === 'string') updates.section = b.section.slice(0, 40);
    if (typeof b.defaultMinAttendance === 'number' && Number.isFinite(b.defaultMinAttendance)) {
      updates.defaultMinAttendance = Math.min(100, Math.max(1, b.defaultMinAttendance));
    }
    if (Array.isArray(b.workingDays)) {
      updates.workingDays = Array.from(
        new Set(
          b.workingDays
            .map(Number)
            .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)
        )
      );
    }
    if (isISODate(b.semesterStartDate) || b.semesterStartDate === '') {
      updates.semesterStartDate = b.semesterStartDate;
    }
    if (isISODate(b.semesterEndDate) || b.semesterEndDate === '') {
      updates.semesterEndDate = b.semesterEndDate;
    }
    if (
      typeof updates.semesterStartDate === 'string' &&
      typeof updates.semesterEndDate === 'string' &&
      updates.semesterStartDate &&
      updates.semesterEndDate &&
      updates.semesterEndDate < updates.semesterStartDate
    ) {
      return res.status(400).json({ error: 'Term end date must be on or after term start date' });
    }
    if (typeof b.onboardingCompleted === 'boolean') {
      updates.onboardingCompleted = b.onboardingCompleted;
    }
    if (b.notificationPrefs !== undefined) {
      const sanitizedPrefs = sanitizeNotificationPrefs(b.notificationPrefs);
      if (!sanitizedPrefs) {
        return res.status(400).json({ error: 'Invalid notification preferences payload' });
      }
      updates.notificationPrefs = sanitizedPrefs;
    }
    if (b.locationSettings !== undefined) {
      const sanitizedLocation = sanitizeLocationSettings(b.locationSettings);
      if (!sanitizedLocation) {
        return res.status(400).json({ error: 'Invalid campus location settings or coordinates' });
      }
      updates.locationSettings = sanitizedLocation;
    }

    const updated = await repo.updateUserProfile(req.dbUser!.id, updates);
    res.json(updated);
  } catch (error: unknown) {
    console.error('Profile update error:', error);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

apiRouter.post('/onboarding/complete', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    if (!b.profile || !Array.isArray(b.subjects)) {
      return res.status(400).json({ error: 'Invalid onboarding payload' });
    }

    const p = b.profile;
    const rawMin = Number(p.defaultMinAttendance);
    const defaultMinAttendance =
      Number.isFinite(rawMin) && rawMin > 0 ? Math.min(100, Math.max(1, rawMin)) : 75;

    await repo.saveOnboardingSetup(req.dbUser!.id, {
      profile: {
        name: String(p.name || '').slice(0, 120),
        collegeName: String(p.collegeName || '').slice(0, 180),
        department: String(p.department || '').slice(0, 120),
        semester: String(p.semester || '').slice(0, 60),
        section: String(p.section || '').slice(0, 40),
        defaultMinAttendance,
        workingDays: Array.isArray(p.workingDays)
          ? Array.from(
              new Set(
                p.workingDays
                  .map(Number)
                  .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)
              )
            )
          : [1, 2, 3, 4, 5],
        semesterStartDate: isISODate(p.semesterStartDate) ? p.semesterStartDate : '',
        semesterEndDate: isISODate(p.semesterEndDate) ? p.semesterEndDate : '',
      },
      subjects: b.subjects
        .slice(0, 60)
        .filter((s: Record<string, unknown>) => String(s?.name || '').trim().length > 0)
        .map((s: Record<string, unknown>) => {
          const parsedMin = Number(s.minAttendance);
          const hasMin =
            s.minAttendance !== null &&
            s.minAttendance !== undefined &&
            String(s.minAttendance).trim() !== '' &&
            Number.isFinite(parsedMin);
          const conductedOffset = Math.max(0, Math.floor(Number(s.conductedOffset) || 0));
          const attendedOffset = Math.min(
            conductedOffset,
            Math.max(0, Math.floor(Number(s.attendedOffset) || 0))
          );
          return {
            name: String(s.name || '').trim().slice(0, 120),
            code: String(s.code || '').trim().slice(0, 32),
            instructor: String(s.instructor || '').trim().slice(0, 120),
            color: sanitizeColor(s.color),
            credits:
              typeof s.credits === 'number' && Number.isFinite(s.credits)
                ? Math.min(10, Math.max(1, Math.round(s.credits)))
                : 3,
            minAttendance: hasMin ? Math.min(100, Math.max(0, parsedMin)) : null,
            conductedOffset,
            attendedOffset,
          };
        }),
      timetableSlots: (Array.isArray(b.timetableSlots) ? b.timetableSlots : [])
        .slice(0, 200)
        .filter((sl: Record<string, unknown>) => String(sl?.subjectName || '').trim().length > 0)
        .map((sl: Record<string, unknown>) => {
          const dow = Number(sl.dayOfWeek);
          const sessType = String(sl.sessionType || 'lecture');
          return {
            subjectName: String(sl.subjectName || '').trim().slice(0, 120),
            dayOfWeek: Number.isInteger(dow) ? Math.min(6, Math.max(0, dow)) : 1,
            startTime: isTimeStr(sl.startTime) ? sl.startTime : '09:00',
            endTime: isTimeStr(sl.endTime) ? sl.endTime : '10:00',
            room: String(sl.room || '').slice(0, 60),
            sessionType: ['lecture', 'lab', 'tutorial'].includes(sessType) ? sessType : 'lecture',
          };
        }),
      academicEvents: (Array.isArray(b.academicEvents) ? b.academicEvents : [])
        .slice(0, 300)
        .filter((ev: Record<string, unknown>) => isISODate(ev.startDate))
        .map((ev: Record<string, unknown>) => {
          const startDate = String(ev.startDate);
          const subDow = Number(ev.substituteDayOfWeek);
          return {
            title: String(ev.title || 'Event').slice(0, 140),
            eventType: String(ev.eventType || 'college_holiday').slice(0, 40),
            startDate,
            endDate: isISODate(ev.endDate) && ev.endDate >= startDate ? ev.endDate : startDate,
            affectsAttendance: Boolean(ev.affectsAttendance ?? true),
            substituteDayOfWeek:
              ev.substituteDayOfWeek !== null &&
              ev.substituteDayOfWeek !== undefined &&
              Number.isInteger(subDow)
                ? Math.min(6, Math.max(0, subDow))
                : null,
            description: String(ev.description || '').slice(0, 400),
          };
        }),
    });

    const workspace = await repo.getUserWorkspace(req.dbUser!.id);
    res.json(workspace);
  } catch (error: unknown) {
    console.error('Onboarding setup error:', error);
    res.status(500).json({ error: 'Failed to complete onboarding' });
  }
});

apiRouter.post('/subjects', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    if (typeof b.name !== 'string' || !b.name.trim()) {
      return res.status(400).json({ error: 'Subject name is required' });
    }
    const conductedOffset = Math.max(0, Math.floor(Number(b.conductedOffset) || 0));
    const attendedOffset = Math.min(
      conductedOffset,
      Math.max(0, Math.floor(Number(b.attendedOffset) || 0))
    );

    const parsedMin = Number(b.minAttendance);
    const hasMin =
      b.minAttendance !== null &&
      b.minAttendance !== undefined &&
      String(b.minAttendance).trim() !== '' &&
      Number.isFinite(parsedMin);

    const created = await repo.createSubject(req.dbUser!.id, {
      name: b.name.trim().slice(0, 120),
      code: String(b.code || '').trim().slice(0, 32),
      instructor: String(b.instructor || '').trim().slice(0, 120),
      color: sanitizeColor(b.color),
      credits:
        typeof b.credits === 'number' && Number.isFinite(b.credits)
          ? Math.min(10, Math.max(1, Math.round(b.credits)))
          : 3,
      minAttendance: hasMin ? Math.min(100, Math.max(0, parsedMin)) : null,
      conductedOffset,
      attendedOffset,
    });
    res.status(201).json(created);
  } catch (error: unknown) {
    console.error('Create subject error:', error);
    res.status(500).json({ error: 'Failed to create subject' });
  }
});

apiRouter.put('/subjects/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid subject id' });

    const b = req.body || {};
    const updates: Record<string, unknown> = {};
    if (typeof b.name === 'string' && b.name.trim()) updates.name = b.name.trim().slice(0, 120);
    if (typeof b.code === 'string') updates.code = b.code.trim().slice(0, 32);
    if (typeof b.instructor === 'string') updates.instructor = b.instructor.trim().slice(0, 120);
    if (typeof b.color === 'string') updates.color = sanitizeColor(b.color);
    if (typeof b.credits === 'number' && Number.isFinite(b.credits)) {
      updates.credits = Math.min(10, Math.max(1, Math.round(b.credits)));
    }
    if (b.minAttendance === null || b.minAttendance === '') {
      updates.minAttendance = null;
    } else if (typeof b.minAttendance === 'number' && Number.isFinite(b.minAttendance)) {
      updates.minAttendance = Math.min(100, Math.max(0, b.minAttendance));
    }
    if (typeof b.conductedOffset === 'number' && Number.isFinite(b.conductedOffset)) {
      updates.conductedOffset = Math.max(0, Math.floor(b.conductedOffset));
    }
    if (typeof b.attendedOffset === 'number' && Number.isFinite(b.attendedOffset)) {
      updates.attendedOffset = Math.max(0, Math.floor(b.attendedOffset));
    }

    const updated = await repo.updateSubject(req.dbUser!.id, id, updates);
    if (!updated) return res.status(404).json({ error: 'Subject not found' });
    res.json(updated);
  } catch (error: unknown) {
    console.error('Update subject error:', error);
    res.status(500).json({ error: 'Failed to update subject' });
  }
});

apiRouter.delete('/subjects/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid subject id' });
    const deleted = await repo.deleteSubject(req.dbUser!.id, id);
    if (!deleted) return res.status(404).json({ error: 'Subject not found' });
    res.json({ deletedId: id });
  } catch (error: unknown) {
    console.error('Delete subject error:', error);
    res.status(500).json({ error: 'Failed to delete subject' });
  }
});

apiRouter.post('/timetable', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    const subjectId = Number(b.subjectId);
    const dayOfWeek = Number(b.dayOfWeek);
    if (!Number.isInteger(subjectId) || subjectId <= 0) {
      return res.status(400).json({ error: 'Valid subjectId is required' });
    }
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) {
      return res.status(400).json({ error: 'dayOfWeek must be 0..6' });
    }
    if (!isTimeStr(b.startTime) || !isTimeStr(b.endTime)) {
      return res.status(400).json({ error: 'Valid HH:MM startTime and endTime are required' });
    }

    const sessType = String(b.sessionType || 'lecture');
    const created = await repo.createTimetableSlot(req.dbUser!.id, {
      subjectId,
      dayOfWeek,
      startTime: b.startTime,
      endTime: b.endTime,
      room: String(b.room || '').slice(0, 60),
      sessionType: ['lecture', 'lab', 'tutorial'].includes(sessType) ? sessType : 'lecture',
    });
    if (!created) return res.status(404).json({ error: 'Subject not found' });
    res.status(201).json(created);
  } catch (error: unknown) {
    console.error('Create timetable slot error:', error);
    res.status(500).json({ error: 'Failed to add timetable slot' });
  }
});

apiRouter.put('/timetable/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid timetable slot id' });

    const b = req.body || {};
    const updates: Record<string, unknown> = {};
    if (Number.isInteger(b.subjectId) && b.subjectId > 0) updates.subjectId = b.subjectId;
    if (Number.isInteger(b.dayOfWeek) && b.dayOfWeek >= 0 && b.dayOfWeek <= 6) {
      updates.dayOfWeek = b.dayOfWeek;
    }
    if (isTimeStr(b.startTime)) updates.startTime = b.startTime;
    if (isTimeStr(b.endTime)) updates.endTime = b.endTime;
    if (typeof b.room === 'string') updates.room = b.room.slice(0, 60);
    if (typeof b.sessionType === 'string') {
      updates.sessionType = ['lecture', 'lab', 'tutorial'].includes(b.sessionType)
        ? b.sessionType
        : 'lecture';
    }

    const updated = await repo.updateTimetableSlot(req.dbUser!.id, id, updates);
    if (!updated) return res.status(404).json({ error: 'Timetable slot not found' });
    res.json(updated);
  } catch (error: unknown) {
    console.error('Update timetable slot error:', error);
    res.status(500).json({ error: 'Failed to update timetable slot' });
  }
});

apiRouter.delete('/timetable/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid timetable slot id' });
    const deleted = await repo.deleteTimetableSlot(req.dbUser!.id, id);
    if (!deleted) return res.status(404).json({ error: 'Timetable slot not found' });
    res.json({ deletedId: id });
  } catch (error: unknown) {
    console.error('Delete timetable slot error:', error);
    res.status(500).json({ error: 'Failed to delete timetable slot' });
  }
});

apiRouter.post('/calendar-events', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    if (typeof b.title !== 'string' || !b.title.trim() || !isISODate(b.startDate)) {
      return res.status(400).json({ error: 'Title and valid startDate (YYYY-MM-DD) are required' });
    }
    const endDate = isISODate(b.endDate) && b.endDate >= b.startDate ? b.endDate : b.startDate;
    const subDow = Number(b.substituteDayOfWeek);
    const created = await repo.createAcademicEvent(req.dbUser!.id, {
      title: b.title.trim().slice(0, 140),
      eventType: String(b.eventType || 'college_holiday').slice(0, 40),
      startDate: b.startDate,
      endDate,
      affectsAttendance: Boolean(b.affectsAttendance ?? true),
      substituteDayOfWeek:
        b.substituteDayOfWeek !== null &&
        b.substituteDayOfWeek !== undefined &&
        Number.isInteger(subDow)
          ? Math.min(6, Math.max(0, subDow))
          : null,
      description: String(b.description || '').slice(0, 400),
    });
    res.status(201).json(created);
  } catch (error: unknown) {
    console.error('Create calendar event error:', error);
    res.status(500).json({ error: 'Failed to create academic event' });
  }
});

apiRouter.post('/calendar-events/batch', async (req: AuthRequest, res: Response) => {
  try {
    const rawEvents = Array.isArray(req.body?.events) ? req.body.events.slice(0, 300) : [];
    const createdList = [];
    for (const b of rawEvents) {
      if (!b || typeof b.title !== 'string' || !b.title.trim() || !isISODate(b.startDate)) {
        continue;
      }
      const endDate = isISODate(b.endDate) && b.endDate >= b.startDate ? b.endDate : b.startDate;
      const subDow = Number(b.substituteDayOfWeek);
      const created = await repo.createAcademicEvent(req.dbUser!.id, {
        title: b.title.trim().slice(0, 140),
        eventType: String(b.eventType || 'college_holiday').slice(0, 40),
        startDate: b.startDate,
        endDate,
        affectsAttendance: Boolean(b.affectsAttendance ?? true),
        substituteDayOfWeek:
          b.substituteDayOfWeek !== null &&
          b.substituteDayOfWeek !== undefined &&
          Number.isInteger(subDow)
            ? Math.min(6, Math.max(0, subDow))
            : null,
        description: String(b.description || '').slice(0, 400),
      });
      createdList.push(created);
    }
    res.status(201).json({ events: createdList });
  } catch (error: unknown) {
    console.error('Batch calendar event error:', error);
    res.status(500).json({ error: 'Failed to import academic events' });
  }
});

apiRouter.put('/calendar-events/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid event id' });
    const b = req.body || {};
    const updates: Record<string, unknown> = {};
    if (typeof b.title === 'string' && b.title.trim()) updates.title = b.title.trim().slice(0, 140);
    if (typeof b.eventType === 'string') updates.eventType = b.eventType.slice(0, 40);
    if (isISODate(b.startDate)) updates.startDate = b.startDate;
    if (isISODate(b.endDate)) {
      updates.endDate =
        isISODate(b.startDate) && b.endDate < b.startDate ? b.startDate : b.endDate;
    }
    if (typeof b.affectsAttendance === 'boolean') updates.affectsAttendance = b.affectsAttendance;
    if (b.substituteDayOfWeek === null || b.substituteDayOfWeek === '') {
      updates.substituteDayOfWeek = null;
    } else if (
      b.substituteDayOfWeek !== undefined &&
      Number.isInteger(Number(b.substituteDayOfWeek))
    ) {
      const subDow = Number(b.substituteDayOfWeek);
      updates.substituteDayOfWeek = Math.min(6, Math.max(0, subDow));
    }
    if (typeof b.description === 'string') updates.description = b.description.slice(0, 400);

    const updated = await repo.updateAcademicEvent(req.dbUser!.id, id, updates);
    if (!updated) return res.status(404).json({ error: 'Event not found' });
    res.json(updated);
  } catch (error: unknown) {
    console.error('Update calendar event error:', error);
    res.status(500).json({ error: 'Failed to update academic event' });
  }
});

apiRouter.delete('/calendar-events/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid event id' });
    const deleted = await repo.deleteAcademicEvent(req.dbUser!.id, id);
    if (!deleted) return res.status(404).json({ error: 'Event not found' });
    res.json({ deletedId: id });
  } catch (error: unknown) {
    console.error('Delete calendar event error:', error);
    res.status(500).json({ error: 'Failed to delete academic event' });
  }
});

apiRouter.post('/attendance', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    const subjectId = Number(b.subjectId);
    if (!Number.isInteger(subjectId) || subjectId <= 0 || !isISODate(b.date)) {
      return res.status(400).json({ error: 'Valid subjectId and date (YYYY-MM-DD) are required' });
    }
    const validStatuses = ['attended', 'missed', 'cancelled', 'upcoming'];
    if (!validStatuses.includes(String(b.status))) {
      return res.status(400).json({ error: 'Invalid attendance status' });
    }
    const parsedSlotId = parseOptionalPositiveInt(b.slotId);
    if (!parsedSlotId.valid) {
      return res.status(400).json({ error: 'Invalid timetable slot id' });
    }
    const validMethods = ['manual', 'location_assisted', 'qr_ready'];
    const verificationMethod = validMethods.includes(String(b.verificationMethod || 'manual'))
      ? String(b.verificationMethod || 'manual')
      : 'manual';

    const recordId =
      typeof b.recordId === 'number' && Number.isInteger(b.recordId) && b.recordId > 0
        ? b.recordId
        : null;

    const saved = await repo.upsertAttendanceRecord(req.dbUser!.id, {
      recordId,
      subjectId,
      slotId: parsedSlotId.value,
      date: b.date,
      startTime: isTimeStr(b.startTime) ? b.startTime : '09:00',
      endTime: isTimeStr(b.endTime) ? b.endTime : '10:00',
      status: b.status,
      verificationMethod,
      notes: String(b.notes || '').slice(0, 300),
    });
    if (!saved) return res.status(404).json({ error: 'Subject or slot not found' });
    res.json(saved);
  } catch (error: unknown) {
    console.error('Save attendance error:', error);
    res.status(500).json({ error: 'Failed to save attendance' });
  }
});

apiRouter.delete('/attendance/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid attendance record id' });
    const deleted = await repo.deleteAttendanceRecord(req.dbUser!.id, id);
    if (!deleted) return res.status(404).json({ error: 'Attendance record not found' });
    res.json({ deletedId: id });
  } catch (error: unknown) {
    console.error('Delete attendance error:', error);
    res.status(500).json({ error: 'Failed to delete attendance record' });
  }
});

apiRouter.post('/planned-absences', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    if (!isISODate(b.date)) {
      return res.status(400).json({ error: 'Valid date (YYYY-MM-DD) is required' });
    }
    const parsedSubjectId = parseOptionalPositiveInt(b.subjectId);
    const parsedSlotId = parseOptionalPositiveInt(b.slotId);
    if (!parsedSubjectId.valid || !parsedSlotId.valid) {
      return res.status(400).json({ error: 'Invalid subjectId or slotId' });
    }
    const created = await repo.createPlannedAbsence(req.dbUser!.id, {
      date: b.date,
      subjectId: parsedSubjectId.value,
      slotId: parsedSlotId.value,
      reason: String(b.reason || '').slice(0, 240),
      status: 'active',
    });
    if (!created) return res.status(404).json({ error: 'Subject or slot not found' });
    res.status(201).json(created);
  } catch (error: unknown) {
    console.error('Save planned absence error:', error);
    res.status(500).json({ error: 'Failed to save planned absence' });
  }
});

apiRouter.post('/planned-absences/batch', async (req: AuthRequest, res: Response) => {
  try {
    const rawEntries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    if (rawEntries.length === 0) {
      return res.status(400).json({ error: 'At least one planned absence entry is required' });
    }
    const createdList = [];
    for (const item of rawEntries.slice(0, 60)) {
      if (!item || !isISODate(item.date)) continue;
      const parsedSubjectId = parseOptionalPositiveInt(item.subjectId);
      const parsedSlotId = parseOptionalPositiveInt(item.slotId);
      if (!parsedSubjectId.valid || !parsedSlotId.valid) continue;
      const created = await repo.createPlannedAbsence(req.dbUser!.id, {
        date: item.date,
        subjectId: parsedSubjectId.value,
        slotId: parsedSlotId.value,
        reason: String(item.reason || '').slice(0, 240),
        status: 'active',
      });
      if (created) createdList.push(created);
    }
    if (createdList.length === 0) {
      return res.status(400).json({ error: 'No valid planned absence entries were provided' });
    }
    res.status(201).json({ plannedAbsences: createdList });
  } catch (error: unknown) {
    console.error('Batch planned absences error:', error);
    res.status(500).json({ error: 'Failed to save planned absences' });
  }
});

apiRouter.patch('/planned-absences/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid planned absence id' });
    const status = req.body?.status === 'cancelled' ? 'cancelled' : 'active';
    const updated = await repo.updatePlannedAbsenceStatus(req.dbUser!.id, id, status);
    if (!updated) return res.status(404).json({ error: 'Planned absence not found' });
    res.json(updated);
  } catch (error: unknown) {
    console.error('Update planned absence error:', error);
    res.status(500).json({ error: 'Failed to update planned absence' });
  }
});

apiRouter.delete('/planned-absences/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid planned absence id' });
    const deleted = await repo.deletePlannedAbsence(req.dbUser!.id, id);
    if (!deleted) return res.status(404).json({ error: 'Planned absence not found' });
    res.json({ deletedId: id });
  } catch (error: unknown) {
    console.error('Delete planned absence error:', error);
    res.status(500).json({ error: 'Failed to delete planned absence' });
  }
});

apiRouter.post('/productivity', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    if (typeof b.title !== 'string' || !b.title.trim() || !isISODate(b.date)) {
      return res.status(400).json({ error: 'Title and valid date are required' });
    }
    const created = await repo.createProductivityEvent(req.dbUser!.id, {
      title: b.title.trim().slice(0, 140),
      category: String(b.category || 'coding').slice(0, 40),
      date: b.date,
      startTime: isTimeStr(b.startTime) ? b.startTime : '16:00',
      endTime: isTimeStr(b.endTime) ? b.endTime : '17:30',
      completed: Boolean(b.completed),
      priority: ['low', 'medium', 'high'].includes(String(b.priority))
        ? String(b.priority)
        : 'medium',
      notes: String(b.notes || '').slice(0, 400),
    });
    res.status(201).json(created);
  } catch (error: unknown) {
    console.error('Create productivity event error:', error);
    res.status(500).json({ error: 'Failed to create productivity event' });
  }
});

apiRouter.put('/productivity/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid productivity event id' });
    const b = req.body || {};
    const updates: Record<string, unknown> = {};
    if (typeof b.title === 'string' && b.title.trim()) updates.title = b.title.trim().slice(0, 140);
    if (typeof b.category === 'string') updates.category = b.category.slice(0, 40);
    if (isISODate(b.date)) updates.date = b.date;
    if (isTimeStr(b.startTime)) updates.startTime = b.startTime;
    if (isTimeStr(b.endTime)) updates.endTime = b.endTime;
    if (typeof b.completed === 'boolean') updates.completed = b.completed;
    if (typeof b.priority === 'string') {
      updates.priority = ['low', 'medium', 'high'].includes(b.priority) ? b.priority : 'medium';
    }
    if (typeof b.notes === 'string') updates.notes = b.notes.slice(0, 400);

    const updated = await repo.updateProductivityEvent(req.dbUser!.id, id, updates);
    if (!updated) return res.status(404).json({ error: 'Productivity event not found' });
    res.json(updated);
  } catch (error: unknown) {
    console.error('Update productivity event error:', error);
    res.status(500).json({ error: 'Failed to update productivity event' });
  }
});

apiRouter.delete('/productivity/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid productivity event id' });
    const deleted = await repo.deleteProductivityEvent(req.dbUser!.id, id);
    if (!deleted) return res.status(404).json({ error: 'Productivity event not found' });
    res.json({ deletedId: id });
  } catch (error: unknown) {
    console.error('Delete productivity event error:', error);
    res.status(500).json({ error: 'Failed to delete productivity event' });
  }
});

apiRouter.post('/archives', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    if (typeof b.semesterName !== 'string' || !b.semesterName.trim()) {
      return res.status(400).json({ error: 'Semester name is required' });
    }
    const workspace = await repo.getUserWorkspace(req.dbUser!.id);
    const parsedPct = Number(b.overallPercentage);
    const created = await repo.createSemesterArchive(req.dbUser!.id, {
      semesterName: b.semesterName.trim().slice(0, 80),
      collegeName: workspace.profile?.collegeName || '',
      startDate: workspace.profile?.semesterStartDate || '',
      endDate: workspace.profile?.semesterEndDate || '',
      overallPercentage: Number.isFinite(parsedPct) ? Math.min(100, Math.max(0, parsedPct)) : 0,
      snapshot: {
        subjects: workspace.subjects,
        attendanceRecords: workspace.attendanceRecords,
        academicEvents: workspace.academicEvents,
      },
    });
    res.status(201).json(created);
  } catch (error: unknown) {
    console.error('Create semester archive error:', error);
    res.status(500).json({ error: 'Failed to create semester archive' });
  }
});

apiRouter.get('/export', async (req: AuthRequest, res: Response) => {
  try {
    const workspace = await repo.getUserWorkspace(req.dbUser!.id);
    res.json({
      exportedAt: new Date().toISOString(),
      version: 1,
      ...workspace,
    });
  } catch (error: unknown) {
    console.error('Export backup error:', error);
    res.status(500).json({ error: 'Failed to export backup' });
  }
});

apiRouter.post('/restore', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body;
    if (!isPlainObject(b) || !Array.isArray(b.subjects)) {
      return res.status(400).json({ error: 'Invalid backup JSON file' });
    }

    const sanitizedBackup = {
      profile: isPlainObject(b.profile)
        ? {
            name: typeof b.profile.name === 'string' ? b.profile.name.slice(0, 120) : undefined,
            collegeName:
              typeof b.profile.collegeName === 'string'
                ? b.profile.collegeName.slice(0, 180)
                : undefined,
            department:
              typeof b.profile.department === 'string'
                ? b.profile.department.slice(0, 120)
                : undefined,
            semester:
              typeof b.profile.semester === 'string' ? b.profile.semester.slice(0, 60) : undefined,
            section:
              typeof b.profile.section === 'string' ? b.profile.section.slice(0, 40) : undefined,
            defaultMinAttendance:
              typeof b.profile.defaultMinAttendance === 'number' &&
              Number.isFinite(b.profile.defaultMinAttendance)
                ? Math.min(100, Math.max(1, b.profile.defaultMinAttendance))
                : undefined,
            workingDays: Array.isArray(b.profile.workingDays)
              ? Array.from(
                  new Set(
                    b.profile.workingDays
                      .map(Number)
                      .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)
                  )
                )
              : undefined,
            semesterStartDate:
              isISODate(b.profile.semesterStartDate) || b.profile.semesterStartDate === ''
                ? b.profile.semesterStartDate
                : undefined,
            semesterEndDate:
              isISODate(b.profile.semesterEndDate) || b.profile.semesterEndDate === ''
                ? b.profile.semesterEndDate
                : undefined,
            onboardingCompleted:
              typeof b.profile.onboardingCompleted === 'boolean'
                ? b.profile.onboardingCompleted
                : true,
          }
        : undefined,
      subjects: b.subjects
        .slice(0, 100)
        .filter((s): s is Record<string, unknown> => isPlainObject(s))
        .map((s) => {
          const conductedOffset = Math.max(0, Math.floor(Number(s.conductedOffset) || 0));
          const attendedOffset = Math.min(
            conductedOffset,
            Math.max(0, Math.floor(Number(s.attendedOffset) || 0))
          );
          return {
            id: typeof s.id === 'number' ? s.id : undefined,
            name: String(s.name || 'Subject').trim().slice(0, 120),
            code: String(s.code || '').trim().slice(0, 32),
            instructor: String(s.instructor || '').trim().slice(0, 120),
            color: sanitizeColor(s.color),
            credits:
              typeof s.credits === 'number' && Number.isFinite(s.credits)
                ? Math.min(10, Math.max(1, Math.round(s.credits)))
                : 3,
            minAttendance:
              typeof s.minAttendance === 'number' && Number.isFinite(s.minAttendance)
                ? Math.min(100, Math.max(0, s.minAttendance))
                : null,
            conductedOffset,
            attendedOffset,
          };
        }),
      timetableSlots: (Array.isArray(b.timetableSlots) ? b.timetableSlots : [])
        .slice(0, 300)
        .filter((sl): sl is Record<string, unknown> => isPlainObject(sl))
        .map((sl) => {
          const rawDow = sl.dayOfWeek;
          const parsedDow =
            rawDow !== null && rawDow !== undefined && rawDow !== '' ? Number(rawDow) : NaN;
          const dayOfWeek = Number.isFinite(parsedDow)
            ? Math.min(6, Math.max(0, Math.floor(parsedDow)))
            : 1;
          return {
            id: typeof sl.id === 'number' ? sl.id : undefined,
            subjectId: Number(sl.subjectId),
            dayOfWeek,
            startTime: isTimeStr(sl.startTime) ? sl.startTime : '09:00',
            endTime: isTimeStr(sl.endTime) ? sl.endTime : '10:00',
            room: String(sl.room || '').slice(0, 60),
            sessionType: ['lecture', 'lab', 'tutorial'].includes(String(sl.sessionType))
              ? String(sl.sessionType)
              : 'lecture',
          };
        }),
      academicEvents: (Array.isArray(b.academicEvents) ? b.academicEvents : [])
        .slice(0, 500)
        .filter((ev): ev is Record<string, unknown> => isPlainObject(ev) && isISODate(ev.startDate))
        .map((ev) => ({
          title: String(ev.title || 'Academic Event').slice(0, 140),
          eventType: String(ev.eventType || 'college_event').slice(0, 40),
          startDate: String(ev.startDate),
          endDate:
            isISODate(ev.endDate) && ev.endDate >= String(ev.startDate)
              ? String(ev.endDate)
              : String(ev.startDate),
          affectsAttendance: Boolean(ev.affectsAttendance),
          substituteDayOfWeek:
            ev.substituteDayOfWeek !== null &&
            ev.substituteDayOfWeek !== undefined &&
            ev.substituteDayOfWeek !== '' &&
            Number.isInteger(Number(ev.substituteDayOfWeek))
              ? Math.min(6, Math.max(0, Number(ev.substituteDayOfWeek)))
              : null,
          description: String(ev.description || '').slice(0, 400),
        })),
      attendanceRecords: (Array.isArray(b.attendanceRecords) ? b.attendanceRecords : [])
        .slice(0, 5000)
        .filter(
          (rec): rec is Record<string, unknown> =>
            isPlainObject(rec) &&
            isISODate(rec.date) &&
            ['attended', 'missed', 'cancelled', 'upcoming'].includes(String(rec.status))
        )
        .map((rec) => ({
          subjectId: Number(rec.subjectId),
          slotId: Number.isInteger(Number(rec.slotId)) && Number(rec.slotId) > 0 ? Number(rec.slotId) : null,
          date: String(rec.date),
          startTime: isTimeStr(rec.startTime) ? rec.startTime : '09:00',
          endTime: isTimeStr(rec.endTime) ? rec.endTime : '10:00',
          status: String(rec.status),
          verificationMethod: ['manual', 'location_assisted', 'qr_ready'].includes(
            String(rec.verificationMethod)
          )
            ? String(rec.verificationMethod)
            : 'manual',
          notes: String(rec.notes || '').slice(0, 300),
        })),
      plannedAbsences: (Array.isArray(b.plannedAbsences) ? b.plannedAbsences : [])
        .slice(0, 1000)
        .filter((pa): pa is Record<string, unknown> => isPlainObject(pa) && isISODate(pa.date))
        .map((pa) => ({
          date: String(pa.date),
          subjectId:
            pa.subjectId !== null && pa.subjectId !== undefined && Number.isInteger(Number(pa.subjectId))
              ? Number(pa.subjectId)
              : null,
          slotId:
            pa.slotId !== null && pa.slotId !== undefined && Number.isInteger(Number(pa.slotId))
              ? Number(pa.slotId)
              : null,
          reason: String(pa.reason || '').slice(0, 240),
          status: pa.status === 'cancelled' ? 'cancelled' : 'active',
        })),
      productivityEvents: (Array.isArray(b.productivityEvents) ? b.productivityEvents : [])
        .slice(0, 2000)
        .filter((pe): pe is Record<string, unknown> => isPlainObject(pe) && isISODate(pe.date))
        .map((pe) => ({
          title: String(pe.title || 'Focus Session').slice(0, 140),
          category: String(pe.category || 'coding').slice(0, 40),
          date: String(pe.date),
          startTime: isTimeStr(pe.startTime) ? pe.startTime : '16:00',
          endTime: isTimeStr(pe.endTime) ? pe.endTime : '17:30',
          completed: Boolean(pe.completed),
          priority: ['low', 'medium', 'high'].includes(String(pe.priority))
            ? String(pe.priority)
            : 'medium',
          notes: String(pe.notes || '').slice(0, 400),
        })),
    };

    await repo.restoreUserBackup(req.dbUser!.id, sanitizedBackup);
    const workspace = await repo.getUserWorkspace(req.dbUser!.id);
    res.json(workspace);
  } catch (error: unknown) {
    console.error('Restore backup error:', error);
    res.status(500).json({ error: 'Failed to restore backup' });
  }
});

apiRouter.post('/parse-timetable', aiParseRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const { data, mimeType, filename, textContent } = req.body || {};
    const hasFile = typeof data === 'string' && data.length > 0;
    const hasText = typeof textContent === 'string' && textContent.trim().length > 0;
    if (!hasFile && !hasText) {
      return res.status(400).json({ error: 'Please upload a file or paste timetable text.' });
    }
    if (hasFile && data.length > 24 * 1024 * 1024) {
      return res.status(413).json({ error: 'Uploaded file exceeds maximum allowed size.' });
    }
    if (hasText && textContent.length > 150000) {
      return res.status(400).json({ error: 'Pasted text exceeds maximum length.' });
    }
    const parsed = await parseTimetableDocument({
      base64Data: hasFile ? data : undefined,
      mimeType: typeof mimeType === 'string' ? mimeType.slice(0, 120) : '',
      filename: String(filename || 'timetable').slice(0, 180),
      textContent: hasText ? textContent : undefined,
    });
    res.json(parsed);
  } catch (error: unknown) {
    if (error instanceof GeminiServiceError) {
      return res.status(safeErrorStatus(error.statusCode)).json({ error: error.message });
    }
    console.error('Timetable extraction error:', error);
    res.status(500).json({ error: 'Failed to extract timetable from uploaded file' });
  }
});

apiRouter.post('/parse-calendar', aiParseRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const { data, mimeType, filename, textContent } = req.body || {};
    const hasFile = typeof data === 'string' && data.length > 0;
    const hasText = typeof textContent === 'string' && textContent.trim().length > 0;
    if (!hasFile && !hasText) {
      return res.status(400).json({ error: 'Please upload a file or paste academic calendar text.' });
    }
    if (hasFile && data.length > 24 * 1024 * 1024) {
      return res.status(413).json({ error: 'Uploaded file exceeds maximum allowed size.' });
    }
    if (hasText && textContent.length > 150000) {
      return res.status(400).json({ error: 'Pasted text exceeds maximum length.' });
    }
    const entries = await parseAcademicCalendarDocument({
      base64Data: hasFile ? data : undefined,
      mimeType: typeof mimeType === 'string' ? mimeType.slice(0, 120) : '',
      filename: String(filename || 'calendar').slice(0, 180),
      textContent: hasText ? textContent : undefined,
    });
    res.json({ entries });
  } catch (error: unknown) {
    if (error instanceof GeminiServiceError) {
      return res.status(safeErrorStatus(error.statusCode)).json({ error: error.message });
    }
    console.error('Calendar extraction error:', error);
    res.status(500).json({ error: 'Failed to extract academic calendar from uploaded file' });
  }
});

apiRouter.post('/parse-absence-plan', aiParseRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    const promptText = typeof b.text === 'string' ? b.text.trim() : '';
    if (!promptText) {
      return res.status(400).json({ error: 'Please type your absence plan or leave dates.' });
    }
    if (promptText.length > 1500) {
      return res.status(400).json({ error: 'Typed absence description must be 1500 characters or fewer.' });
    }

    const snapshotCtx = isPlainObject(b.workspaceContext) ? b.workspaceContext : null;
    const workspace = snapshotCtx ? null : await repo.getUserWorkspace(req.dbUser!.id);
    const referenceDate = isISODate(b.referenceDate)
      ? b.referenceDate
      : formatLocalISODate();

    const parsed = await parseAbsencePlanText({
      promptText,
      referenceDate,
      semesterStartDate:
        typeof snapshotCtx?.semesterStartDate === 'string'
          ? snapshotCtx.semesterStartDate
          : workspace?.profile?.semesterStartDate || '',
      semesterEndDate:
        typeof snapshotCtx?.semesterEndDate === 'string'
          ? snapshotCtx.semesterEndDate
          : workspace?.profile?.semesterEndDate || '',
      workingDays: Array.isArray(snapshotCtx?.workingDays)
        ? snapshotCtx.workingDays.map(Number)
        : workspace?.profile?.workingDays || [1, 2, 3, 4, 5],
      subjects: Array.isArray(snapshotCtx?.subjects)
        ? snapshotCtx.subjects.map((s: Record<string, unknown>) => ({
            id: Number(s.id),
            name: String(s.name || ''),
            code: String(s.code || ''),
          }))
        : (workspace?.subjects || []).map((s) => ({
            id: s.id,
            name: s.name,
            code: s.code,
          })),
    });

    res.json(parsed);
  } catch (error: unknown) {
    if (error instanceof GeminiServiceError) {
      return res.status(safeErrorStatus(error.statusCode)).json({ error: error.message });
    }
    console.error('Absence plan parsing error:', error);
    res.status(500).json({ error: 'Failed to parse typed absence plan' });
  }
});

apiRouter.post('/productivity/agent', aiParseRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const b = isPlainObject(req.body) ? req.body : {};
    const message = typeof b.message === 'string' ? b.message.trim() : '';
    if (!message) {
      return res.status(400).json({ error: 'Please type a message for the Productivity AI planner.' });
    }
    if (message.length > 2000) {
      return res.status(400).json({ error: 'Message must be 2000 characters or fewer.' });
    }

    const referenceDate = isISODate(b.referenceDate)
      ? b.referenceDate
      : formatLocalISODate();

    const history = Array.isArray(b.history)
      ? b.history
          .slice(-10)
          .filter(
            (h): h is { role: 'user' | 'assistant'; text: string } =>
              isPlainObject(h) &&
              (h.role === 'user' || h.role === 'assistant') &&
              typeof h.text === 'string'
          )
          .map((h) => ({ role: h.role, text: h.text.slice(0, 1200) }))
      : [];

    const snapshot = isPlainObject(b.workspaceSnapshot) ? b.workspaceSnapshot : null;
    const workspace = snapshot
      ? {
          subjects: Array.isArray(snapshot.subjects) ? (snapshot.subjects as Subject[]) : [],
          timetableSlots: Array.isArray(snapshot.timetableSlots)
            ? (snapshot.timetableSlots as TimetableSlot[])
            : [],
          academicEvents: Array.isArray(snapshot.academicEvents)
            ? (snapshot.academicEvents as AcademicEvent[])
            : [],
          attendanceRecords: Array.isArray(snapshot.attendanceRecords)
            ? (snapshot.attendanceRecords as AttendanceRecord[])
            : [],
          plannedAbsences: Array.isArray(snapshot.plannedAbsences)
            ? (snapshot.plannedAbsences as PlannedAbsence[])
            : [],
          productivityEvents: Array.isArray(snapshot.productivityEvents)
            ? (snapshot.productivityEvents as ProductivityEvent[])
            : [],
          profile: isPlainObject(snapshot.profile)
            ? {
                workingDays: Array.isArray(snapshot.profile.workingDays)
                  ? snapshot.profile.workingDays.map(Number)
                  : [1, 2, 3, 4, 5],
                defaultMinAttendance: Number(snapshot.profile.defaultMinAttendance) || 75,
                semesterStartDate: String(snapshot.profile.semesterStartDate || ''),
                semesterEndDate: String(snapshot.profile.semesterEndDate || ''),
              }
            : null,
        }
      : await repo.getUserWorkspace(req.dbUser!.id);

    const engineInput: EngineInput = {
      subjects: workspace.subjects,
      timetableSlots: workspace.timetableSlots,
      academicEvents: workspace.academicEvents,
      attendanceRecords: workspace.attendanceRecords,
      plannedAbsences: workspace.plannedAbsences,
      workingDays: workspace.profile?.workingDays || [1, 2, 3, 4, 5],
      defaultMinAttendance: Math.max(75, workspace.profile?.defaultMinAttendance || 75),
      semesterStartDate: workspace.profile?.semesterStartDate || '',
      semesterEndDate: workspace.profile?.semesterEndDate || '',
      referenceDate,
    };

    const forecasts = computeSubjectForecasts(engineInput);
    const upcomingDays = findProductivityDays(engineInput, workspace.productivityEvents, 45);
    const dayLookup = new Map(upcomingDays.map((d) => [d.date, d]));

    const agentOutput = await runProductivityAgent({
      message,
      history,
      referenceDate,
      defaultMinAttendance: engineInput.defaultMinAttendance,
      subjects: forecasts.map((f) => ({
        id: f.subject.id,
        name: f.subject.name,
        code: f.subject.code,
        credits: f.subject.credits ?? 3,
        currentPercentage: f.currentPercentage,
        requiredPercentage: Math.max(75, f.requiredPercentage),
        conducted: f.conducted,
        attended: f.attended,
        safeConsecutiveSkipsNow: f.safeConsecutiveSkipsNow,
      })),
      upcomingDays,
      existingProductivity: workspace.productivityEvents.map((p) => ({
        id: p.id,
        title: p.title,
        date: p.date,
        startTime: p.startTime,
        endTime: p.endTime,
        category: p.category,
        completed: p.completed,
      })),
    });

    const executedActions: Array<{ type: string; summary: string; data?: unknown }> = [];
    const blockedActions: Array<{ type: string; reason: string }> = [];
    const clientMutations: Array<
      | {
          type: 'create_productivity_block';
          syncToGoogleCalendar?: boolean;
          payload: {
            title: string;
            category: string;
            date: string;
            startTime: string;
            endTime: string;
            completed: boolean;
            priority: string;
            notes: string;
          };
        }
      | {
          type: 'create_planned_absence';
          payload: {
            date: string;
            subjectId: number | null;
            slotId: null;
            reason: string;
            status: 'active';
          };
        }
      | {
          type: 'update_subject_credits';
          subjectId: number;
          credits: number;
        }
    > = [];
    const pendingCalendarSyncs: Array<{
      title: string;
      date: string;
      startTime: string;
      endTime: string;
      notes: string;
      productivityId?: number;
    }> = [];

    for (const act of agentOutput.actions) {
      if (act.type === 'create_productivity_block' && act.title && act.date) {
        const blockPayload = {
          title: act.title,
          category: act.category || 'coding',
          date: act.date,
          startTime: act.startTime || '18:00',
          endTime: act.endTime || '19:30',
          completed: false,
          priority: act.priority || 'medium',
          notes: act.notes || 'Planned by AttendWise AI Assistant',
        };
        if (snapshot) {
          clientMutations.push({
            type: 'create_productivity_block',
            syncToGoogleCalendar: Boolean(act.syncToGoogleCalendar),
            payload: blockPayload,
          });
          executedActions.push({
            type: 'create_productivity_block',
            summary: `Added "${blockPayload.title}" on ${blockPayload.date} (${blockPayload.startTime}–${blockPayload.endTime})`,
          });
        } else {
          const created = await repo.createProductivityEvent(req.dbUser!.id, blockPayload);
          executedActions.push({
            type: 'create_productivity_block',
            summary: `Added "${created.title}" on ${created.date} (${created.startTime}–${created.endTime})`,
            data: created,
          });
          if (act.syncToGoogleCalendar) {
            pendingCalendarSyncs.push({
              title: created.title,
              date: created.date,
              startTime: created.startTime,
              endTime: created.endTime,
              notes: created.notes,
              productivityId: created.id,
            });
          }
        }
      } else if (act.type === 'create_planned_absence' && act.date) {
        const dayInfo =
          dayLookup.get(act.date) ||
          (act.date >= referenceDate
            ? findProductivityDays(
                { ...engineInput, referenceDate: act.date },
                workspace.productivityEvents,
                0
              )[0]
            : undefined);
        // Strictly enforce all rules before allowing a leave (including dates outside 45-day window and missing-timetable working days)!
        if (!dayInfo || !dayInfo.eligibleForProductivityLeave) {
          blockedActions.push({
            type: 'create_planned_absence',
            reason:
              dayInfo?.blockReasonText ||
              `Leave on ${act.date} blocked to protect your timetable, 1-credit, lab, and ≥75% attendance rules.`,
          });
          continue;
        }
        const absencePayload = {
          date: act.date,
          subjectId: act.subjectId ?? null,
          slotId: null,
          reason: act.reason || 'Productivity sprint',
          status: 'active' as const,
        };
        if (snapshot) {
          clientMutations.push({
            type: 'create_planned_absence',
            payload: absencePayload,
          });
          executedActions.push({
            type: 'create_planned_absence',
            summary: `Marked attendance-safe planned leave on ${act.date}`,
          });
        } else {
          const createdAbsence = await repo.createPlannedAbsence(req.dbUser!.id, absencePayload);
          if (createdAbsence) {
            executedActions.push({
              type: 'create_planned_absence',
              summary: `Marked attendance-safe planned leave on ${act.date}`,
              data: createdAbsence,
            });
          }
        }
      } else if (act.type === 'update_subject_credits' && act.subjectId && act.credits) {
        if (snapshot) {
          const targetSubj = workspace.subjects.find((s) => s.id === act.subjectId);
          clientMutations.push({
            type: 'update_subject_credits',
            subjectId: act.subjectId,
            credits: act.credits,
          });
          executedActions.push({
            type: 'update_subject_credits',
            summary: `Updated ${targetSubj?.name || 'subject'} to ${act.credits} credit${act.credits === 1 ? '' : 's'}`,
          });
        } else {
          const updatedSubj = await repo.updateSubject(req.dbUser!.id, act.subjectId, {
            credits: act.credits,
          });
          if (updatedSubj) {
            executedActions.push({
              type: 'update_subject_credits',
              summary: `Updated ${updatedSubj.name} to ${act.credits} credit${act.credits === 1 ? '' : 's'}`,
              data: updatedSubj,
            });
          }
        }
      }
    }

    res.json({
      reply: agentOutput.reply,
      executedActions,
      blockedActions,
      pendingCalendarSyncs,
      clientMutations,
    });
  } catch (error: unknown) {
    if (error instanceof GeminiServiceError) {
      return res.status(safeErrorStatus(error.statusCode)).json({ error: error.message });
    }
    console.error('Productivity agent error:', error);
    res.status(500).json({ error: 'Failed to process productivity planner request' });
  }
});

apiRouter.post('/productivity/search-events', aiParseRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const b = isPlainObject(req.body) ? req.body : {};
    const referenceDate = isISODate(b.referenceDate)
      ? b.referenceDate
      : formatLocalISODate();
    const topic = typeof b.topic === 'string' ? b.topic.slice(0, 200) : '';
    const location = typeof b.location === 'string' ? b.location.slice(0, 120) : '';
    const website = typeof b.website === 'string' ? b.website.slice(0, 300) : '';

    const results = await searchUpcomingEvents({
      referenceDate,
      topic,
      location,
      website,
    });
    res.json(results);
  } catch (error: unknown) {
    if (error instanceof GeminiServiceError) {
      return res.status(safeErrorStatus(error.statusCode)).json({ error: error.message });
    }
    console.error('Live event search error:', error);
    res.status(500).json({ error: 'Failed to search live events' });
  }
});

apiRouter.post('/productivity/sync-emails', aiParseRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const b = isPlainObject(req.body) ? req.body : {};
    const referenceDate = isISODate(b.referenceDate)
      ? b.referenceDate
      : formatLocalISODate();

    if (!Array.isArray(b.emails)) {
      return res.status(400).json({ error: 'Missing scanned email list.' });
    }

    const sanitizedEmails: ScannedEmailInput[] = b.emails
      .slice(0, 35)
      .filter((item): item is Record<string, unknown> => isPlainObject(item) && typeof item.id === 'string')
      .map((item) => ({
        id: String(item.id).slice(0, 120),
        subject: String(item.subject || '(No Subject)').slice(0, 220),
        from: String(item.from || '').slice(0, 160),
        date: String(item.date || '').slice(0, 80),
        isoDate: typeof item.isoDate === 'string' ? item.isoDate.slice(0, 20) : undefined,
        snippet: String(item.snippet || '').slice(0, 300),
        bodyExcerpt: String(item.bodyExcerpt || item.snippet || '').slice(0, 950),
        links: Array.isArray(item.links)
          ? item.links
              .filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u))
              .slice(0, 5)
          : [],
      }));

    const snapshot = isPlainObject(b.workspaceSnapshot) ? b.workspaceSnapshot : null;
    const workspace = snapshot
      ? {
          subjects: Array.isArray(snapshot.subjects) ? (snapshot.subjects as Subject[]) : [],
          timetableSlots: Array.isArray(snapshot.timetableSlots)
            ? (snapshot.timetableSlots as TimetableSlot[])
            : [],
          academicEvents: Array.isArray(snapshot.academicEvents)
            ? (snapshot.academicEvents as AcademicEvent[])
            : [],
          attendanceRecords: Array.isArray(snapshot.attendanceRecords)
            ? (snapshot.attendanceRecords as AttendanceRecord[])
            : [],
          plannedAbsences: Array.isArray(snapshot.plannedAbsences)
            ? (snapshot.plannedAbsences as PlannedAbsence[])
            : [],
          productivityEvents: Array.isArray(snapshot.productivityEvents)
            ? (snapshot.productivityEvents as ProductivityEvent[])
            : [],
          profile: isPlainObject(snapshot.profile)
            ? {
                workingDays: Array.isArray(snapshot.profile.workingDays)
                  ? snapshot.profile.workingDays.map(Number)
                  : [1, 2, 3, 4, 5],
                defaultMinAttendance: Number(snapshot.profile.defaultMinAttendance) || 75,
                semesterStartDate: String(snapshot.profile.semesterStartDate || ''),
                semesterEndDate: String(snapshot.profile.semesterEndDate || ''),
              }
            : null,
        }
      : await repo.getUserWorkspace(req.dbUser!.id);

    const engineInput: EngineInput = {
      subjects: workspace.subjects,
      timetableSlots: workspace.timetableSlots,
      academicEvents: workspace.academicEvents,
      attendanceRecords: workspace.attendanceRecords,
      plannedAbsences: workspace.plannedAbsences,
      workingDays: workspace.profile?.workingDays || [1, 2, 3, 4, 5],
      defaultMinAttendance: Math.max(75, workspace.profile?.defaultMinAttendance || 75),
      semesterStartDate: workspace.profile?.semesterStartDate || '',
      semesterEndDate: workspace.profile?.semesterEndDate || '',
      referenceDate,
    };

    const upcomingDays = findProductivityDays(engineInput, workspace.productivityEvents, 60);
    const analysis = await analyzeEmailsAndFixSchedule({
      emails: sanitizedEmails,
      referenceDate,
      defaultMinAttendance: engineInput.defaultMinAttendance,
      upcomingDays,
      existingProductivity: workspace.productivityEvents.map((p) => ({
        id: p.id,
        title: p.title,
        category: p.category,
        date: p.date,
        startTime: p.startTime,
        endTime: p.endTime,
        priority: (p.priority === 'high' || p.priority === 'low' ? p.priority : 'medium') as
          | 'low'
          | 'medium'
          | 'high',
        notes: p.notes,
        completed: p.completed,
      })),
    });

    res.json(analysis);
  } catch (error: unknown) {
    if (error instanceof GeminiServiceError) {
      return res.status(safeErrorStatus(error.statusCode)).json({ error: error.message });
    }
    console.error('Email sync analysis error:', error);
    res.status(500).json({ error: 'Failed to analyze emails for schedule updates' });
  }
});

// Voqalize voice session routes (secret sk_ key stays strictly on the server)
const VOQALIZE_SESSIONS_CONNECT_URL = 'https://signal.voqalize.com/api/v1/sessions.connect';

function getVoqalizeConfigStatus() {
  const agentId = (process.env.VOQALIZE_AGENT_ID || '').trim();
  const agentSecret = (process.env.VOQALIZE_AGENT_SECRET || '').trim();
  const cortexUrl = (process.env.VOQALIZE_CORTEX_URL || '').trim();
  const missing: string[] = [];
  if (!agentId) missing.push('VOQALIZE_AGENT_ID');
  if (!agentSecret) missing.push('VOQALIZE_AGENT_SECRET');
  return {
    configured: Boolean(agentId && agentSecret),
    cortexConfigured: Boolean(cortexUrl),
    missing,
  };
}

function mapVoqalizeErrorMessage(status: number, bodyText: string): string {
  let code = '';
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const errObj = isPlainObject(parsed.error) ? parsed.error : null;
    code =
      typeof errObj?.code === 'string'
        ? errObj.code
        : typeof parsed.error === 'string'
        ? parsed.error
        : typeof parsed.code === 'string'
        ? parsed.code
        : '';
    detail =
      typeof errObj?.message === 'string'
        ? errObj.message
        : typeof parsed.info === 'string'
        ? parsed.info
        : typeof parsed.message === 'string'
        ? parsed.message
        : typeof parsed.detail === 'string'
        ? parsed.detail
        : '';
  } catch {
    detail = bodyText.slice(0, 220);
  }
  const combined = `${code} ${detail}`.toLowerCase();
  if (status === 409 || combined.includes('agent_not_configured')) {
    return 'This Voqalize agent is not connected to a brain yet. Turn on Cortex and start voqalize/brain.py (or pick a Hosted agent in app.voqalize.com).';
  }
  if (status === 403 || combined.includes('origin_not_allowed')) {
    return 'Voqalize rejected the request origin or key. Verify VOQALIZE_AGENT_SECRET is an sk_ secret key created for this agent.';
  }
  if (combined.includes('recording_not_permitted')) {
    return 'Recording requires an sk_ secret key and user consent.';
  }
  if (combined.includes('invalid_config')) {
    return 'Voqalize rejected the voice/language configuration. Check your agent settings in app.voqalize.com.';
  }
  if (status === 401) {
    return 'Invalid VOQALIZE_AGENT_SECRET. Create a fresh sk_ key on the Connect tab in app.voqalize.com.';
  }
  if (status === 422) {
    return `Voqalize rejected the session request fields: ${detail || 'check agent configuration'}.`;
  }
  return detail ? `Voqalize error (${status}): ${detail}` : `Unable to start Voqalize voice session (HTTP ${status}).`;
}

async function buildVoiceAttendanceContext(
  req: AuthRequest,
  b: Record<string, unknown>
): Promise<VoiceAssistantContext> {
  const referenceDate = isISODate(b.referenceDate)
    ? b.referenceDate
    : formatLocalISODate();

  const snapshot = isPlainObject(b.workspaceSnapshot) ? b.workspaceSnapshot : null;
  const workspace = snapshot
    ? {
        subjects: Array.isArray(snapshot.subjects) ? (snapshot.subjects as Subject[]) : [],
        timetableSlots: Array.isArray(snapshot.timetableSlots)
          ? (snapshot.timetableSlots as TimetableSlot[])
          : [],
        academicEvents: Array.isArray(snapshot.academicEvents)
          ? (snapshot.academicEvents as AcademicEvent[])
          : [],
        attendanceRecords: Array.isArray(snapshot.attendanceRecords)
          ? (snapshot.attendanceRecords as AttendanceRecord[])
          : [],
        plannedAbsences: Array.isArray(snapshot.plannedAbsences)
          ? (snapshot.plannedAbsences as PlannedAbsence[])
          : [],
        profile: isPlainObject(snapshot.profile)
          ? {
              name: typeof snapshot.profile.name === 'string' ? snapshot.profile.name.slice(0, 120) : '',
              workingDays: Array.isArray(snapshot.profile.workingDays)
                ? snapshot.profile.workingDays.map(Number)
                : [1, 2, 3, 4, 5],
              defaultMinAttendance: Number(snapshot.profile.defaultMinAttendance) || 75,
              semesterStartDate: String(snapshot.profile.semesterStartDate || ''),
              semesterEndDate: String(snapshot.profile.semesterEndDate || ''),
            }
          : null,
      }
    : await repo.getUserWorkspace(req.dbUser!.id);

  const engineInput: EngineInput = {
    subjects: workspace.subjects,
    timetableSlots: workspace.timetableSlots,
    academicEvents: workspace.academicEvents,
    attendanceRecords: workspace.attendanceRecords,
    plannedAbsences: workspace.plannedAbsences,
    workingDays: workspace.profile?.workingDays || [1, 2, 3, 4, 5],
    defaultMinAttendance: workspace.profile?.defaultMinAttendance || 75,
    semesterStartDate: workspace.profile?.semesterStartDate || '',
    semesterEndDate: workspace.profile?.semesterEndDate || '',
    referenceDate,
  };

  const forecasts = computeSubjectForecasts(engineInput);
  const overall = computeOverallSummary(forecasts, engineInput.defaultMinAttendance);
  const todayClasses = getEffectiveSessionsForDate(referenceDate, engineInput).map((s) => ({
    subject: s.subjectName,
    code: s.subjectCode,
    startTime: s.startTime,
    endTime: s.endTime,
    room: s.room,
    sessionType: s.sessionType,
    status: s.status,
  }));

  return {
    student_name: (workspace.profile?.name || req.dbUser?.name || 'Student').slice(0, 80),
    today_date: referenceDate,
    default_min_attendance: engineInput.defaultMinAttendance,
    overall_percentage: overall.overallPercentage,
    total_attended: overall.totalAttended,
    total_conducted: overall.totalConducted,
    total_missed: overall.totalMissed,
    subjects: forecasts.slice(0, 25).map((f) => ({
      name: f.subject.name,
      code: f.subject.code,
      credits: f.subject.credits ?? 3,
      attended: f.attended,
      conducted: f.conducted,
      percentage: f.currentPercentage !== null ? Number(f.currentPercentage.toFixed(1)) : null,
      required: f.requiredPercentage,
      status: f.status,
      safe_skips_now: f.safeConsecutiveSkipsNow,
      safe_skips_semester: f.maxAdditionalMissableSemester,
      classes_needed_to_recover: f.classesNeededToRecover,
    })),
    today_classes: todayClasses.slice(0, 15),
  };
}

const ALLOWED_VOICE_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/mpeg',
  'audio/x-m4a',
  'audio/aac',
]);

apiRouter.post('/voice/ask', aiParseRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const b = isPlainObject(req.body) ? req.body : {};
    const question = typeof b.question === 'string' ? b.question.trim() : '';
    const rawAudio = typeof b.audioBase64 === 'string' ? b.audioBase64.trim() : '';
    const rawMime =
      typeof b.audioMimeType === 'string'
        ? b.audioMimeType.split(';')[0].trim().toLowerCase()
        : '';

    const hasAudio = rawAudio.length > 0;
    if (!question && !hasAudio) {
      return res.status(400).json({ error: 'Please speak or type a question.' });
    }
    if (question.length > 600) {
      return res.status(400).json({ error: 'Question must be 600 characters or fewer.' });
    }
    if (hasAudio) {
      if (rawAudio.length > 4_000_000) {
        return res.status(400).json({ error: 'Audio clip is too long. Please keep questions under 30 seconds.' });
      }
      if (!ALLOWED_VOICE_AUDIO_MIMES.has(rawMime)) {
        return res.status(400).json({ error: 'Unsupported audio format. Please try again or type your question.' });
      }
    }

    const history = Array.isArray(b.history)
      ? b.history
          .slice(-8)
          .filter(
            (h): h is { role: 'user' | 'assistant'; text: string } =>
              isPlainObject(h) &&
              (h.role === 'user' || h.role === 'assistant') &&
              typeof h.text === 'string'
          )
          .map((h) => ({ role: h.role, text: h.text.slice(0, 500) }))
      : [];

    const context = await buildVoiceAttendanceContext(req, b);
    const result = await answerVoiceAssistantQuestion({
      question,
      audioBase64: hasAudio ? rawAudio : undefined,
      audioMimeType: hasAudio ? rawMime : undefined,
      history,
      context,
    });
    return res.json(result);
  } catch (error: unknown) {
    if (error instanceof GeminiServiceError) {
      return res.status(safeErrorStatus(error.statusCode)).json({ error: error.message });
    }
    console.error('Built-in voice ask error:', error);
    return res.status(500).json({ error: 'Unable to answer right now. Please try again.' });
  }
});

apiRouter.get('/voice/status', (_req: AuthRequest, res: Response) => {
  res.json(getVoqalizeConfigStatus());
});

apiRouter.post('/voice/start', aiParseRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const status = getVoqalizeConfigStatus();
    if (!status.configured) {
      return res.status(503).json({
        error: `Voqalize is not configured yet. Add ${status.missing.join(' and ')} to your server environment secrets.`,
        code: 'voqalize_not_configured',
        missing: status.missing,
      });
    }

    const agentId = process.env.VOQALIZE_AGENT_ID!.trim();
    const agentSecret = process.env.VOQALIZE_AGENT_SECRET!.trim();
    if (agentSecret.startsWith('pk_')) {
      return res.status(503).json({
        error: 'VOQALIZE_AGENT_SECRET must be a server-side secret key (starts with sk_), not a publishable pk_ key.',
        code: 'voqalize_wrong_key_type',
      });
    }
    const b = isPlainObject(req.body) ? req.body : {};
    const voiceCtx = await buildVoiceAttendanceContext(req, b);
    const initContext = {
      user_id: String(req.user?.uid || req.dbUser?.id || 'student'),
      ...voiceCtx,
    };

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(VOQALIZE_SESSIONS_CONNECT_URL, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${agentSecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          agent_id: agentId,
          config: {
            record: false,
          },
          init: initContext,
        }),
      });
    } finally {
      clearTimeout(timeoutId);
    }

    const rawText = await upstream.text();
    if (!upstream.ok) {
      return res
        .status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502)
        .json({ error: mapVoqalizeErrorMessage(upstream.status, rawText) });
    }

    let connectParams: Record<string, unknown>;
    try {
      connectParams = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return res.status(502).json({ error: 'Voqalize returned an unexpected non-JSON response. Please try again.' });
    }
    return res.json(connectParams);
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') {
      return res.status(504).json({ error: 'Timed out connecting to Voqalize. Please try again.' });
    }
    console.error('Voqalize session start error:', error);
    return res.status(500).json({ error: 'Failed to start Voqalize voice session.' });
  }
});


