import type {
  AcademicEvent,
  AttendanceRecord,
  AttendanceStatus,
  CalendarSessionInstance,
  DayAbsenceSimulation,
  DaySubjectImpact,
  GeneratedNotification,
  NotificationPreferences,
  PlannedAbsence,
  ProductivityEvent,
  RiskStatus,
  Subject,
  SubjectForecast,
  TimetableSlot,
} from '../types/attendwise.ts';

const EPSILON = 1e-9;

export function parseISODate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

export function formatISODate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalTodayISO(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(dateStr: string, days: number): string {
  const dt = parseISODate(dateStr);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatISODate(dt);
}

export function getDayOfWeek(dateStr: string): number {
  return parseISODate(dateStr).getUTCDay();
}

export function eachDateInRange(startDate: string, endDate: string): string[] {
  if (!startDate || !endDate || startDate > endDate) return [];
  const dates: string[] = [];
  let cursor = startDate;
  let guard = 0;
  while (cursor <= endDate && guard < 400) {
    dates.push(cursor);
    cursor = addDays(cursor, 1);
    guard++;
  }
  return dates;
}

export function calculatePercentage(attended: number, conducted: number): number | null {
  if (conducted <= 0) return null;
  return (attended / conducted) * 100;
}

export function classifyRiskStatus(
  percentage: number | null,
  requiredPercentage: number,
  warningBuffer: number = 5
): RiskStatus {
  if (percentage === null) return 'no_data';
  if (percentage + EPSILON < requiredPercentage) return 'critical';
  if (percentage + EPSILON < requiredPercentage + warningBuffer) return 'warning';
  return 'safe';
}

/**
 * Computes exact minimum consecutive attended classes needed to reach `requiredPercentage`.
 * Returns null if impossible (e.g. 100% required with >= 1 already missed).
 */
export function computeClassesNeededToRecover(
  attended: number,
  conducted: number,
  requiredPercentage: number
): number | null {
  if (conducted <= 0) return 0;
  if (attended * 100 >= requiredPercentage * conducted - EPSILON) return 0;
  if (requiredPercentage >= 100) {
    return attended === conducted ? 0 : null;
  }
  const r = requiredPercentage / 100;
  const raw = (r * conducted - attended) / (1 - r);
  const needed = Math.ceil(raw - EPSILON);
  return Math.max(0, needed);
}

/**
 * Computes max consecutive classes that can be missed immediately without dropping current
 * percentage below `requiredPercentage` (accounting for already planned absences).
 */
export function computeSafeConsecutiveSkipsNow(
  attended: number,
  conducted: number,
  requiredPercentage: number,
  alreadyPlannedAbsences: number = 0
): number {
  if (conducted <= 0 || attended <= 0) return 0;
  if (requiredPercentage <= 0) return 999;
  const r = requiredPercentage / 100;
  if (attended * 100 < requiredPercentage * (conducted + alreadyPlannedAbsences) - EPSILON) {
    return 0;
  }
  const maxTotalConducted = Math.floor(attended / r + EPSILON);
  return Math.max(0, maxTotalConducted - conducted - alreadyPlannedAbsences);
}

/**
 * Computes max additional classes missable across the remaining semester while ending >= requiredPercentage,
 * factoring in `upcomingClassesCount` and `alreadyPlannedAbsences`.
 */
export function computeMaxAdditionalMissableSemester(
  attended: number,
  conducted: number,
  upcomingClassesCount: number,
  alreadyPlannedAbsences: number,
  requiredPercentage: number
): number {
  const totalAtEnd = conducted + upcomingClassesCount;
  if (totalAtEnd <= 0 || upcomingClassesCount <= alreadyPlannedAbsences) return 0;
  const minAttendedAtEnd = Math.ceil((requiredPercentage * totalAtEnd) / 100 - EPSILON);
  const remainingAttendable = Math.max(0, upcomingClassesCount - alreadyPlannedAbsences);
  const maxAttendableWithPlan = attended + remainingAttendable;
  const margin = Math.max(0, maxAttendableWithPlan - minAttendedAtEnd);
  return Math.min(remainingAttendable, margin);
}

export interface DayScheduleContext {
  date: string;
  isHolidayOrExcluded: boolean;
  isSpecialWorkingDay: boolean;
  isWorkingDay: boolean;
  effectiveDayOfWeek: number | null;
  blockingEvents: AcademicEvent[];
  informationalEvents: AcademicEvent[];
}

export function resolveDayScheduleContext(
  date: string,
  workingDays: number[],
  academicEvents: AcademicEvent[],
  semesterStartDate?: string,
  semesterEndDate?: string
): DayScheduleContext {
  const eventsOnDay = academicEvents.filter(
    (ev) => ev.startDate <= date && date <= ev.endDate
  );
  const specialWorking = eventsOnDay.find((ev) => ev.eventType === 'special_working_day');
  const blockingEvents = eventsOnDay.filter(
    (ev) =>
      ev.eventType !== 'special_working_day' &&
      ev.affectsAttendance &&
      ['public_holiday', 'college_holiday', 'semester_holiday', 'vacation', 'exam'].includes(
        ev.eventType
      )
  );
  const informationalEvents = eventsOnDay.filter(
    (ev) => !blockingEvents.includes(ev) && ev.eventType !== 'special_working_day'
  );

  const outsideSemester =
    Boolean(semesterStartDate && date < semesterStartDate) ||
    Boolean(semesterEndDate && date > semesterEndDate);

  if (outsideSemester && !specialWorking) {
    return {
      date,
      isHolidayOrExcluded: blockingEvents.length > 0,
      isSpecialWorkingDay: false,
      isWorkingDay: false,
      effectiveDayOfWeek: null,
      blockingEvents,
      informationalEvents,
    };
  }

  if (specialWorking) {
    const dow =
      specialWorking.substituteDayOfWeek !== null &&
      specialWorking.substituteDayOfWeek !== undefined
        ? specialWorking.substituteDayOfWeek
        : getDayOfWeek(date);
    return {
      date,
      isHolidayOrExcluded: false,
      isSpecialWorkingDay: true,
      isWorkingDay: true,
      effectiveDayOfWeek: dow,
      blockingEvents,
      informationalEvents,
    };
  }

  if (blockingEvents.length > 0) {
    return {
      date,
      isHolidayOrExcluded: true,
      isSpecialWorkingDay: false,
      isWorkingDay: false,
      effectiveDayOfWeek: null,
      blockingEvents,
      informationalEvents,
    };
  }

  const dow = getDayOfWeek(date);
  const isWorking = workingDays.includes(dow);
  return {
    date,
    isHolidayOrExcluded: false,
    isSpecialWorkingDay: false,
    isWorkingDay: isWorking,
    effectiveDayOfWeek: isWorking ? dow : null,
    blockingEvents,
    informationalEvents,
  };
}

export function findMatchingPlannedAbsence(
  date: string,
  subjectId: number,
  slotId: number | null,
  plannedAbsences: PlannedAbsence[]
): PlannedAbsence | null {
  const activeOnDate = plannedAbsences.filter(
    (pa) => pa.status === 'active' && pa.date === date
  );
  if (activeOnDate.length === 0) return null;

  const slotSpecific = activeOnDate.find(
    (pa) => pa.slotId !== null && slotId !== null && pa.slotId === slotId
  );
  if (slotSpecific) return slotSpecific;

  const subjectSpecific = activeOnDate.find(
    (pa) => pa.subjectId === subjectId && pa.slotId === null
  );
  if (subjectSpecific) return subjectSpecific;

  const fullDay = activeOnDate.find(
    (pa) => pa.subjectId === null && pa.slotId === null
  );
  return fullDay || null;
}

export interface EngineInput {
  subjects: Subject[];
  timetableSlots: TimetableSlot[];
  academicEvents: AcademicEvent[];
  attendanceRecords: AttendanceRecord[];
  plannedAbsences: PlannedAbsence[];
  workingDays: number[];
  defaultMinAttendance: number;
  semesterStartDate: string;
  semesterEndDate: string;
  referenceDate: string;
}

export function getEffectiveSessionsForDate(
  date: string,
  input: Pick<
    EngineInput,
    | 'subjects'
    | 'timetableSlots'
    | 'academicEvents'
    | 'attendanceRecords'
    | 'plannedAbsences'
    | 'workingDays'
    | 'semesterStartDate'
    | 'semesterEndDate'
    | 'referenceDate'
  >
): CalendarSessionInstance[] {
  const subjectMap = new Map(input.subjects.map((s) => [s.id, s]));
  const dayCtx = resolveDayScheduleContext(
    date,
    input.workingDays,
    input.academicEvents,
    input.semesterStartDate,
    input.semesterEndDate
  );

  const recordsOnDate = input.attendanceRecords.filter((r) => r.date === date);
  const usedRecordIds = new Set<number>();
  const instances: CalendarSessionInstance[] = [];

  if (dayCtx.isWorkingDay && dayCtx.effectiveDayOfWeek !== null) {
    const slots = input.timetableSlots
      .filter((sl) => sl.dayOfWeek === dayCtx.effectiveDayOfWeek)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));

    for (const slot of slots) {
      const subj = subjectMap.get(slot.subjectId);
      if (!subj) continue;

      const matchedRec =
        recordsOnDate.find((r) => r.slotId === slot.id && !usedRecordIds.has(r.id)) ||
        recordsOnDate.find(
          (r) =>
            r.slotId === null &&
            r.subjectId === slot.subjectId &&
            r.startTime === slot.startTime &&
            !usedRecordIds.has(r.id)
        );

      if (matchedRec) usedRecordIds.add(matchedRec.id);

      const planned =
        date >= input.referenceDate
          ? findMatchingPlannedAbsence(date, subj.id, slot.id, input.plannedAbsences)
          : null;

      let status: AttendanceStatus = 'upcoming';
      if (matchedRec) {
        if (
          matchedRec.status === 'attended' ||
          matchedRec.status === 'missed' ||
          matchedRec.status === 'cancelled'
        ) {
          status = matchedRec.status;
        } else if (planned) {
          status = 'planned_absence';
        } else {
          status = 'upcoming';
        }
      } else if (planned) {
        status = 'planned_absence';
      }

      instances.push({
        key: `${date}-slot-${slot.id}`,
        date,
        subjectId: subj.id,
        subjectName: subj.name,
        subjectCode: subj.code,
        subjectColor: subj.color,
        slotId: slot.id,
        recordId: matchedRec ? matchedRec.id : null,
        startTime: matchedRec ? matchedRec.startTime : slot.startTime,
        endTime: matchedRec ? matchedRec.endTime : slot.endTime,
        room: slot.room,
        sessionType: slot.sessionType,
        status,
        isPlannedAbsent: Boolean(planned) && status === 'planned_absence',
        plannedAbsenceId: planned ? planned.id : null,
        isExtraClass: false,
        verificationMethod: matchedRec ? matchedRec.verificationMethod : 'manual',
        notes: matchedRec ? matchedRec.notes : '',
      });
    }
  }

  for (const rec of recordsOnDate) {
    if (usedRecordIds.has(rec.id)) continue;
    const subj = subjectMap.get(rec.subjectId);
    if (!subj) continue;
    const planned =
      date >= input.referenceDate
        ? findMatchingPlannedAbsence(date, subj.id, rec.slotId, input.plannedAbsences)
        : null;

    const status = (
      ['attended', 'missed', 'cancelled', 'planned_absence', 'upcoming'].includes(rec.status)
        ? rec.status
        : 'upcoming'
    ) as AttendanceStatus;

    instances.push({
      key: `${date}-rec-${rec.id}`,
      date,
      subjectId: subj.id,
      subjectName: subj.name,
      subjectCode: subj.code,
      subjectColor: subj.color,
      slotId: rec.slotId,
      recordId: rec.id,
      startTime: rec.startTime,
      endTime: rec.endTime,
      room: '',
      sessionType: 'extra',
      status: status === 'upcoming' && planned ? 'planned_absence' : status,
      isPlannedAbsent: status === 'upcoming' && Boolean(planned),
      plannedAbsenceId: planned ? planned.id : null,
      isExtraClass: true,
      verificationMethod: rec.verificationMethod,
      notes: rec.notes,
    });
  }

  return instances.sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export function getFutureScheduledSessions(input: EngineInput): CalendarSessionInstance[] {
  const end = input.semesterEndDate || addDays(input.referenceDate, 90);
  const start = input.referenceDate;
  if (start > end) return [];

  const dates = eachDateInRange(start, end);
  const future: CalendarSessionInstance[] = [];

  for (const d of dates) {
    const sessions = getEffectiveSessionsForDate(d, input);
    for (const s of sessions) {
      // Only sessions that have not yet been finalized as attended/missed/cancelled
      if (s.status === 'upcoming' || s.status === 'planned_absence') {
        future.push(s);
      }
    }
  }
  return future;
}

