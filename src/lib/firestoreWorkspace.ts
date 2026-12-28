import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase.ts';
import {
  AcademicEvent,
  AttendanceRecord,
  DEFAULT_LOCATION_SETTINGS,
  DEFAULT_NOTIFICATION_PREFS,
  LocationSettings,
  NotificationPreferences,
  PlannedAbsence,
  ProductivityEvent,
  SemesterArchive,
  Subject,
  TimetableSlot,
  UserProfile,
} from '../types/attendwise.ts';

export interface FirestoreWorkspaceData {
  profile: UserProfile;
  subjects: Subject[];
  timetableSlots: TimetableSlot[];
  academicEvents: AcademicEvent[];
  attendanceRecords: AttendanceRecord[];
  plannedAbsences: PlannedAbsence[];
  productivityEvents: ProductivityEvent[];
  semesterArchives: SemesterArchive[];
}

const QUERY_LIMIT = 2000;
let lastGeneratedId = 0;

export function nextPositiveIntId(): number {
  const candidate = Date.now() * 100 + Math.floor(Math.random() * 90);
  lastGeneratedId = Math.max(candidate, lastGeneratedId + 1);
  return lastGeneratedId;
}

function clampString(val: unknown, maxLen: number, fallback = ''): string {
  const str = typeof val === 'string' ? val.trim() : fallback;
  return str.slice(0, maxLen);
}

function normalizeHHMM(val: unknown, fallback = '09:00'): string {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    const match = trimmed.match(/^(\d{1,2}):(\d{2})/);
    if (match) {
      const hh = Math.min(23, Math.max(0, Number(match[1])));
      const mm = Math.min(59, Math.max(0, Number(match[2])));
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }
  }
  return fallback;
}

function formatLocalISODate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeDayOfWeek(val: unknown, fallback: number = 1): number {
  if (val === null || val === undefined || val === '') return fallback;
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(6, Math.max(0, Math.round(num)));
}

function normalizeOptionalDayOfWeek(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (!Number.isInteger(num) || num < 0 || num > 6) return null;
  return num;
}

function normalizeISODate(val: unknown, fallback?: string): string {
  if (typeof val === 'string') {
    const trimmed = val.trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
  }
  if (fallback && /^\d{4}-\d{2}-\d{2}$/.test(fallback)) {
    return fallback;
  }
  return formatLocalISODate();
}

function normalizeWorkingDays(days: unknown): number[] {
  if (!Array.isArray(days)) return [1, 2, 3, 4, 5];
  const valid = Array.from(
    new Set(
      days
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    )
  ).sort((a, b) => a - b);
  return valid.slice(0, 7);
}

function normalizeTimestampToISO(val: unknown): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val) return val;
  return new Date().toISOString();
}

function userDocRef(uid: string) {
  return doc(db, 'users', uid);
}

function subColRef(uid: string, sub: string) {
  return collection(db, 'users', uid, sub);
}

function buildDefaultProfile(uid: string, email: string, name: string): UserProfile {
  return {
    id: 1,
    uid,
    email: clampString(email, 254),
    name: clampString(name, 120) || 'Student',
    collegeName: '',
    department: '',
    semester: '',
    section: '',
    defaultMinAttendance: 75,
    workingDays: [1, 2, 3, 4, 5],
    semesterStartDate: '',
    semesterEndDate: '',
    onboardingCompleted: false,
    notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS },
    locationSettings: { ...DEFAULT_LOCATION_SETTINGS },
  };
}

function sanitizeNotificationPrefs(input?: Partial<NotificationPreferences>): NotificationPreferences {
  const merged = { ...DEFAULT_NOTIFICATION_PREFS, ...(input || {}) };
  const reminderChannel =
    merged.reminderChannel === 'sms' ||
    merged.reminderChannel === 'whatsapp' ||
    merged.reminderChannel === 'both'
      ? merged.reminderChannel
      : 'both';
  return {
    upcomingReminders: Boolean(merged.upcomingReminders),
    attendanceConfirmation: Boolean(merged.attendanceConfirmation),
    thresholdAlerts: Boolean(merged.thresholdAlerts),
    plannedAbsenceWarnings: Boolean(merged.plannedAbsenceWarnings),
    holidayAlerts: Boolean(merged.holidayAlerts),
    examReminders: Boolean(merged.examReminders),
    reminderMinutesBefore: Number.isFinite(Number(merged.reminderMinutesBefore))
      ? Math.min(120, Math.max(5, Math.round(Number(merged.reminderMinutesBefore))))
      : 15,
    phoneNumber: clampString(merged.phoneNumber, 32),
    phoneRemindersEnabled: Boolean(merged.phoneRemindersEnabled),
    reminderChannel,
  };
}

function sanitizeLocationSettings(input?: Partial<LocationSettings>): LocationSettings {
  const merged = { ...DEFAULT_LOCATION_SETTINGS, ...(input || {}) };
  const rawLat = merged.lat as unknown;
  const rawLng = merged.lng as unknown;
  const parsedLat =
    rawLat !== null && rawLat !== undefined && rawLat !== '' && Number.isFinite(Number(rawLat))
      ? Math.min(90, Math.max(-90, Number(rawLat)))
      : null;
  const parsedLng =
    rawLng !== null && rawLng !== undefined && rawLng !== '' && Number.isFinite(Number(rawLng))
      ? Math.min(180, Math.max(-180, Number(rawLng)))
      : null;
  return {
    enabled: Boolean(merged.enabled),
    collegeName: clampString(merged.collegeName, 160),
    lat: parsedLat,
    lng: parsedLng,
    radiusMeters: Number.isFinite(Number(merged.radiusMeters))
      ? Math.min(5000, Math.max(50, Math.round(Number(merged.radiusMeters))))
      : 250,
    askOnlyDuringClass:
      merged.askOnlyDuringClass === undefined ? true : Boolean(merged.askOnlyDuringClass),
  };
}

