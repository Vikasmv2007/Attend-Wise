import {
  academicEvents,
  attendanceRecords,
  DEFAULT_LOCATION_SETTINGS,
  DEFAULT_NOTIFICATION_PREFS,
  plannedAbsences,
  productivityEvents,
  semesterArchives,
  subjects,
  timetableSlots,
  users,
} from './schema.ts';

type UserRow = typeof users.$inferSelect;
type SubjectRow = typeof subjects.$inferSelect;
type SlotRow = typeof timetableSlots.$inferSelect;
type AcademicEventRow = typeof academicEvents.$inferSelect;
type AttendanceRecordRow = typeof attendanceRecords.$inferSelect;
type PlannedAbsenceRow = typeof plannedAbsences.$inferSelect;
type ProductivityEventRow = typeof productivityEvents.$inferSelect;
type SemesterArchiveRow = typeof semesterArchives.$inferSelect;

interface MemoryState {
  nextId: number;
  users: UserRow[];
  subjects: SubjectRow[];
  timetableSlots: SlotRow[];
  academicEvents: AcademicEventRow[];
  attendanceRecords: AttendanceRecordRow[];
  plannedAbsences: PlannedAbsenceRow[];
  productivityEvents: ProductivityEventRow[];
  semesterArchives: SemesterArchiveRow[];
}

declare global {
  var _attendwiseMemoryStore: MemoryState | undefined;
}

function getState(): MemoryState {
  if (!global._attendwiseMemoryStore) {
    global._attendwiseMemoryStore = {
      nextId: 1,
      users: [],
      subjects: [],
      timetableSlots: [],
      academicEvents: [],
      attendanceRecords: [],
      plannedAbsences: [],
      productivityEvents: [],
      semesterArchives: [],
    };
  }
  return global._attendwiseMemoryStore;
}

function allocId(): number {
  const state = getState();
  return state.nextId++;
}

export function memGetOrCreateUser(uid: string, email: string, name?: string): UserRow {
  const state = getState();
  const existing = state.users.find((u) => u.uid === uid);
  if (existing) {
    if (existing.email !== email) {
      existing.email = email;
      existing.updatedAt = new Date();
    }
    return existing;
  }

  const now = new Date();
  const created: UserRow = {
    id: allocId(),
    uid,
    email,
    name: name || '',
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
    createdAt: now,
    updatedAt: now,
  };
  state.users.push(created);
  return created;
}

export function memGetUserWorkspace(userId: number) {
  const state = getState();
  return {
    profile: state.users.find((u) => u.id === userId),
    subjects: state.subjects
      .filter((s) => s.userId === userId)
      .sort((a, b) => a.id - b.id),
    timetableSlots: state.timetableSlots
      .filter((s) => s.userId === userId)
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime)),
    academicEvents: state.academicEvents
      .filter((e) => e.userId === userId)
      .sort((a, b) => a.startDate.localeCompare(b.startDate)),
    attendanceRecords: state.attendanceRecords
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.date.localeCompare(a.date) || a.startTime.localeCompare(b.startTime)),
    plannedAbsences: state.plannedAbsences
      .filter((p) => p.userId === userId)
      .sort((a, b) => a.date.localeCompare(b.date)),
    productivityEvents: state.productivityEvents
      .filter((p) => p.userId === userId)
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime)),
    semesterArchives: state.semesterArchives
      .filter((a) => a.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
  };
}

export function memUpdateUserProfile(userId: number, data: Partial<typeof users.$inferInsert>) {
  const state = getState();
  const user = state.users.find((u) => u.id === userId);
  if (!user) return undefined;
  Object.assign(user, data, { updatedAt: new Date() });
  return user;
}

export function memCreateSubject(userId: number, data: Omit<typeof subjects.$inferInsert, 'userId'>) {
  const state = getState();
  const row: SubjectRow = {
    id: allocId(),
    userId,
    name: data.name,
    code: data.code ?? '',
    instructor: data.instructor ?? '',
    color: data.color ?? '#2563EB',
    credits: typeof data.credits === 'number' && Number.isFinite(data.credits) ? Math.min(10, Math.max(1, Math.round(data.credits))) : 3,
    minAttendance: data.minAttendance ?? null,
    conductedOffset: data.conductedOffset ?? 0,
    attendedOffset: data.attendedOffset ?? 0,
    createdAt: new Date(),
  };
  state.subjects.push(row);
  return row;
}