export function computeSubjectForecasts(input: EngineInput): SubjectForecast[] {
  const futureSessions = getFutureScheduledSessions(input);

  return input.subjects.map((subject) => {
    const requiredPercentage =
      subject.minAttendance !== null && subject.minAttendance !== undefined
        ? subject.minAttendance
        : input.defaultMinAttendance;

    const subjectRecords = input.attendanceRecords.filter((r) => r.subjectId === subject.id);
    const recordedAttended = subjectRecords.filter((r) => r.status === 'attended').length;
    const recordedMissed = subjectRecords.filter((r) => r.status === 'missed').length;

    const attended = Math.max(0, (subject.attendedOffset || 0) + recordedAttended);
    const missed = Math.max(0, (subject.conductedOffset || 0) - (subject.attendedOffset || 0)) + recordedMissed;
    const conducted = attended + missed;

    const currentPercentage = calculatePercentage(attended, conducted);
    const status = classifyRiskStatus(currentPercentage, requiredPercentage);

    const subjectFuture = futureSessions.filter((s) => s.subjectId === subject.id);
    const upcomingClassesCount = subjectFuture.length;
    const plannedAbsencesCount = subjectFuture.filter((s) => s.isPlannedAbsent).length;

    const projectedConducted = conducted + upcomingClassesCount;
    const projectedAttended = attended + (upcomingClassesCount - plannedAbsencesCount);
    const projectedPercentage = calculatePercentage(projectedAttended, projectedConducted);
    const projectedStatus = classifyRiskStatus(projectedPercentage, requiredPercentage);

    const maxAdditionalMissableSemester = computeMaxAdditionalMissableSemester(
      attended,
      conducted,
      upcomingClassesCount,
      plannedAbsencesCount,
      requiredPercentage
    );

    const safeConsecutiveSkipsNow = computeSafeConsecutiveSkipsNow(
      attended,
      conducted,
      requiredPercentage,
      plannedAbsencesCount
    );

    const nextClassConducted = conducted + 1;
    const nextClassPct = calculatePercentage(attended, nextClassConducted);
    const wouldNextClassViolateCurrent =
      nextClassPct === null ? false : nextClassPct + EPSILON < requiredPercentage;

    const wouldNextClassViolateSemester = maxAdditionalMissableSemester < 1;

    const classesNeededToRecover = computeClassesNeededToRecover(
      attended,
      conducted,
      requiredPercentage
    );

    const recoveryPossibleWithinSemester =
      classesNeededToRecover !== null && classesNeededToRecover <= upcomingClassesCount;

    return {
      subject,
      requiredPercentage,
      conducted,
      attended,
      missed,
      currentPercentage,
      status,
      upcomingClassesCount,
      plannedAbsencesCount,
      projectedConducted,
      projectedAttended,
      projectedPercentage,
      projectedStatus,
      maxAdditionalMissableSemester,
      safeConsecutiveSkipsNow,
      wouldNextClassViolateCurrent,
      wouldNextClassViolateSemester,
      classesNeededToRecover,
      recoveryPossibleWithinSemester,
      nextScheduledSession: subjectFuture[0] || null,
    };
  });
}

