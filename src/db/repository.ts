import { and, asc, desc, eq } from 'drizzle-orm';
import { db, isDatabaseConfigured } from './index.ts';
import {
  memCreateAcademicEvent,
  memCreatePlannedAbsence,
  memCreateProductivityEvent,
  memCreateSemesterArchive,
  memCreateSubject,
  memCreateTimetableSlot,
  memDeleteAcademicEvent,
  memDeleteAttendanceRecord,
  memDeletePlannedAbsence,
  memDeleteProductivityEvent,
  memDeleteSubject,
  memDeleteTimetableSlot,
  memGetUserWorkspace,
  memRestoreUserBackup,
  memSaveOnboardingSetup,
  memUpdateAcademicEvent,
  memUpdatePlannedAbsenceStatus,
  memUpdateProductivityEvent,
  memUpdateSubject,
  memUpdateTimetableSlot,
  memUpdateUserProfile,
  memUpsertAttendanceRecord,
} from './memoryStore.ts';
import {
  academicEvents,
  attendanceRecords,
  plannedAbsences,
  productivityEvents,
  semesterArchives,
  subjects,
  timetableSlots,
  users,
} from './schema.ts';

export async function getUserWorkspace(userId: number) {
  if (!isDatabaseConfigured) return memGetUserWorkspace(userId);
  try {
    const [userRows, subjectRows, slotRows, eventRows, recordRows, absenceRows, prodRows, archiveRows] =
      await Promise.all([
        db.select().from(users).where(eq(users.id, userId)).limit(1),
        db.select().from(subjects).where(eq(subjects.userId, userId)).orderBy(asc(subjects.id)),
        db
          .select()
          .from(timetableSlots)
          .where(eq(timetableSlots.userId, userId))
          .orderBy(asc(timetableSlots.dayOfWeek), asc(timetableSlots.startTime)),
        db
          .select()
          .from(academicEvents)
          .where(eq(academicEvents.userId, userId))
          .orderBy(asc(academicEvents.startDate)),
        db
          .select()
          .from(attendanceRecords)
          .where(eq(attendanceRecords.userId, userId))
          .orderBy(desc(attendanceRecords.date), asc(attendanceRecords.startTime)),
        db
          .select()
          .from(plannedAbsences)
          .where(eq(plannedAbsences.userId, userId))
          .orderBy(asc(plannedAbsences.date)),
        db
          .select()
          .from(productivityEvents)
          .where(eq(productivityEvents.userId, userId))
          .orderBy(asc(productivityEvents.date), asc(productivityEvents.startTime)),
        db
          .select()
          .from(semesterArchives)
          .where(eq(semesterArchives.userId, userId))
          .orderBy(desc(semesterArchives.createdAt)),
      ]);

    return {
      profile: userRows[0],
      subjects: subjectRows,
      timetableSlots: slotRows,
      academicEvents: eventRows,
      attendanceRecords: recordRows,
      plannedAbsences: absenceRows,
      productivityEvents: prodRows,
      semesterArchives: archiveRows,
    };
  } catch (error) {
    console.error('Database query failed in getUserWorkspace:', error);
    throw new Error('Failed to load workspace data.', { cause: error });
  }
}

export async function updateUserProfile(
  userId: number,
  data: Partial<typeof users.$inferInsert>
) {
  if (!isDatabaseConfigured) return memUpdateUserProfile(userId, data);
  try {
    const updated = await db
      .update(users)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(users.id, userId))
      .returning();
    return updated[0];
  } catch (error) {
    console.error('Database query failed in updateUserProfile:', error);
    throw new Error('Failed to update profile.', { cause: error });
  }
}

export async function createSubject(userId: number, data: Omit<typeof subjects.$inferInsert, 'userId'>) {
  if (!isDatabaseConfigured) return memCreateSubject(userId, data);
  try {
    const [row] = await db
      .insert(subjects)
      .values({ ...data, userId })
      .returning();
    return row;
  } catch (error) {
    console.error('Database query failed in createSubject:', error);
    throw new Error('Failed to create subject.', { cause: error });
  }
}

