import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculatePercentage,
  classifyRiskStatus,
  computeClassesNeededToRecover,
  computeMaxAdditionalMissableSemester,
  computeSafeConsecutiveSkipsNow,
  computeSubjectForecasts,
  findProductivityDays,
  generateNotifications,
  getEffectiveSessionsForDate,
  simulateAbsenceTrackerPlan,
  simulateDayAbsence,
  simulateMultiWeekPlan,
} from '../attendanceEngine.ts';
import type { EngineInput } from '../attendanceEngine.ts';
import { DEFAULT_NOTIFICATION_PREFS } from '../../types/attendwise.ts';
import type { Subject, TimetableSlot } from '../../types/attendwise.ts';

function makeBaseInput(overrides: Partial<EngineInput> = {}): EngineInput {
  const subjects: Subject[] = [
    {
      id: 1,
      name: 'Java Programming',
      code: 'CS301',
      instructor: 'Dr. Rao',
      color: '#2563EB',
      credits: 3,
      minAttendance: null,
      conductedOffset: 40,
      attendedOffset: 32,
    },
    {
      id: 2,
      name: 'Computer Networks',
      code: 'CS302',
      instructor: 'Prof. Nair',
      color: '#0D9488',
      credits: 3,
      minAttendance: null,
      conductedOffset: 35,
      attendedOffset: 24,
    },
    {
      id: 3,
      name: 'Operating Systems',
      code: 'CS303',
      instructor: 'Dr. Patel',
      color: '#7C3AED',
      credits: 3,
      minAttendance: 80, // Subject-specific rule
      conductedOffset: 30,
      attendedOffset: 25,
    },
  ];

  // 2026-12-07 is a Monday (dayOfWeek = 1)
  const timetableSlots: TimetableSlot[] = [
    { id: 101, subjectId: 1, dayOfWeek: 1, startTime: '09:00', endTime: '10:00', room: 'A101', sessionType: 'lecture' },
    { id: 102, subjectId: 2, dayOfWeek: 1, startTime: '11:30', endTime: '12:30', room: 'A102', sessionType: 'lecture' },
    { id: 103, subjectId: 3, dayOfWeek: 1, startTime: '13:30', endTime: '14:30', room: 'A103', sessionType: 'lecture' },
    { id: 104, subjectId: 1, dayOfWeek: 3, startTime: '09:00', endTime: '10:00', room: 'A101', sessionType: 'lecture' },
  ];

  return {
    subjects,
    timetableSlots,
    academicEvents: [],
    attendanceRecords: [],
    plannedAbsences: [],
    workingDays: [1, 2, 3, 4, 5],
    defaultMinAttendance: 75,
    semesterStartDate: '2026-08-01',
    semesterEndDate: '2026-12-18',
    referenceDate: '2026-12-07',
    ...overrides,
  };
}

test('Attendance exactly at 75% allows 0 immediate skips and needs 0 recovery classes', () => {
  const pct = calculatePercentage(30, 40);
  assert.equal(pct, 75);
  assert.equal(classifyRiskStatus(pct, 75), 'warning'); // Within 5% warning band
  assert.equal(computeClassesNeededToRecover(30, 40, 75), 0);
  assert.equal(computeSafeConsecutiveSkipsNow(30, 40, 75), 0);
});

test('Attendance above 75% (32/40 = 80%) calculates safe immediate skips and semester margin', () => {
  const pct = calculatePercentage(32, 40);
  assert.equal(pct, 80);
  assert.equal(classifyRiskStatus(pct, 75), 'safe');
  // 32 / 0.75 = 42.66 -> floor 42 -> 2 skips right now (32/42=76.19%, 32/43=74.42%)
  assert.equal(computeSafeConsecutiveSkipsNow(32, 40, 75), 2);
  // With 4 upcoming classes (total 44, min attended = ceil(0.75*44)=33, max attendable = 36 => 3 skips across semester)
  assert.equal(computeMaxAdditionalMissableSemester(32, 40, 4, 0, 75), 3);
});

test('Attendance below 75% (24/35 = 68.57%) computes exact recovery classes', () => {
  const pct = calculatePercentage(24, 35);
  assert.ok(pct !== null && Math.abs(pct - 68.5714) < 0.01);
  assert.equal(classifyRiskStatus(pct, 75), 'critical');
  // (24 + 9) / (35 + 9) = 33 / 44 = 75%
  assert.equal(computeClassesNeededToRecover(24, 35, 75), 9);
  assert.equal(computeSafeConsecutiveSkipsNow(24, 35, 75), 0);
});