export function computeOverallSummary(forecasts: SubjectForecast[], defaultMinAttendance: number) {
  let totalConducted = 0;
  let totalAttended = 0;
  let totalMissed = 0;
  let totalUpcoming = 0;
  let totalPlannedAbsences = 0;
  let projectedConducted = 0;
  let projectedAttended = 0;

  for (const f of forecasts) {
    totalConducted += f.conducted;
    totalAttended += f.attended;
    totalMissed += f.missed;
    totalUpcoming += f.upcomingClassesCount;
    totalPlannedAbsences += f.plannedAbsencesCount;
    projectedConducted += f.projectedConducted;
    projectedAttended += f.projectedAttended;
  }

  const overallPercentage = calculatePercentage(totalAttended, totalConducted);
  const projectedOverallPercentage = calculatePercentage(projectedAttended, projectedConducted);
  const safeCount = forecasts.filter((f) => f.status === 'safe').length;
  const warningCount = forecasts.filter((f) => f.status === 'warning').length;
  const criticalCount = forecasts.filter((f) => f.status === 'critical').length;

  return {
    totalConducted,
    totalAttended,
    totalMissed,
    totalUpcoming,
    totalPlannedAbsences,
    overallPercentage,
    projectedOverallPercentage,
    overallStatus: classifyRiskStatus(overallPercentage, defaultMinAttendance),
    safeCount,
    warningCount,
    criticalCount,
  };
}