export async function updateSubject(
  userId: number,
  subjectId: number,
  data: Partial<typeof subjects.$inferInsert>
) {
  if (!isDatabaseConfigured) return memUpdateSubject(userId, subjectId, data);
  try {
    const [existing] = await db
      .select()
      .from(subjects)
      .where(and(eq(subjects.id, subjectId), eq(subjects.userId, userId)))
      .limit(1);
    if (!existing) return null;

    const nextData = { ...data };
    const nextConducted = Math.max(
      0,
      Math.floor(nextData.conductedOffset ?? existing.conductedOffset ?? 0)
    );
    const nextAttended = Math.min(
      nextConducted,
      Math.max(0, Math.floor(nextData.attendedOffset ?? existing.attendedOffset ?? 0))
    );
    if (nextData.conductedOffset !== undefined) nextData.conductedOffset = nextConducted;
    if (nextData.attendedOffset !== undefined || nextData.conductedOffset !== undefined) {
      nextData.attendedOffset = nextAttended;
    }

    const [row] = await db
      .update(subjects)
      .set(nextData)
      .where(and(eq(subjects.id, subjectId), eq(subjects.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in updateSubject:', error);
    throw new Error('Failed to update subject.', { cause: error });
  }
}

export async function deleteSubject(userId: number, subjectId: number) {
  if (!isDatabaseConfigured) return memDeleteSubject(userId, subjectId);
  try {
    const [row] = await db
      .delete(subjects)
      .where(and(eq(subjects.id, subjectId), eq(subjects.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in deleteSubject:', error);
    throw new Error('Failed to delete subject.', { cause: error });
  }
}

export async function createTimetableSlot(
  userId: number,
  data: Omit<typeof timetableSlots.$inferInsert, 'userId'>
) {
  if (!isDatabaseConfigured) return memCreateTimetableSlot(userId, data);
  try {
    // Verify subject ownership
    const [subj] = await db
      .select()
      .from(subjects)
      .where(and(eq(subjects.id, data.subjectId), eq(subjects.userId, userId)))
      .limit(1);
    if (!subj) return null;

    const [row] = await db
      .insert(timetableSlots)
      .values({ ...data, userId })
      .returning();
    return row;
  } catch (error) {
    console.error('Database query failed in createTimetableSlot:', error);
    throw new Error('Failed to create timetable slot.', { cause: error });
  }
}

export async function updateTimetableSlot(
  userId: number,
  slotId: number,
  data: Partial<typeof timetableSlots.$inferInsert>
) {
  if (!isDatabaseConfigured) return memUpdateTimetableSlot(userId, slotId, data);
  try {
    if (data.subjectId !== undefined) {
      const [subj] = await db
        .select()
        .from(subjects)
        .where(and(eq(subjects.id, data.subjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (!subj) return null;
    }
    const [row] = await db
      .update(timetableSlots)
      .set(data)
      .where(and(eq(timetableSlots.id, slotId), eq(timetableSlots.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in updateTimetableSlot:', error);
    throw new Error('Failed to update timetable slot.', { cause: error });
  }
}

export async function deleteTimetableSlot(userId: number, slotId: number) {
  if (!isDatabaseConfigured) return memDeleteTimetableSlot(userId, slotId);
  try {
    const [row] = await db
      .delete(timetableSlots)
      .where(and(eq(timetableSlots.id, slotId), eq(timetableSlots.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in deleteTimetableSlot:', error);
    throw new Error('Failed to delete timetable slot.', { cause: error });
  }
}

export async function createAcademicEvent(
  userId: number,
  data: Omit<typeof academicEvents.$inferInsert, 'userId'>
) {
  if (!isDatabaseConfigured) return memCreateAcademicEvent(userId, data);
  try {
    const [row] = await db
      .insert(academicEvents)
      .values({ ...data, userId })
      .returning();
    return row;
  } catch (error) {
    console.error('Database query failed in createAcademicEvent:', error);
    throw new Error('Failed to create academic event.', { cause: error });
  }
}

export async function updateAcademicEvent(
  userId: number,
  eventId: number,
  data: Partial<typeof academicEvents.$inferInsert>
) {
  if (!isDatabaseConfigured) return memUpdateAcademicEvent(userId, eventId, data);
  try {
    const [existing] = await db
      .select()
      .from(academicEvents)
      .where(and(eq(academicEvents.id, eventId), eq(academicEvents.userId, userId)))
      .limit(1);
    if (!existing) return null;
    const nextData = { ...data };
    const nextStart = nextData.startDate ?? existing.startDate;
    const nextEnd = nextData.endDate ?? existing.endDate;
    if (nextEnd < nextStart) {
      nextData.endDate = nextStart;
    }
    const [row] = await db
      .update(academicEvents)
      .set(nextData)
      .where(and(eq(academicEvents.id, eventId), eq(academicEvents.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in updateAcademicEvent:', error);
    throw new Error('Failed to update academic event.', { cause: error });
  }
}

export async function deleteAcademicEvent(userId: number, eventId: number) {
  if (!isDatabaseConfigured) return memDeleteAcademicEvent(userId, eventId);
  try {
    const [row] = await db
      .delete(academicEvents)
      .where(and(eq(academicEvents.id, eventId), eq(academicEvents.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in deleteAcademicEvent:', error);
    throw new Error('Failed to delete academic event.', { cause: error });
  }
}

export async function upsertAttendanceRecord(
  userId: number,
  data: Omit<typeof attendanceRecords.$inferInsert, 'userId'> & { recordId?: number | null }
) {
  if (!isDatabaseConfigured) return memUpsertAttendanceRecord(userId, data);
  try {
    const [subj] = await db
      .select()
      .from(subjects)
      .where(and(eq(subjects.id, data.subjectId), eq(subjects.userId, userId)))
      .limit(1);
    if (!subj) return null;

    if (data.slotId !== null && data.slotId !== undefined) {
      const [slot] = await db
        .select()
        .from(timetableSlots)
        .where(and(eq(timetableSlots.id, data.slotId), eq(timetableSlots.userId, userId)))
        .limit(1);
      if (!slot) return null;
    }

    const { recordId, ...insertPayload } = data;

    if (recordId) {
      const existingById = await db
        .select()
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.id, recordId),
            eq(attendanceRecords.userId, userId),
            eq(attendanceRecords.subjectId, data.subjectId)
          )
        )
        .limit(1);
      if (existingById.length > 0) {
        const [updated] = await db
          .update(attendanceRecords)
          .set({
            status: data.status,
            verificationMethod: data.verificationMethod || existingById[0].verificationMethod,
            notes: data.notes ?? existingById[0].notes,
            startTime: data.startTime,
            endTime: data.endTime,
            updatedAt: new Date(),
          })
          .where(and(eq(attendanceRecords.id, recordId), eq(attendanceRecords.userId, userId)))
          .returning();
        return updated;
      }
    }

    if (data.slotId) {
      const existing = await db
        .select()
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.userId, userId),
            eq(attendanceRecords.slotId, data.slotId),
            eq(attendanceRecords.date, data.date)
          )
        )
        .limit(1);

      if (existing.length > 0) {
        const [updated] = await db
          .update(attendanceRecords)
          .set({
            status: data.status,
            verificationMethod: data.verificationMethod || existing[0].verificationMethod,
            notes: data.notes ?? existing[0].notes,
            startTime: data.startTime,
            endTime: data.endTime,
            updatedAt: new Date(),
          })
          .where(and(eq(attendanceRecords.id, existing[0].id), eq(attendanceRecords.userId, userId)))
          .returning();
        return updated;
      }
    }

    const [inserted] = await db
      .insert(attendanceRecords)
      .values({ ...insertPayload, userId })
      .returning();
    return inserted;
  } catch (error) {
    console.error('Database query failed in upsertAttendanceRecord:', error);
    throw new Error('Failed to save attendance record.', { cause: error });
  }
}

export async function deleteAttendanceRecord(userId: number, recordId: number) {
  if (!isDatabaseConfigured) return memDeleteAttendanceRecord(userId, recordId);
  try {
    const [row] = await db
      .delete(attendanceRecords)
      .where(and(eq(attendanceRecords.id, recordId), eq(attendanceRecords.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in deleteAttendanceRecord:', error);
    throw new Error('Failed to delete attendance record.', { cause: error });
  }
}

export async function createPlannedAbsence(
  userId: number,
  data: Omit<typeof plannedAbsences.$inferInsert, 'userId'>
) {
  if (!isDatabaseConfigured) return memCreatePlannedAbsence(userId, data);
  try {
    if (data.subjectId !== null && data.subjectId !== undefined) {
      const [subj] = await db
        .select()
        .from(subjects)
        .where(and(eq(subjects.id, data.subjectId), eq(subjects.userId, userId)))
        .limit(1);
      if (!subj) return null;
    }
    if (data.slotId !== null && data.slotId !== undefined) {
      const [slot] = await db
        .select()
        .from(timetableSlots)
        .where(and(eq(timetableSlots.id, data.slotId), eq(timetableSlots.userId, userId)))
        .limit(1);
      if (!slot) return null;
    }

    const activeForDate = await db
      .select()
      .from(plannedAbsences)
      .where(
        and(
          eq(plannedAbsences.userId, userId),
          eq(plannedAbsences.date, data.date),
          eq(plannedAbsences.status, 'active')
        )
      );
    const normSubj = data.subjectId ?? null;
    const normSlot = data.slotId ?? null;
    const existingActive = activeForDate.find(
      (p) => (p.subjectId ?? null) === normSubj && (p.slotId ?? null) === normSlot
    );
    if (existingActive) {
      if (data.reason && data.reason !== existingActive.reason) {
        const [updated] = await db
          .update(plannedAbsences)
          .set({ reason: data.reason })
          .where(and(eq(plannedAbsences.id, existingActive.id), eq(plannedAbsences.userId, userId)))
          .returning();
        return updated;
      }
      return existingActive;
    }

    const [row] = await db
      .insert(plannedAbsences)
      .values({ ...data, subjectId: normSubj, slotId: normSlot, userId })
      .returning();
    return row;
  } catch (error) {
    console.error('Database query failed in createPlannedAbsence:', error);
    throw new Error('Failed to create planned absence.', { cause: error });
  }
}

export async function updatePlannedAbsenceStatus(
  userId: number,
  absenceId: number,
  status: 'active' | 'cancelled'
) {
  if (!isDatabaseConfigured) return memUpdatePlannedAbsenceStatus(userId, absenceId, status);
  try {
    const [row] = await db
      .update(plannedAbsences)
      .set({ status })
      .where(and(eq(plannedAbsences.id, absenceId), eq(plannedAbsences.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in updatePlannedAbsenceStatus:', error);
    throw new Error('Failed to update planned absence.', { cause: error });
  }
}

export async function deletePlannedAbsence(userId: number, absenceId: number) {
  if (!isDatabaseConfigured) return memDeletePlannedAbsence(userId, absenceId);
  try {
    const [row] = await db
      .delete(plannedAbsences)
      .where(and(eq(plannedAbsences.id, absenceId), eq(plannedAbsences.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in deletePlannedAbsence:', error);
    throw new Error('Failed to delete planned absence.', { cause: error });
  }
}

export async function createProductivityEvent(
  userId: number,
  data: Omit<typeof productivityEvents.$inferInsert, 'userId'>
) {
  if (!isDatabaseConfigured) return memCreateProductivityEvent(userId, data);
  try {
    const [row] = await db
      .insert(productivityEvents)
      .values({ ...data, userId })
      .returning();
    return row;
  } catch (error) {
    console.error('Database query failed in createProductivityEvent:', error);
    throw new Error('Failed to create productivity event.', { cause: error });
  }
}

export async function updateProductivityEvent(
  userId: number,
  eventId: number,
  data: Partial<typeof productivityEvents.$inferInsert>
) {
  if (!isDatabaseConfigured) return memUpdateProductivityEvent(userId, eventId, data);
  try {
    const [row] = await db
      .update(productivityEvents)
      .set(data)
      .where(and(eq(productivityEvents.id, eventId), eq(productivityEvents.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in updateProductivityEvent:', error);
    throw new Error('Failed to update productivity event.', { cause: error });
  }
}

export async function deleteProductivityEvent(userId: number, eventId: number) {
  if (!isDatabaseConfigured) return memDeleteProductivityEvent(userId, eventId);
  try {
    const [row] = await db
      .delete(productivityEvents)
      .where(and(eq(productivityEvents.id, eventId), eq(productivityEvents.userId, userId)))
      .returning();
    return row || null;
  } catch (error) {
    console.error('Database query failed in deleteProductivityEvent:', error);
    throw new Error('Failed to delete productivity event.', { cause: error });
  }
}

export async function createSemesterArchive(
  userId: number,
  data: Omit<typeof semesterArchives.$inferInsert, 'userId'>
) {
  if (!isDatabaseConfigured) return memCreateSemesterArchive(userId, data);
  try {
    const [row] = await db
      .insert(semesterArchives)
      .values({ ...data, userId })
      .returning();
    return row;
  } catch (error) {
    console.error('Database query failed in createSemesterArchive:', error);
    throw new Error('Failed to archive semester.', { cause: error });
  }
}

export async function saveOnboardingSetup(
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
  if (!isDatabaseConfigured) return memSaveOnboardingSetup(userId, payload);
  try {
    return await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ ...payload.profile, onboardingCompleted: true, updatedAt: new Date() })
        .where(eq(users.id, userId));

      const oldSubjects = await tx.select().from(subjects).where(eq(subjects.userId, userId));
      const oldSubjNameById = new Map(
        oldSubjects.map((s) => [s.id, s.name.trim().toLowerCase()])
      );
      const oldRecords = await tx
        .select()
        .from(attendanceRecords)
        .where(eq(attendanceRecords.userId, userId));
      const oldAbsences = await tx
        .select()
        .from(plannedAbsences)
        .where(eq(plannedAbsences.userId, userId));

      // Clear existing semester subjects/slots/events if re-running setup cleanly
      await tx.delete(timetableSlots).where(eq(timetableSlots.userId, userId));
      await tx.delete(attendanceRecords).where(eq(attendanceRecords.userId, userId));
      await tx.delete(plannedAbsences).where(eq(plannedAbsences.userId, userId));
      await tx.delete(subjects).where(eq(subjects.userId, userId));
      await tx.delete(academicEvents).where(eq(academicEvents.userId, userId));

      const subjectIdByName = new Map<string, number>();

      for (const s of payload.subjects) {
        const conductedOffset = Math.max(0, Number(s.conductedOffset) || 0);
        const attendedOffset = Math.min(conductedOffset, Math.max(0, Number(s.attendedOffset) || 0));
        const [inserted] = await tx
          .insert(subjects)
          .values({
            userId,
            name: s.name,
            code: s.code || '',
            instructor: s.instructor || '',
            color: s.color || '#2563EB',
            credits: typeof s.credits === 'number' ? Math.min(10, Math.max(1, Math.round(s.credits))) : 3,
            minAttendance: s.minAttendance ?? null,
            conductedOffset,
            attendedOffset,
          })
          .returning();
        subjectIdByName.set(s.name.trim().toLowerCase(), inserted.id);
      }

      for (const slot of payload.timetableSlots) {
        let subjId = subjectIdByName.get(slot.subjectName.trim().toLowerCase());
        if (!subjId) {
          const [created] = await tx
            .insert(subjects)
            .values({
              userId,
              name: slot.subjectName.trim(),
              code: '',
              instructor: '',
              color: '#2563EB',
              credits: 3,
              minAttendance: null,
              conductedOffset: 0,
              attendedOffset: 0,
            })
            .returning();
          subjId = created.id;
          subjectIdByName.set(slot.subjectName.trim().toLowerCase(), subjId);
        }

        await tx.insert(timetableSlots).values({
          userId,
          subjectId: subjId,
          dayOfWeek: slot.dayOfWeek,
          startTime: slot.startTime,
          endTime: slot.endTime,
          room: slot.room || '',
          sessionType: slot.sessionType || 'lecture',
        });
      }

      for (const rec of oldRecords) {
        const subjName = oldSubjNameById.get(rec.subjectId);
        const mappedSubjId = subjName ? subjectIdByName.get(subjName) : undefined;
        if (!mappedSubjId) continue;
        await tx.insert(attendanceRecords).values({
          userId,
          subjectId: mappedSubjId,
          slotId: null,
          date: rec.date,
          startTime: rec.startTime,
          endTime: rec.endTime,
          status: rec.status,
          verificationMethod: rec.verificationMethod,
          notes: rec.notes,
        });
      }

      for (const pa of oldAbsences) {
        if (pa.subjectId === null) {
          await tx.insert(plannedAbsences).values({
            userId,
            date: pa.date,
            subjectId: null,
            slotId: null,
            reason: pa.reason,
            status: pa.status,
          });
        } else {
          const subjName = oldSubjNameById.get(pa.subjectId);
          const mappedSubjId = subjName ? subjectIdByName.get(subjName) : undefined;
          if (mappedSubjId) {
            await tx.insert(plannedAbsences).values({
              userId,
              date: pa.date,
              subjectId: mappedSubjId,
              slotId: null,
              reason: pa.reason,
              status: pa.status,
            });
          }
        }
      }

      for (const ev of payload.academicEvents) {
        await tx.insert(academicEvents).values({
          userId,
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
    });
  } catch (error) {
    console.error('Database transaction failed in saveOnboardingSetup:', error);
    throw new Error('Failed to save onboarding setup.', { cause: error });
  }
}

export async function restoreUserBackup(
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
  if (!isDatabaseConfigured) return memRestoreUserBackup(userId, backup);
  try {
    return await db.transaction(async (tx) => {
      if (backup.profile) {
        const p = backup.profile;
        await tx
          .update(users)
          .set({
            name: typeof p.name === 'string' ? p.name : undefined,
            collegeName: typeof p.collegeName === 'string' ? p.collegeName : undefined,
            department: typeof p.department === 'string' ? p.department : undefined,
            semester: typeof p.semester === 'string' ? p.semester : undefined,
            section: typeof p.section === 'string' ? p.section : undefined,
            defaultMinAttendance:
              typeof p.defaultMinAttendance === 'number' ? p.defaultMinAttendance : undefined,
            workingDays: Array.isArray(p.workingDays) ? p.workingDays : undefined,
            semesterStartDate:
              typeof p.semesterStartDate === 'string' ? p.semesterStartDate : undefined,
            semesterEndDate: typeof p.semesterEndDate === 'string' ? p.semesterEndDate : undefined,
            onboardingCompleted:
              typeof p.onboardingCompleted === 'boolean' ? p.onboardingCompleted : true,
            updatedAt: new Date(),
          })
          .where(eq(users.id, userId));
      }

      await tx.delete(plannedAbsences).where(eq(plannedAbsences.userId, userId));
      await tx.delete(attendanceRecords).where(eq(attendanceRecords.userId, userId));
      await tx.delete(timetableSlots).where(eq(timetableSlots.userId, userId));
      await tx.delete(academicEvents).where(eq(academicEvents.userId, userId));
      await tx.delete(productivityEvents).where(eq(productivityEvents.userId, userId));
      await tx.delete(subjects).where(eq(subjects.userId, userId));

      const subjectIdMap = new Map<number, number>();
      const slotIdMap = new Map<number, number>();

      for (const rawSubj of backup.subjects || []) {
        const conductedOffset = Math.max(0, Number(rawSubj.conductedOffset) || 0);
        const attendedOffset = Math.min(
          conductedOffset,
          Math.max(0, Number(rawSubj.attendedOffset) || 0)
        );
        const [inserted] = await tx
          .insert(subjects)
          .values({
            userId,
            name: String(rawSubj.name || 'Subject'),
            code: String(rawSubj.code || ''),
            instructor: String(rawSubj.instructor || ''),
            color: String(rawSubj.color || '#2563EB'),
            credits:
              typeof rawSubj.credits === 'number' && Number.isFinite(rawSubj.credits)
                ? Math.min(10, Math.max(1, Math.round(rawSubj.credits)))
                : 3,
            minAttendance:
              typeof rawSubj.minAttendance === 'number' ? rawSubj.minAttendance : null,
            conductedOffset,
            attendedOffset,
          })
          .returning();
        if (typeof rawSubj.id === 'number') {
          subjectIdMap.set(rawSubj.id, inserted.id);
        }
      }

      for (const rawSlot of backup.timetableSlots || []) {
        const mappedSubjId = subjectIdMap.get(Number(rawSlot.subjectId));
        if (!mappedSubjId) continue;
        const parsedDow =
          rawSlot.dayOfWeek !== null &&
          rawSlot.dayOfWeek !== undefined &&
          rawSlot.dayOfWeek !== ''
            ? Number(rawSlot.dayOfWeek)
            : NaN;
        const dayOfWeek = Number.isFinite(parsedDow)
          ? Math.min(6, Math.max(0, Math.floor(parsedDow)))
          : 1;
        const [inserted] = await tx
          .insert(timetableSlots)
          .values({
            userId,
            subjectId: mappedSubjId,
            dayOfWeek,
            startTime: String(rawSlot.startTime || '09:00'),
            endTime: String(rawSlot.endTime || '10:00'),
            room: String(rawSlot.room || ''),
            sessionType: String(rawSlot.sessionType || 'lecture'),
          })
          .returning();
        if (typeof rawSlot.id === 'number') {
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
        await tx.insert(academicEvents).values({
          userId,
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
        await tx.insert(attendanceRecords).values({
          userId,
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
        await tx.insert(plannedAbsences).values({
          userId,
          date: String(rawPa.date || ''),
          subjectId: mappedSubjId,
          slotId: mappedSlotId,
          reason: String(rawPa.reason || ''),
          status: String(rawPa.status || 'active'),
        });
      }

      for (const rawProd of backup.productivityEvents || []) {
        await tx.insert(productivityEvents).values({
          userId,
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
    });
  } catch (error) {
    console.error('Database transaction failed in restoreUserBackup:', error);
    throw new Error('Failed to restore backup.', { cause: error });
  }
}
