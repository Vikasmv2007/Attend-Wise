import { Router, Response } from 'express';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';
import * as repo from '../db/repository.ts';
import {
  GeminiServiceError,
  parseAbsencePlanText,
  parseAcademicCalendarDocument,
  parseTimetableDocument,
} from '../lib/gemini.ts';

export const apiRouter = Router();

apiRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

apiRouter.use(requireAuth);

function parseId(raw: string | string[]): number | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function isISODate(val: unknown): val is string {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val);
}

function isTimeStr(val: unknown): val is string {
  return typeof val === 'string' && /^\d{2}:\d{2}$/.test(val);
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
    const msg = error instanceof Error ? error.message : 'Failed to load workspace';
    res.status(500).json({ error: msg });
  }
});

apiRouter.put('/profile', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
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
      updates.workingDays = b.workingDays
        .map(Number)
        .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6);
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
    if (b.notificationPrefs && typeof b.notificationPrefs === 'object') {
      updates.notificationPrefs = b.notificationPrefs;
    }
    if (b.locationSettings && typeof b.locationSettings === 'object') {
      updates.locationSettings = b.locationSettings;
    }

    const updated = await repo.updateUserProfile(req.dbUser!.id, updates);
    res.json(updated);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to update profile';
    res.status(500).json({ error: msg });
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
          ? p.workingDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)
          : [1, 2, 3, 4, 5],
        semesterStartDate: isISODate(p.semesterStartDate) ? p.semesterStartDate : '',
        semesterEndDate: isISODate(p.semesterEndDate) ? p.semesterEndDate : '',
      },
      subjects: b.subjects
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
            color: String(s.color || '#2563EB'),
            minAttendance: hasMin ? Math.min(100, Math.max(0, parsedMin)) : null,
            conductedOffset,
            attendedOffset,
          };
        }),
      timetableSlots: (Array.isArray(b.timetableSlots) ? b.timetableSlots : [])
        .filter((sl: Record<string, unknown>) => String(sl?.subjectName || '').trim().length > 0)
        .map((sl: Record<string, unknown>) => {
          const dow = Number(sl.dayOfWeek);
          return {
            subjectName: String(sl.subjectName || '').trim(),
            dayOfWeek: Number.isInteger(dow) ? Math.min(6, Math.max(0, dow)) : 1,
            startTime: isTimeStr(sl.startTime) ? sl.startTime : '09:00',
            endTime: isTimeStr(sl.endTime) ? sl.endTime : '10:00',
            room: String(sl.room || '').slice(0, 60),
            sessionType: String(sl.sessionType || 'lecture'),
          };
        }),
      academicEvents: (Array.isArray(b.academicEvents) ? b.academicEvents : [])
        .filter((ev: Record<string, unknown>) => isISODate(ev.startDate))
        .map((ev: Record<string, unknown>) => {
          const startDate = String(ev.startDate);
          const subDow = Number(ev.substituteDayOfWeek);
          return {
            title: String(ev.title || 'Event').slice(0, 140),
            eventType: String(ev.eventType || 'college_holiday'),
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
    const msg = error instanceof Error ? error.message : 'Failed to complete onboarding';
    res.status(500).json({ error: msg });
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
      color: String(b.color || '#2563EB'),
      minAttendance: hasMin ? Math.min(100, Math.max(0, parsedMin)) : null,
      conductedOffset,
      attendedOffset,
    });
    res.status(201).json(created);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to create subject';
    res.status(500).json({ error: msg });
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
    if (typeof b.color === 'string') updates.color = b.color;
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
    const msg = error instanceof Error ? error.message : 'Failed to update subject';
    res.status(500).json({ error: msg });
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
    const msg = error instanceof Error ? error.message : 'Failed to delete subject';
    res.status(500).json({ error: msg });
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

    const created = await repo.createTimetableSlot(req.dbUser!.id, {
      subjectId,
      dayOfWeek,
      startTime: b.startTime,
      endTime: b.endTime,
      room: String(b.room || '').slice(0, 60),
      sessionType: String(b.sessionType || 'lecture'),
    });
    if (!created) return res.status(404).json({ error: 'Subject not found' });
    res.status(201).json(created);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to add timetable slot';
    res.status(500).json({ error: msg });
  }
});

apiRouter.put('/timetable/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid timetable slot id' });

    const b = req.body || {};
    const updates: Record<string, unknown> = {};
    if (Number.isInteger(b.subjectId)) updates.subjectId = b.subjectId;
    if (Number.isInteger(b.dayOfWeek) && b.dayOfWeek >= 0 && b.dayOfWeek <= 6) {
      updates.dayOfWeek = b.dayOfWeek;
    }
    if (isTimeStr(b.startTime)) updates.startTime = b.startTime;
    if (isTimeStr(b.endTime)) updates.endTime = b.endTime;
    if (typeof b.room === 'string') updates.room = b.room.slice(0, 60);
    if (typeof b.sessionType === 'string') updates.sessionType = b.sessionType;

    const updated = await repo.updateTimetableSlot(req.dbUser!.id, id, updates);
    if (!updated) return res.status(404).json({ error: 'Timetable slot not found' });
    res.json(updated);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to update timetable slot';
    res.status(500).json({ error: msg });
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
    const msg = error instanceof Error ? error.message : 'Failed to delete timetable slot';
    res.status(500).json({ error: msg });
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
      eventType: String(b.eventType || 'college_holiday'),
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
    const msg = error instanceof Error ? error.message : 'Failed to create academic event';
    res.status(500).json({ error: msg });
  }
});