test('No classes conducted yet never falsely reports attendance-safe', () => {
  const input = makeBaseInput({
    subjects: [
      {
        id: 10,
        name: 'Algorithms',
        code: 'CS401',
        instructor: '',
        color: '#2563EB',
        credits: 3,
        minAttendance: null,
        conductedOffset: 0,
        attendedOffset: 0,
      },
    ],
    timetableSlots: [],
  });
  const [fc] = computeSubjectForecasts(input);
  assert.equal(fc.currentPercentage, null);
  assert.equal(fc.status, 'no_data');
  assert.equal(fc.maxAdditionalMissableSemester, 0);
});

test('Different subjects support different minimum attendance rules (e.g. 80% for OS)', () => {
  const input = makeBaseInput();
  const forecasts = computeSubjectForecasts(input);
  const os = forecasts.find((f) => f.subject.id === 3)!;
  assert.equal(os.requiredPercentage, 80);
  // OS is 25/30 = 83.33%. With 80% required: 25/0.8 = 31.25 -> 1 immediate skip
  assert.equal(os.safeConsecutiveSkipsNow, 1);
});

test('College holidays exclude scheduled classes from future projections', () => {
  const base = makeBaseInput();
  const baseForecast = computeSubjectForecasts(base).find((f) => f.subject.id === 1)!;

  const withHoliday = makeBaseInput({
    academicEvents: [
      {
        id: 1,
        title: 'Founders Day',
        eventType: 'college_holiday',
        startDate: '2026-12-07',
        endDate: '2026-12-07',
        affectsAttendance: true,
        substituteDayOfWeek: null,
        description: '',
      },
    ],
  });
  const holidaySessions = getEffectiveSessionsForDate('2026-12-07', withHoliday);
  assert.equal(holidaySessions.length, 0);

  const holidayForecast = computeSubjectForecasts(withHoliday).find((f) => f.subject.id === 1)!;
  assert.equal(holidayForecast.upcomingClassesCount, baseForecast.upcomingClassesCount - 1);
});

test('Special working day on Saturday with substitute Monday timetable adds scheduled classes', () => {
  // 2026-12-12 is Saturday (dayOfWeek = 6, normally non-working)
  const base = makeBaseInput();
  assert.equal(getEffectiveSessionsForDate('2026-12-12', base).length, 0);

  const withSpecial = makeBaseInput({
    academicEvents: [
      {
        id: 2,
        title: 'Saturday Working (Monday Timetable)',
        eventType: 'special_working_day',
        startDate: '2026-12-12',
        endDate: '2026-12-12',
        affectsAttendance: true,
        substituteDayOfWeek: 1,
        description: '',
      },
    ],
  });
  const sessions = getEffectiveSessionsForDate('2026-12-12', withSpecial);
  assert.equal(sessions.length, 3);
  assert.equal(sessions[0].subjectName, 'Java Programming');
});

test('Cancelled classes are excluded from conducted and future upcoming classes', () => {
  const base = makeBaseInput();
  const baseJava = computeSubjectForecasts(base).find((f) => f.subject.id === 1)!;

  const withCancelled = makeBaseInput({
    attendanceRecords: [
      {
        id: 50,
        subjectId: 1,
        slotId: 101,
        date: '2026-12-07',
        startTime: '09:00',
        endTime: '10:00',
        status: 'cancelled',
        verificationMethod: 'manual',
        notes: 'Prof out of town',
      },
    ],
  });
  const cancelledJava = computeSubjectForecasts(withCancelled).find((f) => f.subject.id === 1)!;
  assert.equal(cancelledJava.conducted, baseJava.conducted);
  assert.equal(cancelledJava.upcomingClassesCount, baseJava.upcomingClassesCount - 1);
});