async function ensureParentUserDoc(
  uid: string,
  email: string,
  displayName: string
): Promise<UserProfile> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(userDocRef(uid));
    if (snap.exists()) {
      const data = snap.data();
      return {
        id: 1,
        uid: String(data.uid || uid),
        email: clampString(data.email, 254) || email,
        name: clampString(data.name, 120) || displayName || 'Student',
        collegeName: clampString(data.collegeName, 180),
        department: clampString(data.department, 120),
        semester: clampString(data.semester, 60),
        section: clampString(data.section, 40),
        defaultMinAttendance:
          Number.isFinite(Number(data.defaultMinAttendance)) && Number(data.defaultMinAttendance) >= 1
            ? Math.min(100, Number(data.defaultMinAttendance))
            : 75,
        workingDays: normalizeWorkingDays(data.workingDays),
        semesterStartDate: clampString(data.semesterStartDate, 10),
        semesterEndDate: clampString(data.semesterEndDate, 10),
        onboardingCompleted: Boolean(data.onboardingCompleted),
        notificationPrefs: sanitizeNotificationPrefs(data.notificationPrefs),
        locationSettings: sanitizeLocationSettings(data.locationSettings),
      };
    }

    const defaults = buildDefaultProfile(uid, email, displayName);
    await setDoc(userDocRef(uid), {
      uid: defaults.uid,
      email: defaults.email,
      name: defaults.name,
      collegeName: defaults.collegeName,
      department: defaults.department,
      semester: defaults.semester,
      section: defaults.section,
      defaultMinAttendance: defaults.defaultMinAttendance,
      workingDays: defaults.workingDays,
      semesterStartDate: defaults.semesterStartDate,
      semesterEndDate: defaults.semesterEndDate,
      onboardingCompleted: defaults.onboardingCompleted,
      notificationPrefs: defaults.notificationPrefs,
      locationSettings: defaults.locationSettings,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return defaults;
  } catch (err) {
    return handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function listSubcollection<T>(uid: string, subName: string): Promise<T[]> {
  const path = `users/${uid}/${subName}`;
  try {
    const q = query(
      subColRef(uid, subName),
      where('userId', '==', uid),
      limit(QUERY_LIMIT)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as T);
  } catch (err) {
    return handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function bootstrapFirestoreWorkspace(
  uid: string,
  email: string,
  displayName: string
): Promise<FirestoreWorkspaceData> {
  const profile = await ensureParentUserDoc(uid, email, displayName);

  const [
    rawSubjects,
    rawSlots,
    rawEvents,
    rawRecords,
    rawAbsences,
    rawProductivity,
    rawArchives,
  ] = await Promise.all([
    listSubcollection<Subject & { createdAt?: unknown }>(uid, 'subjects'),
    listSubcollection<TimetableSlot & { createdAt?: unknown }>(uid, 'timetableSlots'),
    listSubcollection<AcademicEvent & { createdAt?: unknown }>(uid, 'academicEvents'),
    listSubcollection<AttendanceRecord & { updatedAt?: unknown }>(uid, 'attendanceRecords'),
    listSubcollection<PlannedAbsence & { createdAt?: unknown }>(uid, 'plannedAbsences'),
    listSubcollection<ProductivityEvent & { createdAt?: unknown }>(uid, 'productivityEvents'),
    listSubcollection<
      Omit<SemesterArchive, 'createdAt'> & { createdAt?: unknown }
    >(uid, 'semesterArchives'),
  ]);

  const subjects: Subject[] = rawSubjects
    .map((s) => ({
      id: Number(s.id),
      name: s.name,
      code: s.code || '',
      instructor: s.instructor || '',
      color: s.color || '#0E29DE',
      credits: Number(s.credits) || 3,
      minAttendance: s.minAttendance ?? null,
      conductedOffset: Number(s.conductedOffset) || 0,
      attendedOffset: Number(s.attendedOffset) || 0,
    }))
    .sort((a, b) => a.id - b.id);

  const timetableSlots: TimetableSlot[] = rawSlots
    .map((sl) => ({
      id: Number(sl.id),
      subjectId: Number(sl.subjectId),
      dayOfWeek: Number(sl.dayOfWeek),
      startTime: sl.startTime,
      endTime: sl.endTime,
      room: sl.room || '',
      sessionType: sl.sessionType || 'lecture',
    }))
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime));

  const academicEvents: AcademicEvent[] = rawEvents
    .map((ev) => ({
      id: Number(ev.id),
      title: ev.title,
      eventType: ev.eventType,
      startDate: ev.startDate,
      endDate: ev.endDate,
      affectsAttendance: Boolean(ev.affectsAttendance),
      substituteDayOfWeek:
        ev.substituteDayOfWeek !== null && ev.substituteDayOfWeek !== undefined
          ? Number(ev.substituteDayOfWeek)
          : null,
      description: ev.description || '',
    }))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));

  const attendanceRecords: AttendanceRecord[] = rawRecords
    .map((r) => ({
      id: Number(r.id),
      subjectId: Number(r.subjectId),
      slotId: r.slotId !== null && r.slotId !== undefined ? Number(r.slotId) : null,
      date: r.date,
      startTime: r.startTime,
      endTime: r.endTime,
      status: r.status,
      verificationMethod: r.verificationMethod || 'manual',
      notes: r.notes || '',
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);

  const plannedAbsences: PlannedAbsence[] = rawAbsences
    .map((a) => ({
      id: Number(a.id),
      date: a.date,
      subjectId: a.subjectId !== null && a.subjectId !== undefined ? Number(a.subjectId) : null,
      slotId: a.slotId !== null && a.slotId !== undefined ? Number(a.slotId) : null,
      reason: a.reason || '',
      status: a.status || 'active',
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const productivityEvents: ProductivityEvent[] = rawProductivity
    .map((p) => ({
      id: Number(p.id),
      title: p.title,
      category: p.category || 'coding',
      date: p.date,
      startTime: p.startTime,
      endTime: p.endTime,
      completed: Boolean(p.completed),
      priority: p.priority || 'medium',
      notes: p.notes || '',
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));

  const semesterArchives: SemesterArchive[] = rawArchives
    .map((arch) => ({
      id: Number(arch.id),
      semesterName: arch.semesterName,
      collegeName: arch.collegeName || '',
      startDate: arch.startDate || '',
      endDate: arch.endDate || '',
      overallPercentage: Number(arch.overallPercentage) || 0,
      snapshot: arch.snapshot || {},
      createdAt: normalizeTimestampToISO(arch.createdAt),
    }))
    .sort((a, b) => b.id - a.id);

  return {
    profile,
    subjects,
    timetableSlots,
    academicEvents,
    attendanceRecords,
    plannedAbsences,
    productivityEvents,
    semesterArchives,
  };
}

export async function updateFirestoreProfile(
  uid: string,
  email: string,
  displayName: string,
  patch: Partial<UserProfile>
): Promise<void> {
  await ensureParentUserDoc(uid, email, displayName);
  const path = `users/${uid}`;
  const updateFields: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (patch.name !== undefined) updateFields.name = clampString(patch.name, 120) || 'Student';
  if (patch.email !== undefined) updateFields.email = clampString(patch.email, 254);
  if (patch.collegeName !== undefined) updateFields.collegeName = clampString(patch.collegeName, 180);
  if (patch.department !== undefined) updateFields.department = clampString(patch.department, 120);
  if (patch.semester !== undefined) updateFields.semester = clampString(patch.semester, 60);
  if (patch.section !== undefined) updateFields.section = clampString(patch.section, 40);
  if (patch.defaultMinAttendance !== undefined) {
    const val = Number(patch.defaultMinAttendance);
    updateFields.defaultMinAttendance = Number.isFinite(val)
      ? Math.min(100, Math.max(1, val))
      : 75;
  }
  if (patch.workingDays !== undefined) {
    updateFields.workingDays = normalizeWorkingDays(patch.workingDays);
  }
  if (patch.semesterStartDate !== undefined) {
    updateFields.semesterStartDate = clampString(patch.semesterStartDate, 10);
  }
  if (patch.semesterEndDate !== undefined) {
    updateFields.semesterEndDate = clampString(patch.semesterEndDate, 10);
  }
  if (patch.onboardingCompleted !== undefined) {
    updateFields.onboardingCompleted = Boolean(patch.onboardingCompleted);
  }
  if (patch.notificationPrefs !== undefined) {
    updateFields.notificationPrefs = sanitizeNotificationPrefs(patch.notificationPrefs);
  }
  if (patch.locationSettings !== undefined) {
    updateFields.locationSettings = sanitizeLocationSettings(patch.locationSettings);
  }

  try {
    await updateDoc(userDocRef(uid), updateFields);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

async function commitBatchedOps(
  ops: Array<(batch: ReturnType<typeof writeBatch>) => void>,
  path: string
) {
  const CHUNK_SIZE = 420;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    const slice = ops.slice(i, i + CHUNK_SIZE);
    for (const apply of slice) {
      apply(batch);
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }
}

async function deleteAllInSubcollection(uid: string, subName: string) {
  const q = query(
    subColRef(uid, subName),
    where('userId', '==', uid),
    limit(QUERY_LIMIT)
  );
  let snap;
  try {
    snap = await getDocs(q);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `users/${uid}/${subName}`);
  }
  if (snap.empty) return;
  const ops = snap.docs.map((d) => (batch: ReturnType<typeof writeBatch>) => {
    batch.delete(d.ref);
  });
  await commitBatchedOps(ops, `users/${uid}/${subName}`);
}

export async function completeFirestoreOnboarding(
  uid: string,
  email: string,
  displayName: string,
  payload: {
    profile: {
      name: string;
      collegeName: string;
      department: string;
      semester: string;
      section: string;
      defaultMinAttendance: number;
      workingDays: number[];
      semesterStartDate: string;
      semesterEndDate: string;
    };
    subjects: Array<{
      name: string;
      code: string;
      instructor: string;
      color: string;
      credits: number;
      minAttendance: number | null;
      conductedOffset: number;
      attendedOffset: number;
    }>;
    timetableSlots: Array<{
      subjectName: string;
      dayOfWeek: number;
      startTime: string;
      endTime: string;
      room: string;
      sessionType: string;
    }>;
    academicEvents: Array<{
      title: string;
      eventType: string;
      startDate: string;
      endDate: string;
      affectsAttendance: boolean;
      substituteDayOfWeek: number | null;
      description: string;
    }>;
  }
): Promise<void> {
  await updateFirestoreProfile(uid, email, displayName, {
    ...payload.profile,
    onboardingCompleted: true,
  });

  const [existingSubjects, existingSlots] = await Promise.all([
    listSubcollection<Subject>(uid, 'subjects'),
    listSubcollection<TimetableSlot>(uid, 'timetableSlots'),
  ]);

  // Build lookup tables to preserve IDs across setup re-imports so attendanceRecords & plannedAbsences stay linked
  const usedSubjectIds = new Set<number>();
  const findPreservedSubjectId = (name: string, code: string): number | null => {
    const cleanCode = code.trim().toLowerCase();
    const cleanName = name.trim().toLowerCase();
    if (cleanCode) {
      const byCode = existingSubjects.find(
        (s) => !usedSubjectIds.has(Number(s.id)) && (s.code || '').trim().toLowerCase() === cleanCode
      );
      if (byCode) {
        usedSubjectIds.add(Number(byCode.id));
        return Number(byCode.id);
      }
    }
    const byName = existingSubjects.find(
      (s) => !usedSubjectIds.has(Number(s.id)) && (s.name || '').trim().toLowerCase() === cleanName
    );
    if (byName) {
      usedSubjectIds.add(Number(byName.id));
      return Number(byName.id);
    }
    return null;
  };

  const usedSlotIds = new Set<number>();
  const findPreservedSlotId = (
    subjectId: number,
    dayOfWeek: number,
    startTime: string,
    endTime: string
  ): number | null => {
    const match = existingSlots.find(
      (sl) =>
        !usedSlotIds.has(Number(sl.id)) &&
        Number(sl.subjectId) === subjectId &&
        Number(sl.dayOfWeek) === dayOfWeek &&
        sl.startTime === startTime &&
        sl.endTime === endTime
    );
    if (match) {
      usedSlotIds.add(Number(match.id));
      return Number(match.id);
    }
    return null;
  };

  // Replace existing setup collections cleanly
  await Promise.all([
    deleteAllInSubcollection(uid, 'timetableSlots'),
    deleteAllInSubcollection(uid, 'subjects'),
    deleteAllInSubcollection(uid, 'academicEvents'),
  ]);

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  const subjectIdByName = new Map<string, number>();

  for (const s of payload.subjects) {
    const cleanName = clampString(s.name, 120);
    if (!cleanName) continue;
    const id = findPreservedSubjectId(cleanName, s.code || '') ?? nextPositiveIntId();
    const conducted = Math.max(0, Math.floor(Number(s.conductedOffset) || 0));
    const attended = Math.min(conducted, Math.max(0, Math.floor(Number(s.attendedOffset) || 0)));
    subjectIdByName.set(cleanName.toLowerCase(), id);

    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'subjects', String(id)), {
        id,
        userId: uid,
        name: cleanName,
        code: clampString(s.code, 32),
        instructor: clampString(s.instructor, 120),
        color: clampString(s.color, 24) || '#0E29DE',
        credits: Math.min(10, Math.max(1, Math.round(Number(s.credits) || 3))),
        minAttendance:
          s.minAttendance !== null && s.minAttendance !== undefined && Number.isFinite(Number(s.minAttendance))
            ? Math.min(100, Math.max(0, Number(s.minAttendance)))
            : null,
        conductedOffset: conducted,
        attendedOffset: attended,
        createdAt: serverTimestamp(),
      });
    });
  }

  for (const sl of payload.timetableSlots) {
    const subjectId = subjectIdByName.get(sl.subjectName.trim().toLowerCase());
    if (!subjectId) continue;
    const dayOfWeek = normalizeDayOfWeek(sl.dayOfWeek, 1);
    const startTime = normalizeHHMM(sl.startTime, '09:00');
    const endTime = normalizeHHMM(sl.endTime, '10:00');
    const id = findPreservedSlotId(subjectId, dayOfWeek, startTime, endTime) ?? nextPositiveIntId();
    const sessionType =
      sl.sessionType === 'lab' || sl.sessionType === 'tutorial' ? sl.sessionType : 'lecture';
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'timetableSlots', String(id)), {
        id,
        userId: uid,
        subjectId,
        dayOfWeek,
        startTime,
        endTime,
        room: clampString(sl.room, 60),
        sessionType,
        createdAt: serverTimestamp(),
      });
    });
  }

  for (const ev of payload.academicEvents) {
    const title = clampString(ev.title, 140);
    if (!title || !ev.startDate) continue;
    const id = nextPositiveIntId();
    const startDate = normalizeISODate(ev.startDate);
    const rawEndDate = normalizeISODate(ev.endDate, startDate);
    const endDate = rawEndDate >= startDate ? rawEndDate : startDate;
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'academicEvents', String(id)), {
        id,
        userId: uid,
        title,
        eventType: clampString(ev.eventType, 40) || 'college_holiday',
        startDate,
        endDate,
        affectsAttendance: Boolean(ev.affectsAttendance),
        substituteDayOfWeek: normalizeOptionalDayOfWeek(ev.substituteDayOfWeek),
        description: clampString(ev.description, 400),
        createdAt: serverTimestamp(),
      });
    });
  }

  if (ops.length > 0) {
    await commitBatchedOps(ops, `users/${uid}/onboarding`);
  }
}