export function memUpdateSubject(
  userId: number,
  subjectId: number,
  data: Partial<typeof subjects.$inferInsert>
) {
  const state = getState();
  const row = state.subjects.find((s) => s.id === subjectId && s.userId === userId);
  if (!row) return null;
  Object.assign(row, data);
  row.conductedOffset = Math.max(0, Math.floor(row.conductedOffset || 0));
  row.attendedOffset = Math.min(row.conductedOffset, Math.max(0, Math.floor(row.attendedOffset || 0)));
  return row;
}

export function memDeleteSubject(userId: number, subjectId: number) {
  const state = getState();
  const idx = state.subjects.findIndex((s) => s.id === subjectId && s.userId === userId);
  if (idx < 0) return null;
  const [removed] = state.subjects.splice(idx, 1);
  state.timetableSlots = state.timetableSlots.filter(
    (s) => !(s.userId === userId && s.subjectId === subjectId)
  );
  state.attendanceRecords = state.attendanceRecords.filter(
    (r) => !(r.userId === userId && r.subjectId === subjectId)
  );
  state.plannedAbsences = state.plannedAbsences.filter(
    (p) => !(p.userId === userId && p.subjectId === subjectId)
  );
  return removed;
}

export function memCreateTimetableSlot(
  userId: number,
  data: Omit<typeof timetableSlots.$inferInsert, 'userId'>
) {
  const state = getState();
  const subj = state.subjects.find((s) => s.id === data.subjectId && s.userId === userId);
  if (!subj) return null;
  const row: SlotRow = {
    id: allocId(),
    userId,
    subjectId: data.subjectId,
    dayOfWeek: data.dayOfWeek,
    startTime: data.startTime,
    endTime: data.endTime,
    room: data.room ?? '',
    sessionType: data.sessionType ?? 'lecture',
  };
  state.timetableSlots.push(row);
  return row;
}

export function memUpdateTimetableSlot(
  userId: number,
  slotId: number,
  data: Partial<typeof timetableSlots.$inferInsert>
) {
  const state = getState();
  if (data.subjectId !== undefined) {
    const subj = state.subjects.find((s) => s.id === data.subjectId && s.userId === userId);
    if (!subj) return null;
  }
  const row = state.timetableSlots.find((s) => s.id === slotId && s.userId === userId);
  if (!row) return null;
  Object.assign(row, data);
  return row;
}

export function memDeleteTimetableSlot(userId: number, slotId: number) {
  const state = getState();
  const idx = state.timetableSlots.findIndex((s) => s.id === slotId && s.userId === userId);
  if (idx < 0) return null;
  const [removed] = state.timetableSlots.splice(idx, 1);
  for (const r of state.attendanceRecords) {
    if (r.userId === userId && r.slotId === slotId) {
      r.slotId = null;
    }
  }
  state.plannedAbsences = state.plannedAbsences.filter(
    (p) => !(p.userId === userId && p.slotId === slotId)
  );
  return removed;
}

export function memCreateAcademicEvent(
  userId: number,
  data: Omit<typeof academicEvents.$inferInsert, 'userId'>
) {
  const state = getState();
  const row: AcademicEventRow = {
    id: allocId(),
    userId,
    title: data.title,
    eventType: data.eventType,
    startDate: data.startDate,
    endDate: data.endDate,
    affectsAttendance: data.affectsAttendance ?? true,
    substituteDayOfWeek: data.substituteDayOfWeek ?? null,
    description: data.description ?? '',
  };
  state.academicEvents.push(row);
  return row;
}

export function memUpdateAcademicEvent(
  userId: number,
  eventId: number,
  data: Partial<typeof academicEvents.$inferInsert>
) {
  const state = getState();
  const row = state.academicEvents.find((e) => e.id === eventId && e.userId === userId);
  if (!row) return null;
  Object.assign(row, data);
  if (row.endDate < row.startDate) {
    row.endDate = row.startDate;
  }
  return row;
}

export function memDeleteAcademicEvent(userId: number, eventId: number) {
  const state = getState();
  const idx = state.academicEvents.findIndex((e) => e.id === eventId && e.userId === userId);
  if (idx < 0) return null;
  const [removed] = state.academicEvents.splice(idx, 1);
  return removed;
}