test('Full-day absence simulation warns on at-risk subjects and keeps planned absences separate from actual attendance', () => {
  const withPlan = makeBaseInput({
    plannedAbsences: [
      {
        id: 77,
        date: '2026-12-07',
        subjectId: null,
        slotId: null,
        reason: 'Hackathon travel',
        status: 'active',
      },
    ],
  });

  // Actual conducted/missed must NOT be mutated by planned absence
  const forecasts = computeSubjectForecasts(withPlan);
  const java = forecasts.find((f) => f.subject.id === 1)!;
  assert.equal(java.conducted, 40);
  assert.equal(java.attended, 32);
  assert.equal(java.missed, 8);
  assert.equal(java.plannedAbsencesCount, 1);

  const sim = simulateDayAbsence('2026-12-07', withPlan);
  assert.equal(sim.hasFullDayPlannedAbsence, true);
  assert.equal(sim.subjectImpacts.length, 3);
  const cnImpact = sim.subjectImpacts.find((s) => s.subjectId === 2)!;
  assert.equal(cnImpact.keepsAboveRequiredImmediate, false);
  assert.equal(sim.hasAnyAtRisk, true);
});

test('Cancelling a planned absence restores projected attendance', () => {
  const activePlan = makeBaseInput({
    plannedAbsences: [
      { id: 88, date: '2026-12-07', subjectId: 1, slotId: 101, reason: 'Errand', status: 'active' },
    ],
  });
  const cancelledPlan = makeBaseInput({
    plannedAbsences: [
      { id: 88, date: '2026-12-07', subjectId: 1, slotId: 101, reason: 'Errand', status: 'cancelled' },
    ],
  });
  const f1 = computeSubjectForecasts(activePlan).find((f) => f.subject.id === 1)!;
  const f2 = computeSubjectForecasts(cancelledPlan).find((f) => f.subject.id === 1)!;
  assert.equal(f1.plannedAbsencesCount, 1);
  assert.equal(f2.plannedAbsencesCount, 0);
  assert.ok((f2.projectedPercentage ?? 0) > (f1.projectedPercentage ?? 0));
});

test('Manual attendance correction and semester ending edge cases', () => {
  const endingToday = makeBaseInput({
    semesterEndDate: '2026-12-07',
    attendanceRecords: [
      {
        id: 99,
        subjectId: 1,
        slotId: 101,
        date: '2026-12-07',
        startTime: '09:00',
        endTime: '10:00',
        status: 'attended',
        verificationMethod: 'manual',
        notes: 'Confirmed present',
      },
    ],
  });
  const java = computeSubjectForecasts(endingToday).find((f) => f.subject.id === 1)!;
  assert.equal(java.conducted, 41);
  assert.equal(java.attended, 33);
  assert.equal(java.upcomingClassesCount, 0);
  assert.equal(java.maxAdditionalMissableSemester, 0);
});

test('Day absence simulation does not double-count already finalized sessions on referenceDate', () => {
  const input = makeBaseInput({
    attendanceRecords: [
      {
        id: 101,
        subjectId: 1,
        slotId: 101,
        date: '2026-12-07',
        startTime: '09:00',
        endTime: '10:00',
        status: 'attended',
        verificationMethod: 'manual',
        notes: 'Already attended morning class',
      },
    ],
  });

  const sim = simulateDayAbsence('2026-12-07', input);
  // Java on 2026-12-07 was already attended, so simulating missing 2026-12-07 must exclude it
  const javaImpact = sim.subjectImpacts.find((s) => s.subjectId === 1);
  assert.equal(javaImpact, undefined);
  assert.equal(sim.subjectImpacts.length, 2);
});

test('simulateAbsenceTrackerPlan computes cumulative multi-day impact, skips holidays, and respects included toggle', () => {
  const input = makeBaseInput({
    academicEvents: [
      {
        id: 10,
        title: 'Midweek Holiday',
        eventType: 'college_holiday',
        startDate: '2026-12-09', // Wednesday
        endDate: '2026-12-09',
        affectsAttendance: true,
        substituteDayOfWeek: null,
        description: '',
      },
    ],
  });

  const sim = simulateAbsenceTrackerPlan(
    [
      {
        id: 'row-mon-java',
        date: '2026-12-07', // Monday: Java only
        subjectId: 1,
        slotId: null,
        reason: 'Dentist',
        included: true,
      },
      {
        id: 'row-wed-holiday',
        date: '2026-12-09', // Wednesday holiday: 0 classes
        subjectId: null,
        slotId: null,
        reason: 'Holiday test',
        included: true,
      },
      {
        id: 'row-next-mon-full',
        date: '2026-12-14', // Next Monday: Java + CN + OS (3 classes), unchecked
        subjectId: null,
        slotId: null,
        reason: 'Unchecked draft',
        included: false,
      },
    ],
    input
  );

  assert.equal(sim.entryEvaluations['row-mon-java'].affectedSessions.length, 1);
  assert.equal(sim.entryEvaluations['row-wed-holiday'].isHoliday, true);
  assert.equal(sim.entryEvaluations['row-wed-holiday'].affectedSessions.length, 0);
  // Only row-mon-java is included and non-holiday (1 Java class)
  assert.equal(sim.totalAffectedClasses, 1);

  const javaImpact = sim.subjectImpacts.find((s) => s.subjectId === 1)!;
  assert.equal(javaImpact.additionalMissedClasses, 1);
  const cnImpact = sim.subjectImpacts.find((s) => s.subjectId === 2)!;
  assert.equal(cnImpact.additionalMissedClasses, 0);
});