apiRouter.post('/calendar-events/batch', async (req: AuthRequest, res: Response) => {
  try {
    const rawEvents = Array.isArray(req.body?.events) ? req.body.events : [];
    const createdList = [];
    for (const b of rawEvents) {
      if (!b || typeof b.title !== 'string' || !b.title.trim() || !isISODate(b.startDate)) {
        continue;
      }
      const endDate = isISODate(b.endDate) && b.endDate >= b.startDate ? b.endDate : b.startDate;
      const subDow = Number(b.substituteDayOfWeek);
      const created = await repo.createAcademicEvent(req.dbUser!.id, {
        title: b.title.trim().slice(0, 140),
        eventType: String(b.eventType || 'college_holiday'),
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
    const msg = error instanceof Error ? error.message : 'Failed to import academic events';
    res.status(500).json({ error: msg });
  }
});

apiRouter.put('/calendar-events/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid event id' });
    const b = req.body || {};
    const updates: Record<string, unknown> = {};
    if (typeof b.title === 'string' && b.title.trim()) updates.title = b.title.trim().slice(0, 140);
    if (typeof b.eventType === 'string') updates.eventType = b.eventType;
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
    const msg = error instanceof Error ? error.message : 'Failed to update academic event';
    res.status(500).json({ error: msg });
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
    const msg = error instanceof Error ? error.message : 'Failed to delete academic event';
    res.status(500).json({ error: msg });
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

    const recordId =
      typeof b.recordId === 'number' && Number.isInteger(b.recordId) && b.recordId > 0
        ? b.recordId
        : null;

    const saved = await repo.upsertAttendanceRecord(req.dbUser!.id, {
      recordId,
      subjectId,
      slotId: b.slotId ? Number(b.slotId) : null,
      date: b.date,
      startTime: isTimeStr(b.startTime) ? b.startTime : '09:00',
      endTime: isTimeStr(b.endTime) ? b.endTime : '10:00',
      status: b.status,
      verificationMethod: String(b.verificationMethod || 'manual'),
      notes: String(b.notes || '').slice(0, 300),
    });
    if (!saved) return res.status(404).json({ error: 'Subject not found' });
    res.json(saved);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to save attendance';
    res.status(500).json({ error: msg });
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
    const msg = error instanceof Error ? error.message : 'Failed to delete attendance record';
    res.status(500).json({ error: msg });
  }
});

apiRouter.post('/planned-absences', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    if (!isISODate(b.date)) {
      return res.status(400).json({ error: 'Valid date (YYYY-MM-DD) is required' });
    }
    const created = await repo.createPlannedAbsence(req.dbUser!.id, {
      date: b.date,
      subjectId: b.subjectId ? Number(b.subjectId) : null,
      slotId: b.slotId ? Number(b.slotId) : null,
      reason: String(b.reason || '').slice(0, 240),
      status: 'active',
    });
    if (!created) return res.status(404).json({ error: 'Subject not found' });
    res.status(201).json(created);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to save planned absence';
    res.status(500).json({ error: msg });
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
      const created = await repo.createPlannedAbsence(req.dbUser!.id, {
        date: item.date,
        subjectId: item.subjectId ? Number(item.subjectId) : null,
        slotId: item.slotId ? Number(item.slotId) : null,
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
    const msg = error instanceof Error ? error.message : 'Failed to save planned absences';
    res.status(500).json({ error: msg });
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
    const msg = error instanceof Error ? error.message : 'Failed to update planned absence';
    res.status(500).json({ error: msg });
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
    const msg = error instanceof Error ? error.message : 'Failed to delete planned absence';
    res.status(500).json({ error: msg });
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
      category: String(b.category || 'coding'),
      date: b.date,
      startTime: isTimeStr(b.startTime) ? b.startTime : '16:00',
      endTime: isTimeStr(b.endTime) ? b.endTime : '17:30',
      completed: Boolean(b.completed),
      priority: String(b.priority || 'medium'),
      notes: String(b.notes || '').slice(0, 400),
    });
    res.status(201).json(created);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to create productivity event';
    res.status(500).json({ error: msg });
  }
});