export function simulateDayAbsence(
  targetDate: string,
  input: EngineInput
): DayAbsenceSimulation {
  const dayCtx = resolveDayScheduleContext(
    targetDate,
    input.workingDays,
    input.academicEvents,
    input.semesterStartDate,
    input.semesterEndDate
  );

  const scheduledClasses = getEffectiveSessionsForDate(targetDate, input);
  const forecasts = computeSubjectForecasts(input);
  const forecastMap = new Map(forecasts.map((f) => [f.subject.id, f]));

  const fullDayPlan = input.plannedAbsences.find(
    (pa) =>
      pa.status === 'active' &&
      pa.date === targetDate &&
      pa.subjectId === null &&
      pa.slotId === null
  );

  // Group unfinalized/upcoming sessions on targetDate by subjectId
  const countBySubject = new Map<number, number>();
  const alreadyPlannedCountBySubject = new Map<number, number>();

  for (const sess of scheduledClasses) {
    if (sess.status !== 'upcoming' && sess.status !== 'planned_absence') continue;
    countBySubject.set(sess.subjectId, (countBySubject.get(sess.subjectId) || 0) + 1);
    if (sess.isPlannedAbsent) {
      alreadyPlannedCountBySubject.set(
        sess.subjectId,
        (alreadyPlannedCountBySubject.get(sess.subjectId) || 0) + 1
      );
    }
  }

  const subjectImpacts: DaySubjectImpact[] = [];

  for (const [subjectId, sessionsOnDay] of countBySubject.entries()) {
    const fc = forecastMap.get(subjectId);
    if (!fc) continue;

    const alreadyCountedInPlan = alreadyPlannedCountBySubject.get(subjectId) || 0;
    const additionalMissed = Math.max(0, sessionsOnDay - alreadyCountedInPlan);

    const immediateConducted = fc.conducted + sessionsOnDay;
    const immediateIfMissedPct =
      calculatePercentage(fc.attended, immediateConducted) ?? 0;

    const isFutureOrToday = targetDate >= input.referenceDate;
    const extraConductedNotInFuture = isFutureOrToday ? 0 : sessionsOnDay;
    const totalProjectedConducted = fc.projectedConducted + extraConductedNotInFuture;

    // Semester-end impact if student attends vs misses targetDate
    const projectedIfAttendedAtEnd =
      fc.projectedAttended + alreadyCountedInPlan + extraConductedNotInFuture;
    const projectedIfAttendedPct =
      totalProjectedConducted > 0
        ? (projectedIfAttendedAtEnd / totalProjectedConducted) * 100
        : fc.currentPercentage ?? 0;

    const projectedIfAbsentAtEnd = isFutureOrToday
      ? Math.max(0, fc.projectedAttended - additionalMissed)
      : fc.projectedAttended;
    const projectedIfAbsentPct =
      totalProjectedConducted > 0
        ? (projectedIfAbsentAtEnd / totalProjectedConducted) * 100
        : immediateIfMissedPct;

    const keepsAboveRequiredImmediate =
      immediateIfMissedPct + EPSILON >= fc.requiredPercentage;
    const keepsAboveRequiredSemester =
      projectedIfAbsentPct + EPSILON >= fc.requiredPercentage;

    const riskStatus = classifyRiskStatus(
      Math.min(immediateIfMissedPct, projectedIfAbsentPct),
      fc.requiredPercentage
    );

    const recoveryClassesIfMissed = computeClassesNeededToRecover(
      fc.attended,
      immediateConducted,
      fc.requiredPercentage
    );

    subjectImpacts.push({
      subjectId,
      subjectName: fc.subject.name,
      subjectCode: fc.subject.code,
      subjectColor: fc.subject.color,
      sessionsOnDay,
      requiredPercentage: fc.requiredPercentage,
      currentConducted: fc.conducted,
      currentAttended: fc.attended,
      currentPercentage: fc.currentPercentage,
      immediateIfMissedPct,
      projectedIfAttendedPct,
      projectedIfAbsentPct,
      keepsAboveRequiredImmediate,
      keepsAboveRequiredSemester,
      riskStatus,
      alreadyPlannedAbsent: alreadyCountedInPlan >= sessionsOnDay,
      recoveryClassesIfMissed,
    });
  }

  return {
    date: targetDate,
    isHoliday: dayCtx.isHolidayOrExcluded,
    holidayTitle: dayCtx.blockingEvents[0]?.title || null,
    isWorkingDay: dayCtx.isWorkingDay,
    scheduledClasses,
    subjectImpacts,
    allSafeImmediate: subjectImpacts.every((s) => s.keepsAboveRequiredImmediate),
    allSafeSemester: subjectImpacts.every((s) => s.keepsAboveRequiredSemester),
    hasAnyAtRisk: subjectImpacts.some(
      (s) => !s.keepsAboveRequiredImmediate || !s.keepsAboveRequiredSemester
    ),
    hasFullDayPlannedAbsence: Boolean(fullDayPlan),
    fullDayPlannedAbsenceId: fullDayPlan ? fullDayPlan.id : null,
  };
}

export interface TrackerPlanDraftItem {
  id: string;
  date: string;
  subjectId: number | null;
  slotId: number | null;
  reason: string;
  included: boolean;
}

export interface TrackerEntryEvaluation {
  id: string;
  date: string;
  isPastDate: boolean;
  isHoliday: boolean;
  holidayTitle: string | null;
  isWorkingDay: boolean;
  affectedSessions: CalendarSessionInstance[];
  newlyImpactedCount: number;
  alreadyPlannedCount: number;
}

export interface TrackerSubjectImpact {
  subjectId: number;
  subjectName: string;
  subjectCode: string;
  requiredPercentage: number;
  currentConducted: number;
  currentAttended: number;
  currentPercentage: number | null;
  projectedBeforePct: number | null;
  projectedAfterPct: number | null;
  additionalMissedClasses: number;
  totalPlannedAbsencesAfter: number;
  remainingSafeSkipsAfter: number;
  classesNeededToRecoverAfter: number | null;
  afterProjectedStatus: RiskStatus;
  dropsBelowRequired: boolean;
}

export interface TrackerSimulationResult {
  entryEvaluations: Record<string, TrackerEntryEvaluation>;
  subjectImpacts: TrackerSubjectImpact[];
  totalAffectedClasses: number;
  totalNewlyImpactedClasses: number;
  atRiskSubjectsCount: number;
  allSafe: boolean;
}