export async function createFirestoreSubject(
  uid: string,
  payload: Omit<Subject, 'id' | 'userId'>
): Promise<Subject> {
  const id = nextPositiveIntId();
  const path = `users/${uid}/subjects/${id}`;
  const conductedOffset = Math.max(0, Math.floor(Number(payload.conductedOffset) || 0));
  const attendedOffset = Math.min(
    conductedOffset,
    Math.max(0, Math.floor(Number(payload.attendedOffset) || 0))
  );
  const credits = Math.min(10, Math.max(1, Math.round(Number(payload.credits) || 3)));
  const minAttendance =
    payload.minAttendance !== null &&
    payload.minAttendance !== undefined &&
    Number.isFinite(Number(payload.minAttendance))
      ? Math.min(100, Math.max(0, Number(payload.minAttendance)))
      : null;

  const record = {
    id,
    userId: uid,
    name: clampString(payload.name, 120) || 'Untitled Course',
    code: clampString(payload.code, 32),
    instructor: clampString(payload.instructor, 120),
    color: clampString(payload.color, 24) || '#0E29DE',
    credits,
    minAttendance,
    conductedOffset,
    attendedOffset,
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'users', uid, 'subjects', String(id)), record);
    return {
      id,
      name: record.name,
      code: record.code,
      instructor: record.instructor,
      color: record.color,
      credits,
      minAttendance,
      conductedOffset,
      attendedOffset,
    };
  } catch (err) {
    return handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateFirestoreSubject(
  uid: string,
  subjectId: number,
  patch: Partial<Subject>
): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}`;
  const ref = doc(db, 'users', uid, 'subjects', String(subjectId));
  const updateFields: Record<string, unknown> = {};

  if (patch.name !== undefined) {
    const cleaned = clampString(patch.name, 120);
    if (cleaned) updateFields.name = cleaned;
  }
  if (patch.code !== undefined) updateFields.code = clampString(patch.code, 32);
  if (patch.instructor !== undefined) updateFields.instructor = clampString(patch.instructor, 120);
  if (patch.color !== undefined) updateFields.color = clampString(patch.color, 24) || '#0E29DE';
  if (patch.credits !== undefined) {
    updateFields.credits = Math.min(10, Math.max(1, Math.round(Number(patch.credits) || 3)));
  }
  if (patch.minAttendance !== undefined) {
    updateFields.minAttendance =
      patch.minAttendance !== null && Number.isFinite(Number(patch.minAttendance))
        ? Math.min(100, Math.max(0, Number(patch.minAttendance)))
        : null;
  }
  if (patch.conductedOffset !== undefined) {
    updateFields.conductedOffset = Math.max(0, Math.floor(Number(patch.conductedOffset) || 0));
  }
  if (patch.attendedOffset !== undefined) {
    const baseConducted =
      typeof updateFields.conductedOffset === 'number'
        ? updateFields.conductedOffset
        : undefined;
    const rawAttended = Math.max(0, Math.floor(Number(patch.attendedOffset) || 0));
    updateFields.attendedOffset =
      baseConducted !== undefined ? Math.min(baseConducted, rawAttended) : rawAttended;
  }

  try {
    if (
      typeof updateFields.conductedOffset === 'number' &&
      updateFields.attendedOffset === undefined
    ) {
      const currentSnap = await getDoc(ref);
      if (currentSnap.exists()) {
        const currentAttended = Number(currentSnap.data().attendedOffset) || 0;
        if (currentAttended > updateFields.conductedOffset) {
          updateFields.attendedOffset = updateFields.conductedOffset;
        }
      }
    } else if (
      typeof updateFields.attendedOffset === 'number' &&
      updateFields.conductedOffset === undefined
    ) {
      const currentSnap = await getDoc(ref);
      if (currentSnap.exists()) {
        const currentConducted = Number(currentSnap.data().conductedOffset) || 0;
        if (updateFields.attendedOffset > currentConducted) {
          updateFields.attendedOffset = currentConducted;
        }
      }
    }
    await updateDoc(ref, updateFields);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteFirestoreSubject(uid: string, subjectId: number): Promise<void> {
  const path = `users/${uid}/subjects/${subjectId}`;
  try {
    // Delete cascade children owned by this subject
    const [slotsSnap, recordsSnap, absencesSnap] = await Promise.all([
      getDocs(
        query(
          subColRef(uid, 'timetableSlots'),
          where('userId', '==', uid),
          where('subjectId', '==', subjectId),
          limit(QUERY_LIMIT)
        )
      ),
      getDocs(
        query(
          subColRef(uid, 'attendanceRecords'),
          where('userId', '==', uid),
          where('subjectId', '==', subjectId),
          limit(QUERY_LIMIT)
        )
      ),
      getDocs(
        query(
          subColRef(uid, 'plannedAbsences'),
          where('userId', '==', uid),
          where('subjectId', '==', subjectId),
          limit(QUERY_LIMIT)
        )
      ),
    ]);
    const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [
      (batch) => batch.delete(doc(db, 'users', uid, 'subjects', String(subjectId))),
      ...slotsSnap.docs.map((d) => (batch: ReturnType<typeof writeBatch>) => batch.delete(d.ref)),
      ...recordsSnap.docs.map((d) => (batch: ReturnType<typeof writeBatch>) => batch.delete(d.ref)),
      ...absencesSnap.docs.map((d) => (batch: ReturnType<typeof writeBatch>) => batch.delete(d.ref)),
    ];
    await commitBatchedOps(ops, path);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function createFirestoreTimetableSlot(
  uid: string,
  payload: Omit<TimetableSlot, 'id' | 'userId'>
): Promise<TimetableSlot> {
  const id = nextPositiveIntId();
  const path = `users/${uid}/timetableSlots/${id}`;
  const sessionType =
    payload.sessionType === 'lab' || payload.sessionType === 'tutorial'
      ? payload.sessionType
      : 'lecture';
  const record = {
    id,
    userId: uid,
    subjectId: Number(payload.subjectId),
    dayOfWeek: normalizeDayOfWeek(payload.dayOfWeek, 1),
    startTime: normalizeHHMM(payload.startTime, '09:00'),
    endTime: normalizeHHMM(payload.endTime, '10:00'),
    room: clampString(payload.room, 60),
    sessionType,
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'users', uid, 'timetableSlots', String(id)), record);
    return {
      id,
      subjectId: record.subjectId,
      dayOfWeek: record.dayOfWeek,
      startTime: record.startTime,
      endTime: record.endTime,
      room: record.room,
      sessionType: record.sessionType,
    };
  } catch (err) {
    return handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteFirestoreTimetableSlot(uid: string, slotId: number): Promise<void> {
  const path = `users/${uid}/timetableSlots/${slotId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'timetableSlots', String(slotId)));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function createFirestoreAcademicEvent(
  uid: string,
  payload: Omit<AcademicEvent, 'id' | 'userId'>
): Promise<AcademicEvent> {
  const id = nextPositiveIntId();
  const path = `users/${uid}/academicEvents/${id}`;
  const startDate = normalizeISODate(payload.startDate);
  const rawEndDate = normalizeISODate(payload.endDate, startDate);
  const endDate = rawEndDate >= startDate ? rawEndDate : startDate;
  const record = {
    id,
    userId: uid,
    title: clampString(payload.title, 140) || 'Academic Event',
    eventType: clampString(payload.eventType, 40) || 'college_holiday',
    startDate,
    endDate,
    affectsAttendance: Boolean(payload.affectsAttendance),
    substituteDayOfWeek:
      payload.substituteDayOfWeek !== null &&
      payload.substituteDayOfWeek !== undefined &&
      Number.isInteger(Number(payload.substituteDayOfWeek))
        ? Math.min(6, Math.max(0, Number(payload.substituteDayOfWeek)))
        : null,
    description: clampString(payload.description, 400),
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'users', uid, 'academicEvents', String(id)), record);
    return {
      id,
      title: record.title,
      eventType: record.eventType,
      startDate,
      endDate,
      affectsAttendance: record.affectsAttendance,
      substituteDayOfWeek: record.substituteDayOfWeek,
      description: record.description,
    };
  } catch (err) {
    return handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function batchCreateFirestoreAcademicEvents(
  uid: string,
  events: Array<Omit<AcademicEvent, 'id' | 'userId'>>
): Promise<void> {
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  for (const payload of events) {
    const title = clampString(payload.title, 140);
    if (!title || !payload.startDate) continue;
    const id = nextPositiveIntId();
    const startDate = normalizeISODate(payload.startDate);
    const rawEndDate = normalizeISODate(payload.endDate, startDate);
    const endDate = rawEndDate >= startDate ? rawEndDate : startDate;
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'academicEvents', String(id)), {
        id,
        userId: uid,
        title,
        eventType: clampString(payload.eventType, 40) || 'college_holiday',
        startDate,
        endDate,
        affectsAttendance: Boolean(payload.affectsAttendance),
        substituteDayOfWeek:
          payload.substituteDayOfWeek !== null && payload.substituteDayOfWeek !== undefined
            ? Math.min(6, Math.max(0, Number(payload.substituteDayOfWeek)))
            : null,
        description: clampString(payload.description, 400),
        createdAt: serverTimestamp(),
      });
    });
  }
  if (ops.length > 0) {
    await commitBatchedOps(ops, `users/${uid}/academicEvents`);
  }
}