export function memUpsertAttendanceRecord(
  userId: number,
  data: Omit<typeof attendanceRecords.$inferInsert, 'userId'> & { recordId?: number | null }
) {
  const state = getState();
  const subj = state.subjects.find((s) => s.id === data.subjectId && s.userId === userId);
  if (!subj) return null;

  if (data.slotId !== null && data.slotId !== undefined) {
    const slot = state.timetableSlots.find((sl) => sl.id === data.slotId && sl.userId === userId);
    if (!slot) return null;
  }

  if (data.recordId) {
    const byId = state.attendanceRecords.find(
      (r) => r.userId === userId && r.id === data.recordId && r.subjectId === data.subjectId
    );
    if (byId) {
      byId.status = data.status;
      byId.verificationMethod = data.verificationMethod || byId.verificationMethod;
      byId.notes = data.notes ?? byId.notes;
      byId.startTime = data.startTime;
      byId.endTime = data.endTime;
      byId.updatedAt = new Date();
      return byId;
    }
  }

  if (data.slotId) {
    const existing = state.attendanceRecords.find(
      (r) => r.userId === userId && r.slotId === data.slotId && r.date === data.date
    );
    if (existing) {
      existing.status = data.status;
      existing.verificationMethod = data.verificationMethod || existing.verificationMethod;
      existing.notes = data.notes ?? existing.notes;
      existing.startTime = data.startTime;
      existing.endTime = data.endTime;
      existing.updatedAt = new Date();
      return existing;
    }
  }

  const inserted: AttendanceRecordRow = {
    id: allocId(),
    userId,
    subjectId: data.subjectId,
    slotId: data.slotId ?? null,
    date: data.date,
    startTime: data.startTime,
    endTime: data.endTime,
    status: data.status,
    verificationMethod: data.verificationMethod ?? 'manual',
    notes: data.notes ?? '',
    updatedAt: new Date(),
  };
  state.attendanceRecords.push(inserted);
  return inserted;
}

export function memDeleteAttendanceRecord(userId: number, recordId: number) {
  const state = getState();
  const idx = state.attendanceRecords.findIndex((r) => r.id === recordId && r.userId === userId);
  if (idx < 0) return null;
  const [removed] = state.attendanceRecords.splice(idx, 1);
  return removed;
}

export function memCreatePlannedAbsence(
  userId: number,
  data: Omit<typeof plannedAbsences.$inferInsert, 'userId'>
) {
  const state = getState();
  if (data.subjectId !== null && data.subjectId !== undefined) {
    const subj = state.subjects.find((s) => s.id === data.subjectId && s.userId === userId);
    if (!subj) return null;
  }
  if (data.slotId !== null && data.slotId !== undefined) {
    const slot = state.timetableSlots.find((sl) => sl.id === data.slotId && sl.userId === userId);
    if (!slot) return null;
  }
  const normSubj = data.subjectId ?? null;
  const normSlot = data.slotId ?? null;
  const existingActive = state.plannedAbsences.find(
    (p) =>
      p.userId === userId &&
      p.status === 'active' &&
      p.date === data.date &&
      (p.subjectId ?? null) === normSubj &&
      (p.slotId ?? null) === normSlot
  );
  if (existingActive) {
    if (data.reason) existingActive.reason = data.reason;
    return existingActive;
  }

  const row: PlannedAbsenceRow = {
    id: allocId(),
    userId,
    date: data.date,
    subjectId: normSubj,
    slotId: normSlot,
    reason: data.reason ?? '',
    status: data.status ?? 'active',
    createdAt: new Date(),
  };
  state.plannedAbsences.push(row);
  return row;
}

export function memUpdatePlannedAbsenceStatus(
  userId: number,
  absenceId: number,
  status: 'active' | 'cancelled'
) {
  const state = getState();
  const row = state.plannedAbsences.find((p) => p.id === absenceId && p.userId === userId);
  if (!row) return null;
  row.status = status;
  return row;
}

export function memDeletePlannedAbsence(userId: number, absenceId: number) {
  const state = getState();
  const idx = state.plannedAbsences.findIndex((p) => p.id === absenceId && p.userId === userId);
  if (idx < 0) return null;
  const [removed] = state.plannedAbsences.splice(idx, 1);
  return removed;
}