apiRouter.put('/productivity/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid productivity event id' });
    const b = req.body || {};
    const updates: Record<string, unknown> = {};
    if (typeof b.title === 'string' && b.title.trim()) updates.title = b.title.trim().slice(0, 140);
    if (typeof b.category === 'string') updates.category = b.category;
    if (isISODate(b.date)) updates.date = b.date;
    if (isTimeStr(b.startTime)) updates.startTime = b.startTime;
    if (isTimeStr(b.endTime)) updates.endTime = b.endTime;
    if (typeof b.completed === 'boolean') updates.completed = b.completed;
    if (typeof b.priority === 'string') updates.priority = b.priority;
    if (typeof b.notes === 'string') updates.notes = b.notes.slice(0, 400);

    const updated = await repo.updateProductivityEvent(req.dbUser!.id, id, updates);
    if (!updated) return res.status(404).json({ error: 'Productivity event not found' });
    res.json(updated);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to update productivity event';
    res.status(500).json({ error: msg });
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
    const msg = error instanceof Error ? error.message : 'Failed to delete productivity event';
    res.status(500).json({ error: msg });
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
    const msg = error instanceof Error ? error.message : 'Failed to create semester archive';
    res.status(500).json({ error: msg });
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
    const msg = error instanceof Error ? error.message : 'Failed to export backup';
    res.status(500).json({ error: msg });
  }
});

apiRouter.post('/restore', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    if (!b || typeof b !== 'object' || !Array.isArray(b.subjects)) {
      return res.status(400).json({ error: 'Invalid backup JSON file' });
    }
    await repo.restoreUserBackup(req.dbUser!.id, b);
    const workspace = await repo.getUserWorkspace(req.dbUser!.id);
    res.json(workspace);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to restore backup';
    res.status(500).json({ error: msg });
  }
});

apiRouter.post('/parse-timetable', async (req: AuthRequest, res: Response) => {
  try {
    const { data, mimeType, filename, textContent } = req.body || {};
    const hasFile = typeof data === 'string' && data.length > 0;
    const hasText = typeof textContent === 'string' && textContent.trim().length > 0;
    if (!hasFile && !hasText) {
      return res.status(400).json({ error: 'Please upload a file or paste timetable text.' });
    }
    const parsed = await parseTimetableDocument({
      base64Data: hasFile ? data : undefined,
      mimeType: typeof mimeType === 'string' ? mimeType : '',
      filename: String(filename || 'timetable'),
      textContent: hasText ? textContent : undefined,
    });
    res.json(parsed);
  } catch (error: unknown) {
    if (error instanceof GeminiServiceError) {
      return res.status(safeErrorStatus(error.statusCode)).json({ error: error.message });
    }
    console.error('Timetable extraction error:', error);
    const msg =
      error instanceof Error ? error.message : 'Failed to extract timetable from uploaded file';
    res.status(500).json({ error: msg });
  }
});

apiRouter.post('/parse-calendar', async (req: AuthRequest, res: Response) => {
  try {
    const { data, mimeType, filename, textContent } = req.body || {};
    const hasFile = typeof data === 'string' && data.length > 0;
    const hasText = typeof textContent === 'string' && textContent.trim().length > 0;
    if (!hasFile && !hasText) {
      return res.status(400).json({ error: 'Please upload a file or paste academic calendar text.' });
    }
    const entries = await parseAcademicCalendarDocument({
      base64Data: hasFile ? data : undefined,
      mimeType: typeof mimeType === 'string' ? mimeType : '',
      filename: String(filename || 'calendar'),
      textContent: hasText ? textContent : undefined,
    });
    res.json({ entries });
  } catch (error: unknown) {
    if (error instanceof GeminiServiceError) {
      return res.status(safeErrorStatus(error.statusCode)).json({ error: error.message });
    }
    console.error('Calendar extraction error:', error);
    const msg =
      error instanceof Error ? error.message : 'Failed to extract academic calendar from uploaded file';
    res.status(500).json({ error: msg });
  }
});

apiRouter.post('/parse-absence-plan', async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    const promptText = typeof b.text === 'string' ? b.text.trim() : '';
    if (!promptText) {
      return res.status(400).json({ error: 'Please type your absence plan or leave dates.' });
    }
    if (promptText.length > 1500) {
      return res.status(400).json({ error: 'Typed absence description must be 1500 characters or fewer.' });
    }

    const workspace = await repo.getUserWorkspace(req.dbUser!.id);
    const referenceDate = isISODate(b.referenceDate)
      ? b.referenceDate
      : new Date().toISOString().slice(0, 10);

    const parsed = await parseAbsencePlanText({
      promptText,
      referenceDate,
      semesterStartDate: workspace.profile?.semesterStartDate || '',
      semesterEndDate: workspace.profile?.semesterEndDate || '',
      workingDays: workspace.profile?.workingDays || [1, 2, 3, 4, 5],
      subjects: workspace.subjects.map((s) => ({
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
    const msg =
      error instanceof Error ? error.message : 'Failed to parse typed absence plan';
    res.status(500).json({ error: msg });
  }
});