export async function deleteFirestoreAcademicEvent(uid: string, eventId: number): Promise<void> {
  const path = `users/${uid}/academicEvents/${eventId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'academicEvents', String(eventId)));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function upsertFirestoreAttendanceRecord(
  uid: string,
  payload: {
    recordId?: number | null;
    subjectId: number;
    slotId?: number | null;
    date: string;
    startTime: string;
    endTime: string;
    status: 'attended' | 'missed' | 'cancelled' | 'upcoming';
    verificationMethod?: 'manual' | 'location_assisted' | 'qr_ready' | string;
    notes?: string;
  },
  existingRecords: AttendanceRecord[] = []
): Promise<AttendanceRecord> {
  const normalizedDate = normalizeISODate(payload.date);
  const normalizedStart = normalizeHHMM(payload.startTime, '09:00');
  const normalizedEnd = normalizeHHMM(payload.endTime, '10:00');
  const allowedStatus = ['attended', 'missed', 'cancelled', 'upcoming'].includes(payload.status)
    ? payload.status
    : 'attended';
  const verificationMethod = ['manual', 'location_assisted', 'qr_ready'].includes(
    String(payload.verificationMethod || '')
  )
    ? String(payload.verificationMethod)
    : 'manual';
  const notes = clampString(payload.notes, 300);

  const matchedExisting =
    (payload.recordId
      ? existingRecords.find((r) => r.id === payload.recordId)
      : undefined) ||
    (payload.slotId
      ? existingRecords.find(
          (r) =>
            r.slotId === payload.slotId &&
            r.date === normalizedDate &&
            r.subjectId === payload.subjectId
        )
      : undefined);

  if (matchedExisting) {
    const path = `users/${uid}/attendanceRecords/${matchedExisting.id}`;
    try {
      await updateDoc(doc(db, 'users', uid, 'attendanceRecords', String(matchedExisting.id)), {
        status: allowedStatus,
        verificationMethod,
        notes,
        startTime: normalizedStart,
        endTime: normalizedEnd,
        updatedAt: serverTimestamp(),
      });
      return {
        ...matchedExisting,
        status: allowedStatus,
        verificationMethod,
        notes,
        startTime: normalizedStart,
        endTime: normalizedEnd,
      };
    } catch (err) {
      return handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  const id = nextPositiveIntId();
  const path = `users/${uid}/attendanceRecords/${id}`;
  const slotId =
    payload.slotId !== null && payload.slotId !== undefined && Number(payload.slotId) > 0
      ? Number(payload.slotId)
      : null;

  try {
    await setDoc(doc(db, 'users', uid, 'attendanceRecords', String(id)), {
      id,
      userId: uid,
      subjectId: Number(payload.subjectId),
      slotId,
      date: normalizedDate,
      startTime: normalizedStart,
      endTime: normalizedEnd,
      status: allowedStatus,
      verificationMethod,
      notes,
      updatedAt: serverTimestamp(),
    });
    return {
      id,
      subjectId: Number(payload.subjectId),
      slotId,
      date: normalizedDate,
      startTime: normalizedStart,
      endTime: normalizedEnd,
      status: allowedStatus,
      verificationMethod,
      notes,
    };
  } catch (err) {
    return handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteFirestoreAttendanceRecord(
  uid: string,
  recordId: number
): Promise<void> {
  const path = `users/${uid}/attendanceRecords/${recordId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'attendanceRecords', String(recordId)));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function createFirestorePlannedAbsence(
  uid: string,
  payload: {
    date: string;
    subjectId: number | null;
    slotId: number | null;
    reason?: string;
    status?: 'active' | 'cancelled' | string;
  }
): Promise<PlannedAbsence> {
  const id = nextPositiveIntId();
  const path = `users/${uid}/plannedAbsences/${id}`;
  const date = normalizeISODate(payload.date);
  const subjectId =
    payload.subjectId !== null && payload.subjectId !== undefined && Number(payload.subjectId) > 0
      ? Number(payload.subjectId)
      : null;
  const slotId =
    payload.slotId !== null && payload.slotId !== undefined && Number(payload.slotId) > 0
      ? Number(payload.slotId)
      : null;
  const status = payload.status === 'cancelled' ? 'cancelled' : 'active';
  const reason = clampString(payload.reason, 240);

  try {
    await setDoc(doc(db, 'users', uid, 'plannedAbsences', String(id)), {
      id,
      userId: uid,
      date,
      subjectId,
      slotId,
      reason,
      status,
      createdAt: serverTimestamp(),
    });
    return { id, date, subjectId, slotId, reason, status };
  } catch (err) {
    return handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function batchCreateFirestorePlannedAbsences(
  uid: string,
  entries: Array<{
    date: string;
    subjectId: number | null;
    slotId: number | null;
    reason?: string;
  }>
): Promise<void> {
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  for (const payload of entries) {
    if (!payload.date) continue;
    const id = nextPositiveIntId();
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'plannedAbsences', String(id)), {
        id,
        userId: uid,
        date: normalizeISODate(payload.date),
        subjectId:
          payload.subjectId !== null && payload.subjectId !== undefined && Number(payload.subjectId) > 0
            ? Number(payload.subjectId)
            : null,
        slotId:
          payload.slotId !== null && payload.slotId !== undefined && Number(payload.slotId) > 0
            ? Number(payload.slotId)
            : null,
        reason: clampString(payload.reason, 240),
        status: 'active',
        createdAt: serverTimestamp(),
      });
    });
  }
  if (ops.length > 0) {
    await commitBatchedOps(ops, `users/${uid}/plannedAbsences`);
  }
}