export function memCreateProductivityEvent(
  userId: number,
  data: Omit<typeof productivityEvents.$inferInsert, 'userId'>
) {
  const state = getState();
  const row: ProductivityEventRow = {
    id: allocId(),
    userId,
    title: data.title,
    category: data.category ?? 'coding',
    date: data.date,
    startTime: data.startTime,
    endTime: data.endTime,
    completed: data.completed ?? false,
    priority: data.priority ?? 'medium',
    notes: data.notes ?? '',
    createdAt: new Date(),
  };
  state.productivityEvents.push(row);
  return row;
}

export function memUpdateProductivityEvent(
  userId: number,
  eventId: number,
  data: Partial<typeof productivityEvents.$inferInsert>
) {
  const state = getState();
  const row = state.productivityEvents.find((p) => p.id === eventId && p.userId === userId);
  if (!row) return null;
  Object.assign(row, data);
  return row;
}

export function memDeleteProductivityEvent(userId: number, eventId: number) {
  const state = getState();
  const idx = state.productivityEvents.findIndex((p) => p.id === eventId && p.userId === userId);
  if (idx < 0) return null;
  const [removed] = state.productivityEvents.splice(idx, 1);
  return removed;
}

export function memCreateSemesterArchive(
  userId: number,
  data: Omit<typeof semesterArchives.$inferInsert, 'userId'>
) {
  const state = getState();
  const row: SemesterArchiveRow = {
    id: allocId(),
    userId,
    semesterName: data.semesterName,
    collegeName: data.collegeName ?? '',
    startDate: data.startDate ?? '',
    endDate: data.endDate ?? '',
    overallPercentage: data.overallPercentage ?? 0,
    snapshot: data.snapshot,
    createdAt: new Date(),
  };
  state.semesterArchives.push(row);
  return row;
}