export function simulateAbsenceTrackerPlan(
  items: TrackerPlanDraftItem[],
  input: EngineInput
): TrackerSimulationResult {
  const activeItems = items.filter((item) => item.included && /^\d{4}-\d{2}-\d{2}$/.test(item.date));

  const virtualPlans: PlannedAbsence[] = activeItems.map((item, idx) => ({
    id: -1000 - idx,
    date: item.date,
    subjectId: item.subjectId,
    slotId: item.slotId,
    reason: item.reason,
    status: 'active',
  }));

  const baselineForecasts = computeSubjectForecasts(input);
  const afterForecasts = computeSubjectForecasts({
    ...input,
    plannedAbsences: [...input.plannedAbsences, ...virtualPlans],
  });

  const baselineMap = new Map(baselineForecasts.map((f) => [f.subject.id, f]));
  const entryEvaluations: Record<string, TrackerEntryEvaluation> = {};

  // Track unique upcoming session keys touched by active tracker items so totalAffectedClasses doesn't double-count overlaps
  const uniqueTouchedSessionKeys = new Set<string>();
  const uniqueNewlyImpactedKeys = new Set<string>();

  for (const item of items) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.date)) continue;
    const dayCtx = resolveDayScheduleContext(
      item.date,
      input.workingDays,
      input.academicEvents,
      input.semesterStartDate,
      input.semesterEndDate
    );
    const allSessionsOnDay = getEffectiveSessionsForDate(item.date, input);
    const matchingSessions = allSessionsOnDay.filter((sess) => {
      if (sess.status !== 'upcoming' && sess.status !== 'planned_absence') return false;
      if (item.subjectId !== null && sess.subjectId !== item.subjectId) return false;
      if (item.slotId !== null && sess.slotId !== item.slotId) return false;
      return true;
    });

    const isPastDate = item.date < input.referenceDate;
    const alreadyPlannedCount = matchingSessions.filter((s) => s.isPlannedAbsent).length;
    const newlyImpactedCount = isPastDate
      ? 0
      : Math.max(0, matchingSessions.length - alreadyPlannedCount);

    if (item.included && !isPastDate) {
      for (const s of matchingSessions) {
        uniqueTouchedSessionKeys.add(s.key);
        if (!s.isPlannedAbsent) {
          uniqueNewlyImpactedKeys.add(s.key);
        }
      }
    }

    entryEvaluations[item.id] = {
      id: item.id,
      date: item.date,
      isPastDate,
      isHoliday: dayCtx.isHolidayOrExcluded,
      holidayTitle: dayCtx.blockingEvents[0]?.title || null,
      isWorkingDay: dayCtx.isWorkingDay,
      affectedSessions: matchingSessions,
      newlyImpactedCount,
      alreadyPlannedCount,
    };
  }

  const subjectImpacts: TrackerSubjectImpact[] = afterForecasts.map((after) => {
    const before = baselineMap.get(after.subject.id);
    const additionalMissedClasses = Math.max(
      0,
      after.plannedAbsencesCount - (before?.plannedAbsencesCount ?? 0)
    );
    const dropsBelowRequired =
      after.projectedPercentage !== null &&
      after.projectedPercentage + EPSILON < after.requiredPercentage;

    const classesNeededToRecoverAfter = computeClassesNeededToRecover(
      after.projectedAttended,
      after.projectedConducted,
      after.requiredPercentage
    );

    return {
      subjectId: after.subject.id,
      subjectName: after.subject.name,
      subjectCode: after.subject.code,
      requiredPercentage: after.requiredPercentage,
      currentConducted: after.conducted,
      currentAttended: after.attended,
      currentPercentage: after.currentPercentage,
      projectedBeforePct: before?.projectedPercentage ?? after.projectedPercentage,
      projectedAfterPct: after.projectedPercentage,
      additionalMissedClasses,
      totalPlannedAbsencesAfter: after.plannedAbsencesCount,
      remainingSafeSkipsAfter: after.maxAdditionalMissableSemester,
      classesNeededToRecoverAfter,
      afterProjectedStatus: after.projectedStatus,
      dropsBelowRequired,
    };
  });

  const impactedOrRelevant = subjectImpacts.filter(
    (s) => s.additionalMissedClasses > 0 || s.dropsBelowRequired
  );
  const atRiskSubjectsCount = impactedOrRelevant.filter((s) => s.dropsBelowRequired).length;

  return {
    entryEvaluations,
    subjectImpacts,
    totalAffectedClasses: uniqueTouchedSessionKeys.size,
    totalNewlyImpactedClasses: uniqueNewlyImpactedKeys.size,
    atRiskSubjectsCount,
    allSafe: atRiskSubjectsCount === 0,
  };
}


export function isLabSession(
  sess: Pick<CalendarSessionInstance, 'sessionType' | 'subjectName' | 'subjectCode'>
): boolean {
  if (sess.sessionType === 'lab') return true;
  const name = (sess.subjectName || '').toLowerCase();
  const code = (sess.subjectCode || '').toLowerCase();
  return /\b(lab|laboratory|practical|workshop)\b/.test(name) || /\blab\b/.test(code);
}

export function inferSubjectCredits(name: string, code: string = ''): number {
  const combined = `${name} ${code}`.toLowerCase();
  if (
    /\b(1[\s-]?credit|one[\s-]?credit|scr|nss|ncc|yoga|sports|physical\s+education|uhv|aec)\b/.test(
      combined
    )
  ) {
    return 1;
  }
  return 3;
}

export function isOneCreditSubject(subject: Pick<Subject, 'credits'> | undefined): boolean {
  return (subject?.credits ?? 3) === 1;
}

export interface FreeDayCandidate {
  date: string;
  dayName: string;
  reason:
    | 'holiday'
    | 'non_working_day'
    | 'attendance_safe_day'
    | 'blocked_one_credit'
    | 'blocked_lab'
    | 'caution_day';
  eligibleForProductivityLeave: boolean;
  isWorkingDay: boolean;
  isMissingWorkingDayTimetable: boolean;
  scheduledClassCount: number;
  safeToSkipAll: boolean;
  hasOneCredit: boolean;
  hasLab: boolean;
  hasTimetableConfigured: boolean;
  oneCreditSubjectNames: string[];
  labSubjectNames: string[];
  atRiskSubjectNames: string[];
  uninitializedSubjectNames: string[];
  minAfterSkipPct: number | null;
  blockReasonText: string | null;
  subjectNames: string[];
  existingProductivityCount: number;
}