export async function updateFirestorePlannedAbsence(
  uid: string,
  absenceId: number,
  patch: { status?: 'active' | 'cancelled'; reason?: string }
): Promise<void> {
  const path = `users/${uid}/plannedAbsences/${absenceId}`;
  const updateFields: Record<string, unknown> = {};
  if (patch.status !== undefined) {
    updateFields.status = patch.status === 'cancelled' ? 'cancelled' : 'active';
  }
  if (patch.reason !== undefined) {
    updateFields.reason = clampString(patch.reason, 240);
  }
  try {
    await updateDoc(doc(db, 'users', uid, 'plannedAbsences', String(absenceId)), updateFields);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteFirestorePlannedAbsence(
  uid: string,
  absenceId: number
): Promise<void> {
  const path = `users/${uid}/plannedAbsences/${absenceId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'plannedAbsences', String(absenceId)));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function createFirestoreProductivityEvent(
  uid: string,
  payload: Omit<ProductivityEvent, 'id' | 'userId'>
): Promise<ProductivityEvent> {
  const id = nextPositiveIntId();
  const path = `users/${uid}/productivityEvents/${id}`;
  const title = clampString(payload.title, 140) || 'Focus Session';
  const category = clampString(payload.category, 40) || 'coding';
  const date = normalizeISODate(payload.date);
  const startTime = normalizeHHMM(payload.startTime, '18:00');
  const endTime = normalizeHHMM(payload.endTime, '19:30');
  const priority =
    payload.priority === 'low' || payload.priority === 'high' ? payload.priority : 'medium';
  const notes = clampString(payload.notes, 400);
  const completed = Boolean(payload.completed);

  try {
    await setDoc(doc(db, 'users', uid, 'productivityEvents', String(id)), {
      id,
      userId: uid,
      title,
      category,
      date,
      startTime,
      endTime,
      completed,
      priority,
      notes,
      createdAt: serverTimestamp(),
    });
    return { id, title, category, date, startTime, endTime, completed, priority, notes };
  } catch (err) {
    return handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateFirestoreProductivityEvent(
  uid: string,
  eventId: number,
  patch: Partial<ProductivityEvent>
): Promise<void> {
  const path = `users/${uid}/productivityEvents/${eventId}`;
  const updateFields: Record<string, unknown> = {};
  if (patch.title !== undefined) {
    const cleaned = clampString(patch.title, 140);
    if (cleaned) updateFields.title = cleaned;
  }
  if (patch.category !== undefined) {
    const cleaned = clampString(patch.category, 40);
    if (cleaned) updateFields.category = cleaned;
  }
  if (patch.date !== undefined) updateFields.date = normalizeISODate(patch.date);
  if (patch.startTime !== undefined) updateFields.startTime = normalizeHHMM(patch.startTime, '18:00');
  if (patch.endTime !== undefined) updateFields.endTime = normalizeHHMM(patch.endTime, '19:30');
  if (
    typeof updateFields.startTime === 'string' &&
    typeof updateFields.endTime === 'string' &&
    updateFields.endTime <= updateFields.startTime
  ) {
    const [sh, sm] = updateFields.startTime.split(':').map(Number);
    const total = Math.min(23 * 60 + 59, (sh || 0) * 60 + (sm || 0) + 60);
    updateFields.endTime = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }
  if (patch.completed !== undefined) updateFields.completed = Boolean(patch.completed);
  if (patch.priority !== undefined) {
    updateFields.priority =
      patch.priority === 'low' || patch.priority === 'high' ? patch.priority : 'medium';
  }
  if (patch.notes !== undefined) updateFields.notes = clampString(patch.notes, 400);

  try {
    await updateDoc(doc(db, 'users', uid, 'productivityEvents', String(eventId)), updateFields);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteFirestoreProductivityEvent(
  uid: string,
  eventId: number
): Promise<void> {
  const path = `users/${uid}/productivityEvents/${eventId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'productivityEvents', String(eventId)));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function createFirestoreSemesterArchive(
  uid: string,
  workspace: FirestoreWorkspaceData,
  semesterName: string,
  overallPercentage: number
): Promise<SemesterArchive> {
  const id = nextPositiveIntId();
  const path = `users/${uid}/semesterArchives/${id}`;
  const record = {
    id,
    userId: uid,
    semesterName: clampString(semesterName, 80) || 'Semester Archive',
    collegeName: clampString(workspace.profile.collegeName, 180),
    startDate: clampString(workspace.profile.semesterStartDate, 10),
    endDate: clampString(workspace.profile.semesterEndDate, 10),
    overallPercentage: Number.isFinite(overallPercentage)
      ? Math.min(100, Math.max(0, overallPercentage))
      : 0,
    snapshot: {
      subjectsCount: workspace.subjects.length,
      recordsCount: workspace.attendanceRecords.length,
      subjects: workspace.subjects,
    },
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'users', uid, 'semesterArchives', String(id)), record);
    return {
      id,
      semesterName: record.semesterName,
      collegeName: record.collegeName,
      startDate: record.startDate,
      endDate: record.endDate,
      overallPercentage: record.overallPercentage,
      snapshot: record.snapshot,
      createdAt: new Date().toISOString(),
    };
  } catch (err) {
    return handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function restoreFirestoreWorkspace(
  uid: string,
  email: string,
  displayName: string,
  backup: Record<string, unknown>
): Promise<void> {
  const rawProfile = (backup.profile as Partial<UserProfile>) || {};
  const { email: _ignoredEmail, uid: _ignoredUid, id: _ignoredId, ...safeProfilePatch } = rawProfile;
  await updateFirestoreProfile(uid, email, displayName, {
    ...safeProfilePatch,
    email,
    onboardingCompleted:
      safeProfilePatch.onboardingCompleted !== undefined
        ? Boolean(safeProfilePatch.onboardingCompleted)
        : true,
  });

  const incomingArchives = Array.isArray(backup.semesterArchives)
    ? (backup.semesterArchives as SemesterArchive[])
    : [];

  await Promise.all([
    deleteAllInSubcollection(uid, 'timetableSlots'),
    deleteAllInSubcollection(uid, 'subjects'),
    deleteAllInSubcollection(uid, 'academicEvents'),
    deleteAllInSubcollection(uid, 'attendanceRecords'),
    deleteAllInSubcollection(uid, 'plannedAbsences'),
    deleteAllInSubcollection(uid, 'productivityEvents'),
    ...(incomingArchives.length > 0 ? [deleteAllInSubcollection(uid, 'semesterArchives')] : []),
  ]);

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  const oldToNewSubjectId = new Map<number, number>();
  const oldToNewSlotId = new Map<number, number>();

  const subjects = Array.isArray(backup.subjects) ? (backup.subjects as Subject[]) : [];
  for (const s of subjects) {
    const newId = nextPositiveIntId();
    if (s.id) oldToNewSubjectId.set(Number(s.id), newId);
    const conducted = Math.max(0, Math.floor(Number(s.conductedOffset) || 0));
    const attended = Math.min(conducted, Math.max(0, Math.floor(Number(s.attendedOffset) || 0)));
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'subjects', String(newId)), {
        id: newId,
        userId: uid,
        name: clampString(s.name, 120) || 'Course',
        code: clampString(s.code, 32),
        instructor: clampString(s.instructor, 120),
        color: clampString(s.color, 24) || '#0E29DE',
        credits: Math.min(10, Math.max(1, Math.round(Number(s.credits) || 3))),
        minAttendance:
          s.minAttendance !== null && s.minAttendance !== undefined
            ? Math.min(100, Math.max(0, Number(s.minAttendance)))
            : null,
        conductedOffset: conducted,
        attendedOffset: attended,
        createdAt: serverTimestamp(),
      });
    });
  }

  const slots = Array.isArray(backup.timetableSlots) ? (backup.timetableSlots as TimetableSlot[]) : [];
  for (const sl of slots) {
    const mappedSubject = oldToNewSubjectId.get(Number(sl.subjectId));
    if (!mappedSubject) continue;
    const newId = nextPositiveIntId();
    if (sl.id) oldToNewSlotId.set(Number(sl.id), newId);
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'timetableSlots', String(newId)), {
        id: newId,
        userId: uid,
        subjectId: mappedSubject,
        dayOfWeek: normalizeDayOfWeek(sl.dayOfWeek, 1),
        startTime: normalizeHHMM(sl.startTime, '09:00'),
        endTime: normalizeHHMM(sl.endTime, '10:00'),
        room: clampString(sl.room, 60),
        sessionType:
          sl.sessionType === 'lab' || sl.sessionType === 'tutorial' ? sl.sessionType : 'lecture',
        createdAt: serverTimestamp(),
      });
    });
  }

  const events = Array.isArray(backup.academicEvents) ? (backup.academicEvents as AcademicEvent[]) : [];
  for (const ev of events) {
    const newId = nextPositiveIntId();
    const startDate = normalizeISODate(ev.startDate);
    const rawEndDate = normalizeISODate(ev.endDate, startDate);
    const endDate = rawEndDate >= startDate ? rawEndDate : startDate;
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'academicEvents', String(newId)), {
        id: newId,
        userId: uid,
        title: clampString(ev.title, 140) || 'Academic Event',
        eventType: clampString(ev.eventType, 40) || 'college_holiday',
        startDate,
        endDate,
        affectsAttendance: Boolean(ev.affectsAttendance),
        substituteDayOfWeek: normalizeOptionalDayOfWeek(ev.substituteDayOfWeek),
        description: clampString(ev.description, 400),
        createdAt: serverTimestamp(),
      });
    });
  }

  const records = Array.isArray(backup.attendanceRecords)
    ? (backup.attendanceRecords as AttendanceRecord[])
    : [];
  for (const r of records) {
    const mappedSubject = oldToNewSubjectId.get(Number(r.subjectId));
    if (!mappedSubject) continue;
    const newId = nextPositiveIntId();
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'attendanceRecords', String(newId)), {
        id: newId,
        userId: uid,
        subjectId: mappedSubject,
        slotId: r.slotId ? oldToNewSlotId.get(Number(r.slotId)) ?? null : null,
        date: normalizeISODate(r.date),
        startTime: normalizeHHMM(r.startTime, '09:00'),
        endTime: normalizeHHMM(r.endTime, '10:00'),
        status: ['attended', 'missed', 'cancelled', 'upcoming'].includes(r.status)
          ? r.status
          : 'attended',
        verificationMethod: ['manual', 'location_assisted', 'qr_ready'].includes(
          String(r.verificationMethod)
        )
          ? r.verificationMethod
          : 'manual',
        notes: clampString(r.notes, 300),
        updatedAt: serverTimestamp(),
      });
    });
  }

  const absences = Array.isArray(backup.plannedAbsences)
    ? (backup.plannedAbsences as PlannedAbsence[])
    : [];
  for (const a of absences) {
    let mappedSubject: number | null = null;
    if (a.subjectId !== null && a.subjectId !== undefined) {
      const found = oldToNewSubjectId.get(Number(a.subjectId));
      if (found === undefined) continue;
      mappedSubject = found;
    }
    let mappedSlot: number | null = null;
    if (a.slotId !== null && a.slotId !== undefined) {
      const found = oldToNewSlotId.get(Number(a.slotId));
      if (found === undefined) continue;
      mappedSlot = found;
    }
    const newId = nextPositiveIntId();
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'plannedAbsences', String(newId)), {
        id: newId,
        userId: uid,
        date: normalizeISODate(a.date),
        subjectId: mappedSubject,
        slotId: mappedSlot,
        reason: clampString(a.reason, 240),
        status: a.status === 'cancelled' ? 'cancelled' : 'active',
        createdAt: serverTimestamp(),
      });
    });
  }

  const productivity = Array.isArray(backup.productivityEvents)
    ? (backup.productivityEvents as ProductivityEvent[])
    : [];
  for (const p of productivity) {
    const newId = nextPositiveIntId();
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'productivityEvents', String(newId)), {
        id: newId,
        userId: uid,
        title: clampString(p.title, 140) || 'Focus Session',
        category: clampString(p.category, 40) || 'coding',
        date: normalizeISODate(p.date),
        startTime: normalizeHHMM(p.startTime, '18:00'),
        endTime: normalizeHHMM(p.endTime, '19:30'),
        completed: Boolean(p.completed),
        priority: p.priority === 'low' || p.priority === 'high' ? p.priority : 'medium',
        notes: clampString(p.notes, 400),
        createdAt: serverTimestamp(),
      });
    });
  }

  for (const arch of incomingArchives) {
    const newId = nextPositiveIntId();
    const overallPct = Number(arch.overallPercentage);
    ops.push((batch) => {
      batch.set(doc(db, 'users', uid, 'semesterArchives', String(newId)), {
        id: newId,
        userId: uid,
        semesterName: clampString(arch.semesterName, 80) || 'Semester Archive',
        collegeName: clampString(arch.collegeName, 180),
        startDate: clampString(arch.startDate, 10),
        endDate: clampString(arch.endDate, 10),
        overallPercentage: Number.isFinite(overallPct) ? Math.min(100, Math.max(0, overallPct)) : 0,
        snapshot:
          arch.snapshot && typeof arch.snapshot === 'object' && !Array.isArray(arch.snapshot)
            ? arch.snapshot
            : {},
        createdAt: serverTimestamp(),
      });
    });
  }

  if (ops.length > 0) {
    await commitBatchedOps(ops, `users/${uid}/restore`);
  }
}