test('findProductivityDays strictly blocks 1-credit subjects, labs, days below 75%, extra classes on weekends, and unconfigured working days', () => {
  const subjects: Subject[] = [
    {
      id: 1,
      name: 'Data Structures',
      code: 'CS301',
      instructor: 'Prof. A',
      color: '#2563EB',
      credits: 4,
      minAttendance: null,
      conductedOffset: 20,
      attendedOffset: 18, // 90% - plenty above 75%
    },
    {
      id: 2,
      name: 'Social Connect and Responsibility',
      code: 'SCR101',
      instructor: 'Prof. B',
      color: '#10B981',
      credits: 1, // Rule 1: 1-credit subject!
      minAttendance: null,
      conductedOffset: 20,
      attendedOffset: 20, // 100%, yet MUST still be blocked!
    },
    {
      id: 3,
      name: 'Python Programming Lab',
      code: 'CSL302',
      instructor: 'Prof. C',
      color: '#FCA709',
      credits: 2,
      minAttendance: null,
      conductedOffset: 20,
      attendedOffset: 20,
    },
  ];

  // Reference 2026-12-07 (Mon): Java/DS only (90%) -> safe
  // Tue 2026-12-08: 1-credit subject scheduled -> blocked_one_credit
  // Wed 2026-12-09: Lab scheduled -> blocked_lab
  // Sun 2026-12-13: manual extra class -> NEVER Free Day!
  const timetableSlots: TimetableSlot[] = [
    { id: 1, subjectId: 1, dayOfWeek: 1, startTime: '09:00', endTime: '10:00', room: 'A1', sessionType: 'lecture' },
    { id: 2, subjectId: 2, dayOfWeek: 2, startTime: '10:00', endTime: '11:00', room: 'A2', sessionType: 'lecture' },
    { id: 3, subjectId: 3, dayOfWeek: 3, startTime: '14:00', endTime: '16:00', room: 'L1', sessionType: 'lab' },
  ];

  const input = makeBaseInput({
    subjects,
    timetableSlots,
    attendanceRecords: [
      {
        id: 500,
        subjectId: 1,
        slotId: null,
        date: '2026-12-13', // Sunday extra class
        startTime: '10:00',
        endTime: '11:00',
        status: 'upcoming',
        verificationMethod: 'manual',
        notes: 'Extra Sunday class',
      },
    ],
  });

  const days = findProductivityDays(input, [], 7);
  const mon = days.find((d) => d.date === '2026-12-07')!;
  const tue = days.find((d) => d.date === '2026-12-08')!;
  const wed = days.find((d) => d.date === '2026-12-09')!;
  const thu = days.find((d) => d.date === '2026-12-10')!;
  const sun = days.find((d) => d.date === '2026-12-13')!;

  const sat = days.find((d) => d.date === '2026-12-12')!;

  assert.equal(mon.reason, 'attendance_safe_day');
  assert.equal(mon.eligibleForProductivityLeave, true);

  assert.equal(tue.reason, 'blocked_one_credit');
  assert.equal(tue.eligibleForProductivityLeave, false);
  assert.equal(tue.hasOneCredit, true);

  assert.equal(wed.reason, 'blocked_lab');
  assert.equal(wed.eligibleForProductivityLeave, false);
  assert.equal(wed.hasLab, true);

  // Thursday is a working weekday with no timetable slots entered yet -> NEVER claim Free Day!
  assert.equal(thu.reason, 'caution_day');
  assert.equal(thu.eligibleForProductivityLeave, false);
  assert.equal(thu.isMissingWorkingDayTimetable, true);

  // Saturday is a non-working weekend day with no extra class -> genuine weekend off
  assert.equal(sat.reason, 'non_working_day');
  assert.equal(sat.eligibleForProductivityLeave, true);

  // Sunday has an upcoming extra class -> must NEVER show as non_working_day / Free Day!
  assert.notEqual(sun.reason, 'non_working_day');
  assert.equal(sun.scheduledClassCount, 1);

  // When no timetable is configured yet, college working days must NOT falsely be marked Free Day
  const unconfigured = makeBaseInput({ subjects: [], timetableSlots: [] });
  const unconfDays = findProductivityDays(unconfigured, [], 3);
  const unconfMon = unconfDays.find((d) => d.date === '2026-12-07')!;
  assert.equal(unconfMon.reason, 'caution_day');
  assert.equal(unconfMon.eligibleForProductivityLeave, false);
});