export function findProductivityDays(
  input: EngineInput,
  productivityEvents: ProductivityEvent[],
  horizonDays: number = 21
): FreeDayCandidate[] {
  const start = input.referenceDate;
  const maxEnd = addDays(start, horizonDays);
  const end =
    input.semesterEndDate && input.semesterEndDate < maxEnd
      ? input.semesterEndDate
      : maxEnd;
  const dates = eachDateInRange(start, end);
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const fullDayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const subjectMap = new Map(input.subjects.map((s) => [s.id, s]));
  const hasTimetableConfigured = input.subjects.length > 0 && input.timetableSlots.length > 0;
  const forecasts = computeSubjectForecasts(input);
  const baseTotals = forecasts.reduce(
    (acc, f) => {
      acc.conducted += f.conducted;
      acc.attended += f.attended;
      return acc;
    },
    { conducted: 0, attended: 0 }
  );
  const minOverallThreshold = Math.max(75, input.defaultMinAttendance || 75);

  return dates.map((d) => {
    const sim = simulateDayAbsence(d, input);
    const prodCount = productivityEvents.filter((p) => p.date === d).length;
    const dow = getDayOfWeek(d);

    const activeClasses = sim.scheduledClasses.filter((c) => c.status !== 'cancelled');
    const oneCreditSubjectNames = Array.from(
      new Set(
        activeClasses
          .filter((c) => isOneCreditSubject(subjectMap.get(c.subjectId)))
          .map((c) => c.subjectName)
      )
    );
    const labSubjectNames = Array.from(
      new Set(activeClasses.filter((c) => isLabSession(c)).map((c) => c.subjectName))
    );

    const uninitializedSubjectNames = sim.subjectImpacts
      .filter((s) => s.currentConducted <= 0)
      .map((s) => s.subjectName);

    // Rule 3: Attendance MUST stay >= 75% (and >= subject custom threshold) both immediately & semester-end
    const atRiskSubjectNames = sim.subjectImpacts
      .filter((s) => {
        const floor = Math.max(75, s.requiredPercentage);
        return (
          s.currentConducted <= 0 ||
          s.immediateIfMissedPct + EPSILON < floor ||
          s.projectedIfAbsentPct + EPSILON < floor
        );
      })
      .map((s) => s.subjectName);

    const totalSessionsOnDay = sim.subjectImpacts.reduce((sum, s) => sum + s.sessionsOnDay, 0);
    const overallAfterSkipPct =
      baseTotals.conducted + totalSessionsOnDay > 0
        ? (baseTotals.attended / (baseTotals.conducted + totalSessionsOnDay)) * 100
        : null;
    const overallKeeps75 =
      baseTotals.conducted > 0 &&
      overallAfterSkipPct !== null &&
      overallAfterSkipPct + EPSILON >= minOverallThreshold;

    const minAfterSkipPct =
      sim.subjectImpacts.length > 0
        ? Math.min(...sim.subjectImpacts.map((s) => Math.min(s.immediateIfMissedPct, s.projectedIfAbsentPct)))
        : overallAfterSkipPct;

    const hasOneCredit = oneCreditSubjectNames.length > 0;
    const hasLab = labSubjectNames.length > 0;

    let reason: FreeDayCandidate['reason'] = 'caution_day';
    let eligibleForProductivityLeave = false;
    let isMissingWorkingDayTimetable = false;
    let blockReasonText: string | null = null;

    if (sim.isHoliday && activeClasses.length === 0) {
      reason = 'holiday';
      eligibleForProductivityLeave = true;
    } else if (activeClasses.length === 0) {
      if (sim.isWorkingDay) {
        reason = 'caution_day';
        eligibleForProductivityLeave = false;
        isMissingWorkingDayTimetable = true;
        blockReasonText = !hasTimetableConfigured
          ? 'Set up your subjects and weekly timetable before claiming a college working day as free.'
          : `${fullDayNames[dow]} is marked as a college working day, but no ${dayNames[dow]} classes are entered yet. Add your ${dayNames[dow]} timetable first so you don't accidentally miss classes and drop to 0% attendance.`;
      } else {
        reason = 'non_working_day';
        eligibleForProductivityLeave = true;
      }
    } else if (hasOneCredit) {
      reason = 'blocked_one_credit';
      eligibleForProductivityLeave = false;
      blockReasonText = `Blocked by 1-credit subject: ${oneCreditSubjectNames.join(', ')}.`;
    } else if (hasLab) {
      reason = 'blocked_lab';
      eligibleForProductivityLeave = false;
      blockReasonText = `Blocked by lab session: ${labSubjectNames.join(', ')}.`;
    } else if (
      uninitializedSubjectNames.length === 0 &&
      atRiskSubjectNames.length === 0 &&
      overallKeeps75 &&
      sim.allSafeImmediate &&
      sim.allSafeSemester
    ) {
      reason = 'attendance_safe_day';
      eligibleForProductivityLeave = true;
    } else {
      reason = 'caution_day';
      eligibleForProductivityLeave = false;
      if (uninitializedSubjectNames.length > 0) {
        blockReasonText = `No baseline classes logged yet for ${uninitializedSubjectNames.join(', ')} — skipping drops attendance to 0%.`;
      } else if (atRiskSubjectNames.length > 0) {
        blockReasonText = `Skipping drops ${atRiskSubjectNames.join(', ')} below ${minOverallThreshold}% attendance.`;
      } else {
        blockReasonText = `Overall attendance drops below ${minOverallThreshold}% if skipped.`;
      }
    }

    return {
      date: d,
      dayName: dayNames[dow],
      reason,
      eligibleForProductivityLeave,
      isWorkingDay: sim.isWorkingDay,
      isMissingWorkingDayTimetable,
      scheduledClassCount: activeClasses.length,
      safeToSkipAll: eligibleForProductivityLeave,
      hasOneCredit,
      hasLab,
      hasTimetableConfigured,
      oneCreditSubjectNames,
      labSubjectNames,
      atRiskSubjectNames,
      uninitializedSubjectNames,
      minAfterSkipPct,
      blockReasonText,
      subjectNames: Array.from(new Set(activeClasses.map((c) => c.subjectName))),
      existingProductivityCount: prodCount,
    };
  });
}