export function memSaveOnboardingSetup(
  userId: number,
  payload: {
    profile: Partial<typeof users.$inferInsert>;
    subjects: Array<{
      tempId?: string;
      name: string;
      code: string;
      instructor: string;
      color: string;
      credits?: number;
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
) {
  const state = getState();
  memUpdateUserProfile(userId, { ...payload.profile, onboardingCompleted: true });

  const oldSubjNameById = new Map(
    state.subjects
      .filter((s) => s.userId === userId)
      .map((s) => [s.id, s.name.trim().toLowerCase()])
  );
  const oldRecords = state.attendanceRecords.filter((r) => r.userId === userId);
  const oldAbsences = state.plannedAbsences.filter((p) => p.userId === userId);

  state.timetableSlots = state.timetableSlots.filter((s) => s.userId !== userId);
  state.attendanceRecords = state.attendanceRecords.filter((r) => r.userId !== userId);
  state.plannedAbsences = state.plannedAbsences.filter((p) => p.userId !== userId);
  state.subjects = state.subjects.filter((s) => s.userId !== userId);
  state.academicEvents = state.academicEvents.filter((e) => e.userId !== userId);

  const subjectIdByName = new Map<string, number>();

  for (const s of payload.subjects) {
    const conductedOffset = Math.max(0, Number(s.conductedOffset) || 0);
    const attendedOffset = Math.min(conductedOffset, Math.max(0, Number(s.attendedOffset) || 0));
    const inserted = memCreateSubject(userId, {
      name: s.name,
      code: s.code || '',
      instructor: s.instructor || '',
      color: s.color || '#2563EB',
      credits: typeof s.credits === 'number' ? s.credits : 3,
      minAttendance: s.minAttendance ?? null,
      conductedOffset,
      attendedOffset,
    });
    subjectIdByName.set(s.name.trim().toLowerCase(), inserted.id);
  }

  for (const slot of payload.timetableSlots) {
    let subjId = subjectIdByName.get(slot.subjectName.trim().toLowerCase());
    if (!subjId) {
      const created = memCreateSubject(userId, {
        name: slot.subjectName.trim(),
        code: '',
        instructor: '',
        color: '#2563EB',
        credits: 3,
        minAttendance: null,
        conductedOffset: 0,
        attendedOffset: 0,
      });
      subjId = created.id;
      subjectIdByName.set(slot.subjectName.trim().toLowerCase(), subjId);
    }

    memCreateTimetableSlot(userId, {
      subjectId: subjId,
      dayOfWeek: slot.dayOfWeek,
      startTime: slot.startTime,
      endTime: slot.endTime,
      room: slot.room || '',
      sessionType: slot.sessionType || 'lecture',
    });
  }

  // Re-attach preserved attendance records and planned absences for matching subjects
  for (const rec of oldRecords) {
    const subjName = oldSubjNameById.get(rec.subjectId);
    const mappedSubjId = subjName ? subjectIdByName.get(subjName) : undefined;
    if (!mappedSubjId) continue;
    state.attendanceRecords.push({
      ...rec,
      subjectId: mappedSubjId,
      slotId: null,
    });
  }

  for (const pa of oldAbsences) {
    if (pa.subjectId === null) {
      state.plannedAbsences.push({ ...pa, slotId: null });
    } else {
      const subjName = oldSubjNameById.get(pa.subjectId);
      const mappedSubjId = subjName ? subjectIdByName.get(subjName) : undefined;
      if (mappedSubjId) {
        state.plannedAbsences.push({
          ...pa,
          subjectId: mappedSubjId,
          slotId: null,
        });
      }
    }
  }

  for (const ev of payload.academicEvents) {
    memCreateAcademicEvent(userId, {
      title: ev.title,
      eventType: ev.eventType,
      startDate: ev.startDate,
      endDate: ev.endDate,
      affectsAttendance: ev.affectsAttendance,
      substituteDayOfWeek: ev.substituteDayOfWeek ?? null,
      description: ev.description || '',
    });
  }

  return true;
}

export function memRestoreUserBackup(
  userId: number,
  backup: {
    profile?: Partial<typeof users.$inferInsert>;
    subjects?: Array<Record<string, unknown>>;
    timetableSlots?: Array<Record<string, unknown>>;
    academicEvents?: Array<Record<string, unknown>>;
    attendanceRecords?: Array<Record<string, unknown>>;
    plannedAbsences?: Array<Record<string, unknown>>;
    productivityEvents?: Array<Record<string, unknown>>;
  }
) {
  const state = getState();
  if (backup.profile) {
    const p = backup.profile;
    memUpdateUserProfile(userId, {
      ...(typeof p.name === 'string' ? { name: p.name } : {}),
      ...(typeof p.collegeName === 'string' ? { collegeName: p.collegeName } : {}),
      ...(typeof p.department === 'string' ? { department: p.department } : {}),
      ...(typeof p.semester === 'string' ? { semester: p.semester } : {}),
      ...(typeof p.section === 'string' ? { section: p.section } : {}),
      ...(typeof p.defaultMinAttendance === 'number'
        ? { defaultMinAttendance: p.defaultMinAttendance }
        : {}),
      ...(Array.isArray(p.workingDays) ? { workingDays: p.workingDays } : {}),
      ...(typeof p.semesterStartDate === 'string'
        ? { semesterStartDate: p.semesterStartDate }
        : {}),
      ...(typeof p.semesterEndDate === 'string' ? { semesterEndDate: p.semesterEndDate } : {}),
      onboardingCompleted: typeof p.onboardingCompleted === 'boolean' ? p.onboardingCompleted : true,
    });
  }

  state.plannedAbsences = state.plannedAbsences.filter((p) => p.userId !== userId);
  state.attendanceRecords = state.attendanceRecords.filter((r) => r.userId !== userId);
  state.timetableSlots = state.timetableSlots.filter((s) => s.userId !== userId);
  state.academicEvents = state.academicEvents.filter((e) => e.userId !== userId);
  state.productivityEvents = state.productivityEvents.filter((p) => p.userId !== userId);
  state.subjects = state.subjects.filter((s) => s.userId !== userId);

  const subjectIdMap = new Map<number, number>();
  const slotIdMap = new Map<number, number>();

  for (const rawSubj of backup.subjects || []) {
    const conductedOffset = Math.max(0, Number(rawSubj.conductedOffset) || 0);
    const attendedOffset = Math.min(
      conductedOffset,
      Math.max(0, Number(rawSubj.attendedOffset) || 0)
    );
    const inserted = memCreateSubject(userId, {
      name: String(rawSubj.name || 'Subject'),
      code: String(rawSubj.code || ''),
      instructor: String(rawSubj.instructor || ''),
      color: String(rawSubj.color || '#2563EB'),
      credits: typeof rawSubj.credits === 'number' ? rawSubj.credits : 3,
      minAttendance: typeof rawSubj.minAttendance === 'number' ? rawSubj.minAttendance : null,
      conductedOffset,
      attendedOffset,
    });
    if (typeof rawSubj.id === 'number') {
      subjectIdMap.set(rawSubj.id, inserted.id);
    }
  }

  for (const rawSlot of backup.timetableSlots || []) {
    const mappedSubjId = subjectIdMap.get(Number(rawSlot.subjectId));
    if (!mappedSubjId) continue;
    const parsedDow =
      rawSlot.dayOfWeek !== null && rawSlot.dayOfWeek !== undefined && rawSlot.dayOfWeek !== ''
        ? Number(rawSlot.dayOfWeek)
        : NaN;
    const dayOfWeek = Number.isFinite(parsedDow)
      ? Math.min(6, Math.max(0, Math.floor(parsedDow)))
      : 1;
    const inserted = memCreateTimetableSlot(userId, {
      subjectId: mappedSubjId,
      dayOfWeek,
      startTime: String(rawSlot.startTime || '09:00'),
      endTime: String(rawSlot.endTime || '10:00'),
      room: String(rawSlot.room || ''),
      sessionType: String(rawSlot.sessionType || 'lecture'),
    });
    if (inserted && typeof rawSlot.id === 'number') {
      slotIdMap.set(rawSlot.id, inserted.id);
    }
  }

  for (const rawEv of backup.academicEvents || []) {
    const parsedSub =
      rawEv.substituteDayOfWeek !== null &&
      rawEv.substituteDayOfWeek !== undefined &&
      rawEv.substituteDayOfWeek !== ''
        ? Number(rawEv.substituteDayOfWeek)
        : NaN;
    memCreateAcademicEvent(userId, {
      title: String(rawEv.title || 'Academic Event'),
      eventType: String(rawEv.eventType || 'college_event'),
      startDate: String(rawEv.startDate || '2026-01-01'),
      endDate: String(rawEv.endDate || rawEv.startDate || '2026-01-01'),
      affectsAttendance: Boolean(rawEv.affectsAttendance),
      substituteDayOfWeek:
        Number.isInteger(parsedSub) && parsedSub >= 0 && parsedSub <= 6 ? parsedSub : null,
      description: String(rawEv.description || ''),
    });
  }

  for (const rawRec of backup.attendanceRecords || []) {
    const mappedSubjId = subjectIdMap.get(Number(rawRec.subjectId));
    if (!mappedSubjId) continue;
    memUpsertAttendanceRecord(userId, {
      subjectId: mappedSubjId,
      slotId: rawRec.slotId ? slotIdMap.get(Number(rawRec.slotId)) ?? null : null,
      date: String(rawRec.date || ''),
      startTime: String(rawRec.startTime || '09:00'),
      endTime: String(rawRec.endTime || '10:00'),
      status: String(rawRec.status || 'attended'),
      verificationMethod: String(rawRec.verificationMethod || 'manual'),
      notes: String(rawRec.notes || ''),
    });
  }

  for (const rawPa of backup.plannedAbsences || []) {
    let mappedSubjId: number | null = null;
    if (rawPa.subjectId !== null && rawPa.subjectId !== undefined) {
      const found = subjectIdMap.get(Number(rawPa.subjectId));
      if (found === undefined) continue;
      mappedSubjId = found;
    }
    let mappedSlotId: number | null = null;
    if (rawPa.slotId !== null && rawPa.slotId !== undefined) {
      const found = slotIdMap.get(Number(rawPa.slotId));
      if (found === undefined) continue;
      mappedSlotId = found;
    }
    memCreatePlannedAbsence(userId, {
      date: String(rawPa.date || ''),
      subjectId: mappedSubjId,
      slotId: mappedSlotId,
      reason: String(rawPa.reason || ''),
      status: String(rawPa.status || 'active'),
    });
  }

  for (const rawProd of backup.productivityEvents || []) {
    memCreateProductivityEvent(userId, {
      title: String(rawProd.title || 'Focus Session'),
      category: String(rawProd.category || 'coding'),
      date: String(rawProd.date || ''),
      startTime: String(rawProd.startTime || '16:00'),
      endTime: String(rawProd.endTime || '17:30'),
      completed: Boolean(rawProd.completed),
      priority: String(rawProd.priority || 'medium'),
      notes: String(rawProd.notes || ''),
    });
  }

  return true;
}