test('simulateDayAbsence does not double-penalize past unfinalized dates', () => {
  // referenceDate is 2026-12-07 (Mon); 2026-12-02 is prior Wed (Java class slot 104)
  const input = makeBaseInput();
  const baseJava = computeSubjectForecasts(input).find((f) => f.subject.id === 1)!;
  const sim = simulateDayAbsence('2026-12-02', input);
  const javaImpact = sim.subjectImpacts.find((s) => s.subjectId === 1)!;

  const expectedAbsentPct = (baseJava.projectedAttended / (baseJava.projectedConducted + 1)) * 100;
  const expectedAttendPct =
    ((baseJava.projectedAttended + 1) / (baseJava.projectedConducted + 1)) * 100;
  assert.ok(Math.abs(javaImpact.projectedIfAbsentPct - expectedAbsentPct) < 1e-6);
  assert.ok(Math.abs(javaImpact.projectedIfAttendedPct - expectedAttendPct) < 1e-6);
});

test('generateNotifications does not emit duplicate alerts for tomorrow planned absence', () => {
  // 2026-12-08 is Tuesday; add a Tuesday slot for CN (24/35 = 68.57%, critical)
  const input = makeBaseInput({
    timetableSlots: [
      ...makeBaseInput().timetableSlots,
      { id: 105, subjectId: 2, dayOfWeek: 2, startTime: '09:00', endTime: '10:00', room: 'A102', sessionType: 'lecture' },
    ],
    plannedAbsences: [
      { id: 91, date: '2026-12-08', subjectId: 2, slotId: 105, reason: 'Appointment', status: 'active' },
    ],
  });
  const forecasts = computeSubjectForecasts(input);
  const alerts = generateNotifications(input, forecasts, {
    ...DEFAULT_NOTIFICATION_PREFS,
    upcomingReminders: true,
    plannedAbsenceWarnings: true,
  });
  const tmrwPlanAlerts = alerts.filter(
    (a) => a.type === 'planned_absence_warning' && a.date === '2026-12-08'
  );
  assert.equal(tmrwPlanAlerts.length, 1);
});

test('simulateMultiWeekPlan distributes skips across subjects instead of front-loading Monday', () => {
  const input = makeBaseInput({
    timetableSlots: [
      { id: 1, subjectId: 1, dayOfWeek: 1, startTime: '09:00', endTime: '10:00', room: 'A1', sessionType: 'lecture' },
      { id: 2, subjectId: 1, dayOfWeek: 1, startTime: '10:00', endTime: '11:00', room: 'A1', sessionType: 'lecture' },
      { id: 3, subjectId: 2, dayOfWeek: 3, startTime: '09:00', endTime: '10:00', room: 'A2', sessionType: 'lecture' },
      { id: 4, subjectId: 3, dayOfWeek: 5, startTime: '09:00', endTime: '10:00', room: 'A3', sessionType: 'lecture' },
    ],
  });
  const res = simulateMultiWeekPlan(input, 1, { 0: 2 }, {}, 75);
  assert.equal(res.totalPlannedSkips, 2);
  const java = res.subjects.find((s) => s.subjectId === 1)!;
  // With even distribution over 4 sessions [J, J, CN, OS] and K=2 skips,
  // Java should only get 1 skip (not both skips dumped onto Monday morning).
  assert.equal(java.estimatedSkips, 1);
});