export function generateNotifications(
  input: EngineInput,
  forecasts: SubjectForecast[],
  prefs: NotificationPreferences,
  now: Date = new Date()
): GeneratedNotification[] {
  const alerts: GeneratedNotification[] = [];
  const today = input.referenceDate;
  const tomorrow = addDays(today, 1);

  if (prefs.thresholdAlerts) {
    for (const f of forecasts) {
      if (f.status === 'critical' && f.currentPercentage !== null) {
        const neededText =
          f.classesNeededToRecover !== null
            ? `Attend the next ${f.classesNeededToRecover} consecutive ${
                f.classesNeededToRecover === 1 ? 'class' : 'classes'
              } to reach ${f.requiredPercentage}%.`
            : `100% attendance is required and cannot be recovered mathematically.`;
        alerts.push({
          id: `crit-${f.subject.id}`,
          type: 'threshold_critical',
          severity: 'critical',
          title: `${f.subject.name} below ${f.requiredPercentage}%`,
          message: `Warning: Your ${f.subject.name} attendance is currently ${f.currentPercentage.toFixed(
            2
          )}%. ${neededText}`,
          subjectId: f.subject.id,
        });
      } else if (f.status === 'warning' && f.currentPercentage !== null) {
        alerts.push({
          id: `warn-${f.subject.id}`,
          type: 'threshold_warning',
          severity: 'warning',
          title: `${f.subject.name} approaching threshold`,
          message: `${f.subject.name} is at ${f.currentPercentage.toFixed(
            2
          )}% (${f.safeConsecutiveSkipsNow} consecutive safe skip${
            f.safeConsecutiveSkipsNow === 1 ? '' : 's'
          } remaining right now).`,
          subjectId: f.subject.id,
        });
      }
    }
  }

  if (prefs.plannedAbsenceWarnings) {
    const activeFuturePlans = input.plannedAbsences.filter(
      (pa) => pa.status === 'active' && pa.date >= today
    );
    const uniqueDates = Array.from(new Set(activeFuturePlans.map((p) => p.date))).slice(0, 5);
    for (const d of uniqueDates) {
      const sim = simulateDayAbsence(d, input);
      const atRiskNames = sim.subjectImpacts
        .filter((s) => !s.keepsAboveRequiredImmediate || !s.keepsAboveRequiredSemester)
        .map((s) => s.subjectName);
      if (atRiskNames.length > 0) {
        alerts.push({
          id: `plan-warn-${d}`,
          type: 'planned_absence_warning',
          severity: 'warning',
          title: `Planned absence risk on ${d}`,
          message: `You have ${sim.scheduledClasses.length} scheduled class${
            sim.scheduledClasses.length === 1 ? '' : 'es'
          } on ${d}. Your planned absence may affect ${atRiskNames.join(', ')} attendance.`,
          date: d,
        });
      }
    }
  }

  if (prefs.holidayAlerts) {
    const nextWeek = addDays(today, 7);
    const holidays = input.academicEvents.filter(
      (ev) =>
        ['public_holiday', 'college_holiday', 'semester_holiday', 'vacation'].includes(
          ev.eventType
        ) &&
        ev.endDate >= today &&
        ev.startDate <= nextWeek
    );
    for (const h of holidays) {
      alerts.push({
        id: `hol-${h.id}`,
        type: 'holiday_alert',
        severity: 'info',
        title: `Upcoming holiday: ${h.title}`,
        message: `${h.title} (${h.startDate}${
          h.endDate !== h.startDate ? ` to ${h.endDate}` : ''
        }) is excluded from conducted class projections.`,
        date: h.startDate,
      });
    }
  }

  if (prefs.examReminders) {
    const twoWeeks = addDays(today, 14);
    const exams = input.academicEvents.filter(
      (ev) =>
        ['exam', 'internal_assessment'].includes(ev.eventType) &&
        ev.endDate >= today &&
        ev.startDate <= twoWeeks
    );
    for (const ex of exams) {
      alerts.push({
        id: `exam-${ex.id}`,
        type: 'exam_reminder',
        severity: 'info',
        title: `${ex.eventType === 'exam' ? 'Exam' : 'Assessment'}: ${ex.title}`,
        message: `Scheduled starting ${ex.startDate}. Check subject eligibility before planning any absences.`,
        date: ex.startDate,
      });
    }
  }

  if (prefs.upcomingReminders) {
    const todayClasses = getEffectiveSessionsForDate(today, input);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    for (const cls of todayClasses) {
      if (cls.status !== 'upcoming' && cls.status !== 'planned_absence') continue;
      const [hh, mm] = cls.startTime.split(':').map(Number);
      const startMins = (hh || 0) * 60 + (mm || 0);
      const diff = startMins - nowMinutes;
      if (diff >= 0 && diff <= prefs.reminderMinutesBefore) {
        alerts.push({
          id: `up-${cls.key}`,
          type: 'upcoming_class',
          severity: 'info',
          title: `${cls.subjectName} starts in ${diff} min`,
          message: `Scheduled ${cls.startTime}–${cls.endTime}${cls.room ? ` in ${cls.room}` : ''}.`,
          date: today,
          subjectId: cls.subjectId,
        });
      }
    }

    const tmrwClasses = getEffectiveSessionsForDate(tomorrow, input);
    if (tmrwClasses.length > 0 && prefs.plannedAbsenceWarnings) {
      const tmrwPlan = input.plannedAbsences.some(
        (p) => p.status === 'active' && p.date === tomorrow
      );
      if (tmrwPlan && !alerts.some((a) => a.id === `plan-warn-${tomorrow}`)) {
        const sim = simulateDayAbsence(tomorrow, input);
        const affected = sim.subjectImpacts
          .filter((s) => !s.keepsAboveRequiredImmediate)
          .map((s) => s.subjectName);
        if (affected.length > 0) {
          alerts.push({
            id: `tmrw-plan-${tomorrow}`,
            type: 'planned_absence_warning',
            severity: 'warning',
            title: `Tomorrow's planned absence impact`,
            message: `Tomorrow you have ${tmrwClasses.length} scheduled classes. Your planned absence may affect ${affected.join(
              ' and '
            )} attendance.`,
            date: tomorrow,
          });
        }
      }
    }
  }

  if (prefs.attendanceConfirmation) {
    const todayClasses = getEffectiveSessionsForDate(today, input);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const unconfirmedPastToday = todayClasses.filter((cls) => {
      if (cls.status !== 'upcoming') return false;
      const [hh, mm] = cls.endTime.split(':').map(Number);
      const endMins = (hh || 0) * 60 + (mm || 0);
      return nowMinutes > endMins;
    });
    if (unconfirmedPastToday.length > 0) {
      alerts.push({
        id: `confirm-today-${today}`,
        type: 'attendance_confirmation',
        severity: 'info',
        title: `Confirm today's attendance (${unconfirmedPastToday.length})`,
        message: `You have ${unconfirmedPastToday.length} completed class${
          unconfirmedPastToday.length === 1 ? '' : 'es'
        } today awaiting attendance confirmation.`,
        date: today,
      });
    }
  }

  return alerts;
}

export interface MultiWeekEntry {
  weekIndex: number;
  startDate: string;
  endDate: string;
  scheduledSessions: Array<{
    date: string;
    subjectId: number;
    subjectName: string;
    slotId: number | null;
  }>;
  holidayCount: number;
  plannedSkips: number;
  isFullLeaveWeek: boolean;
  baselineAttended: number;
  baselineConducted: number;
  baselinePct: number | null;
  simulatedAttended: number;
  simulatedConducted: number;
  simulatedPct: number | null;
}

export interface MultiWeekSubjectSummary {
  subjectId: number;
  subjectName: string;
  subjectColor: string;
  requiredPercentage: number;
  currentAttended: number;
  currentConducted: number;
  scheduledInHorizon: number;
  estimatedSkips: number;
  baselineEndPct: number | null;
  simulatedEndPct: number | null;
  status: RiskStatus;
}

export interface MultiWeekSimulationResult {
  weeks: MultiWeekEntry[];
  subjects: MultiWeekSubjectSummary[];
  finalBaselinePct: number | null;
  finalSimulatedPct: number | null;
  totalScheduledClasses: number;
  totalPlannedSkips: number;
  overallStatus: RiskStatus;
  leaveDatesForBatch: Array<{ date: string; reason: string }>;
}

/**
 * Pure deterministic multi-week attendance simulator using the user's real timetable,
 * academic holidays, existing records, and per-week skip sliders/leave toggles.
 */
export function simulateMultiWeekPlan(
  input: EngineInput,
  weekCount: number,
  skipsByWeek: Record<number, number>,
  leaveWeeks: Record<number, boolean>,
  requiredThreshold: number
): MultiWeekSimulationResult {
  const safeWeeks = Math.max(1, Math.min(20, Math.round(weekCount)));
  const startBase = input.referenceDate;

  let totalCurrentAttended = 0;
  let totalCurrentConducted = 0;
  const subjectStats = new Map<
    number,
    {
      id: number;
      name: string;
      color: string;
      required: number;
      attended: number;
      conducted: number;
      scheduled: number;
      skips: number;
    }
  >();

  const currentForecasts = computeSubjectForecasts(input);
  for (const f of currentForecasts) {
    totalCurrentAttended += f.attended;
    totalCurrentConducted += f.conducted;
    subjectStats.set(f.subject.id, {
      id: f.subject.id,
      name: f.subject.name,
      color: f.subject.color,
      required: f.requiredPercentage,
      attended: f.attended,
      conducted: f.conducted,
      scheduled: 0,
      skips: 0,
    });
  }

  let runningBaseAttended = totalCurrentAttended;
  let runningBaseConducted = totalCurrentConducted;
  let runningSimAttended = totalCurrentAttended;
  let runningSimConducted = totalCurrentConducted;

  const weeks: MultiWeekEntry[] = [];
  const leaveDatesForBatch: Array<{ date: string; reason: string }> = [];
  let totalScheduledClasses = 0;
  let totalPlannedSkips = 0;

  for (let w = 0; w < safeWeeks; w++) {
    const startDate = addDays(startBase, w * 7);
    const endDate = addDays(startDate, 6);
    const dates = eachDateInRange(startDate, endDate);
    const scheduledSessions: MultiWeekEntry['scheduledSessions'] = [];
    let holidayCount = 0;

    for (const d of dates) {
      const ctx = resolveDayScheduleContext(
        d,
        input.workingDays,
        input.academicEvents,
        '',
        ''
      );
      if (ctx.isHolidayOrExcluded) {
        holidayCount++;
        continue;
      }
      if (!ctx.isWorkingDay || ctx.effectiveDayOfWeek === null) continue;
      const slots = input.timetableSlots.filter(
        (s) => s.dayOfWeek === ctx.effectiveDayOfWeek
      );
      for (const s of slots) {
        const subj = subjectStats.get(s.subjectId);
        if (!subj) continue;
        scheduledSessions.push({
          date: d,
          subjectId: s.subjectId,
          subjectName: subj.name,
          slotId: s.id,
        });
      }
    }

    const weekClassCount = scheduledSessions.length;
    totalScheduledClasses += weekClassCount;

    const isFullLeaveWeek = Boolean(leaveWeeks[w]);
    const requestedSkips = isFullLeaveWeek
      ? weekClassCount
      : Math.max(0, Math.min(weekClassCount, skipsByWeek[w] ?? 0));
    totalPlannedSkips += requestedSkips;

    if (isFullLeaveWeek) {
      const uniqueDates = Array.from(new Set(scheduledSessions.map((s) => s.date)));
      for (const dt of uniqueDates) {
        leaveDatesForBatch.push({
          date: dt,
          reason: `Week ${w + 1} planned leave (multi-week simulator)`,
        });
      }
    }

    // Distribute skips proportionally across sessions in the week
    for (let i = 0; i < scheduledSessions.length; i++) {
      const st = subjectStats.get(scheduledSessions[i].subjectId);
      if (!st) continue;
      st.scheduled += 1;
      const shouldSkip =
        requestedSkips >= weekClassCount ||
        (requestedSkips > 0 &&
          Math.floor(((i + 1) * requestedSkips) / weekClassCount) >
            Math.floor((i * requestedSkips) / weekClassCount));
      if (shouldSkip) {
        st.skips += 1;
      }
    }

    runningBaseConducted += weekClassCount;
    runningBaseAttended += weekClassCount;

    runningSimConducted += weekClassCount;
    runningSimAttended += Math.max(0, weekClassCount - requestedSkips);

    weeks.push({
      weekIndex: w,
      startDate,
      endDate,
      scheduledSessions,
      holidayCount,
      plannedSkips: requestedSkips,
      isFullLeaveWeek,
      baselineAttended: runningBaseAttended,
      baselineConducted: runningBaseConducted,
      baselinePct: calculatePercentage(runningBaseAttended, runningBaseConducted),
      simulatedAttended: runningSimAttended,
      simulatedConducted: runningSimConducted,
      simulatedPct: calculatePercentage(runningSimAttended, runningSimConducted),
    });
  }

  const subjects: MultiWeekSubjectSummary[] = Array.from(subjectStats.values()).map((st) => {
    const basePct = calculatePercentage(st.attended + st.scheduled, st.conducted + st.scheduled);
    const simPct = calculatePercentage(
      st.attended + Math.max(0, st.scheduled - st.skips),
      st.conducted + st.scheduled
    );
    return {
      subjectId: st.id,
      subjectName: st.name,
      subjectColor: st.color,
      requiredPercentage: st.required,
      currentAttended: st.attended,
      currentConducted: st.conducted,
      scheduledInHorizon: st.scheduled,
      estimatedSkips: st.skips,
      baselineEndPct: basePct,
      simulatedEndPct: simPct,
      status: classifyRiskStatus(simPct, st.required),
    };
  });

  const finalBaselinePct = calculatePercentage(runningBaseAttended, runningBaseConducted);
  const finalSimulatedPct = calculatePercentage(runningSimAttended, runningSimConducted);

  return {
    weeks,
    subjects,
    finalBaselinePct,
    finalSimulatedPct,
    totalScheduledClasses,
    totalPlannedSkips,
    overallStatus: classifyRiskStatus(finalSimulatedPct, requiredThreshold),
    leaveDatesForBatch,
  };
}

