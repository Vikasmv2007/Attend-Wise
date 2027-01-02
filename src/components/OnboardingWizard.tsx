import React, { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Home, Loader2, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/apiClient.ts';
import { completeFirestoreOnboarding } from '../lib/firestoreWorkspace.ts';
import { getLocalTodayISO, addDays, inferSubjectCredits } from '../lib/attendanceEngine.ts';
import {
  AcademicEvent,
  AcademicEventType,
  Subject,
  TimetableSlot,
  UserProfile,
} from '../types/attendwise.ts';
import {
  ExtractedSubjectLegend,
  ExtractedTimetableMetadata,
  TimetableImporter,
  DraftTimetableRow,
} from './TimetableImporter.tsx';
import { CalendarImporter, DraftCalendarRow } from './CalendarImporter.tsx';
import { ThemeToggle } from './ThemeToggle.tsx';

interface DraftSubject {
  id: string;
  name: string;
  code: string;
  instructor: string;
  color: string;
  credits: number;
  minAttendance: string; // empty = default
  conductedOffset: number;
  attendedOffset: number;
}

const SUBJECT_PALETTE = [
  '#0E29DE',
  '#FCA709',
  '#10B981',
  '#F43F5E',
  '#8B5CF6',
  '#855E3D',
  '#4C6BFF',
  '#0EA5E9',
];

const WEEKDAYS = [
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
  { value: 0, label: 'Sun' },
];

interface Props {
  initialProfile: UserProfile;
  initialSubjects?: Subject[];
  initialTimetableSlots?: TimetableSlot[];
  initialAcademicEvents?: AcademicEvent[];
  onCancel?: () => void;
  onReturnToLanding?: () => void;
  onComplete: () => Promise<void>;
}

export function OnboardingWizard({
  initialProfile,
  initialSubjects = [],
  initialTimetableSlots = [],
  initialAcademicEvents = [],
  onCancel,
  onReturnToLanding,
  onComplete,
}: Props) {
  const { user, isDemoUser, getToken } = useAuth();
  const today = getLocalTodayISO();
  const [step, setStep] = useState<number>(1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState(initialProfile.name || '');
  const [collegeName, setCollegeName] = useState(initialProfile.collegeName || '');
  const [department, setDepartment] = useState(initialProfile.department || '');
  const [semester, setSemester] = useState(initialProfile.semester || '');
  const [section, setSection] = useState(initialProfile.section || '');
  const [defaultMinAttendance, setDefaultMinAttendance] = useState(
    initialProfile.defaultMinAttendance || 75
  );
  const [workingDays, setWorkingDays] = useState<number[]>(
    initialProfile.workingDays?.length ? initialProfile.workingDays : [1, 2, 3, 4, 5]
  );
  const [semesterStartDate, setSemesterStartDate] = useState(
    initialProfile.semesterStartDate || addDays(today, -30)
  );
  const [semesterEndDate, setSemesterEndDate] = useState(
    initialProfile.semesterEndDate || addDays(today, 90)
  );

  const [subjects, setSubjects] = useState<DraftSubject[]>(() =>
    initialSubjects.length > 0
      ? initialSubjects.map((s) => ({
          id: `sub-${s.id}`,
          name: s.name,
          code: s.code,
          instructor: s.instructor,
          color: s.color || SUBJECT_PALETTE[0],
          credits: s.credits ?? inferSubjectCredits(s.name, s.code),
          minAttendance:
            s.minAttendance !== null && s.minAttendance !== undefined
              ? String(s.minAttendance)
              : '',
          conductedOffset: s.conductedOffset || 0,
          attendedOffset: s.attendedOffset || 0,
        }))
      : [
          {
            id: 'sub-1',
            name: '',
            code: '',
            instructor: '',
            color: SUBJECT_PALETTE[0],
            credits: 3,
            minAttendance: '',
            conductedOffset: 0,
            attendedOffset: 0,
          },
        ]
  );

  const [timetableRows, setTimetableRows] = useState<DraftTimetableRow[]>(() => {
    const subjById = new Map(initialSubjects.map((s) => [s.id, s]));
    return initialTimetableSlots.map((sl) => {
      const subj = subjById.get(sl.subjectId);
      return {
        id: `slot-${sl.id}`,
        subjectName: subj?.name || '',
        subjectCode: subj?.code || '',
        instructor: subj?.instructor || '',
        dayOfWeek: sl.dayOfWeek,
        startTime: sl.startTime,
        endTime: sl.endTime,
        room: sl.room || '',
        sessionType:
          sl.sessionType === 'lab' || sl.sessionType === 'tutorial' ? sl.sessionType : 'lecture',
      };
    });
  });

  const [calendarRows, setCalendarRows] = useState<DraftCalendarRow[]>(() =>
    initialAcademicEvents.map((ev) => ({
      id: `ev-${ev.id}`,
      title: ev.title,
      eventType: ev.eventType as AcademicEventType,
      startDate: ev.startDate,
      endDate: ev.endDate,
      affectsAttendance: ev.affectsAttendance,
      substituteDayOfWeek: ev.substituteDayOfWeek,
      description: ev.description || '',
    }))
  );

  const toggleWorkingDay = (day: number) => {
    setWorkingDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort()
    );
  };

  const addSubject = () => {
    setSubjects((prev) => [
      ...prev,
      {
        id: `sub-${Date.now()}-${prev.length}`,
        name: '',
        code: '',
        instructor: '',
        color: SUBJECT_PALETTE[prev.length % SUBJECT_PALETTE.length],
        credits: 3,
        minAttendance: '',
        conductedOffset: 0,
        attendedOffset: 0,
      },
    ]);
  };

  const updateSubject = (id: string, patch: Partial<DraftSubject>) => {
    setSubjects((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const removeSubject = (id: string) => {
    setSubjects((prev) => prev.filter((s) => s.id !== id));
  };

  const handleDocumentExtracted = (details: {
    entries: Array<Omit<DraftTimetableRow, 'id'>>;
    subjects: ExtractedSubjectLegend[];
    metadata: ExtractedTimetableMetadata;
  }) => {
    const { entries, subjects: extractedSubjs, metadata } = details;

    // 1. Fill any empty academic profile metadata from document header
    if (metadata.collegeName && !collegeName.trim()) setCollegeName(metadata.collegeName);
    if (metadata.department && !department.trim()) setDepartment(metadata.department);
    if (metadata.semester && !semester.trim()) setSemester(metadata.semester);
    if (metadata.section && !section.trim()) setSection(metadata.section);

    // 2. Ensure every day appearing on the uploaded timetable is enabled in workingDays (e.g. Saturday)
    const detectedDays = entries.map((e) => e.dayOfWeek).filter((d) => d >= 0 && d <= 6);
    if (detectedDays.length > 0) {
      setWorkingDays((prev) => Array.from(new Set([...prev, ...detectedDays])).sort());
    }

    // 3. Merge all extracted legend + timetable subjects into Step 2 subjects list
    const incoming: Array<{ name: string; code: string; instructor: string }> = [];
    const seen = new Set<string>();
    extractedSubjs.forEach((s) => {
      const k = s.name.trim().toLowerCase();
      if (k && !seen.has(k)) {
        seen.add(k);
        incoming.push({ name: s.name.trim(), code: s.code.trim(), instructor: s.instructor.trim() });
      }
    });
    entries.forEach((e) => {
      const k = e.subjectName.trim().toLowerCase();
      if (k && !seen.has(k)) {
        seen.add(k);
        incoming.push({
          name: e.subjectName.trim(),
          code: e.subjectCode.trim(),
          instructor: e.instructor.trim(),
        });
      }
    });

    if (incoming.length > 0) {
      setSubjects((prev) => {
        const nonEmpty = prev.filter((s) => s.name.trim().length > 0).map((s) => ({ ...s }));
        const byName = new Map(nonEmpty.map((s) => [s.name.trim().toLowerCase(), s]));
        const nextList = [...nonEmpty];

        incoming.forEach((inc) => {
          const existing = byName.get(inc.name.toLowerCase());
          if (existing) {
            if (!existing.code && inc.code) existing.code = inc.code;
            if (!existing.instructor && inc.instructor) existing.instructor = inc.instructor;
          } else {
            const draft: DraftSubject = {
              id: `auto-sub-${Date.now()}-${nextList.length}`,
              name: inc.name,
              code: inc.code,
              instructor: inc.instructor,
              color: SUBJECT_PALETTE[nextList.length % SUBJECT_PALETTE.length],
              credits: inferSubjectCredits(inc.name, inc.code),
              minAttendance: '',
              conductedOffset: 0,
              attendedOffset: 0,
            };
            nextList.push(draft);
            byName.set(inc.name.toLowerCase(), draft);
          }
        });

        return nextList;
      });
    }
  };

  // Merge any subject names detected by OCR timetable that aren't yet in subjects list
  const mergedSubjectNames = useMemo(() => {
    const names = new Set<string>();
    subjects.forEach((s) => {
      if (s.name.trim()) names.add(s.name.trim());
    });
    timetableRows.forEach((r) => {
      if (r.subjectName.trim()) names.add(r.subjectName.trim());
    });
    return Array.from(names);
  }, [subjects, timetableRows]);

  const handleFinish = async () => {
    setError(null);
    if (!name.trim() || !collegeName.trim()) {
      setError('Please enter your name and college name.');
      setStep(1);
      return;
    }
    if (!semesterStartDate || !semesterEndDate || semesterEndDate < semesterStartDate) {
      setError('Please configure valid semester start and end dates.');
      setStep(1);
      return;
    }

    // Build final subject list combining explicit subjects + any newly extracted timetable subjects
    const explicitSubjects = subjects
      .filter((s) => s.name.trim().length > 0)
      .map((s) => ({ ...s }));
    const byName = new Map(explicitSubjects.map((s) => [s.name.trim().toLowerCase(), s]));
    const extraFromTimetable: DraftSubject[] = [];

    timetableRows.forEach((row, idx) => {
      const trimmed = row.subjectName.trim();
      if (!trimmed) return;
      const existing = byName.get(trimmed.toLowerCase());
      if (existing) {
        if (!existing.code && row.subjectCode) existing.code = row.subjectCode;
        if (!existing.instructor && row.instructor) existing.instructor = row.instructor;
      } else {
        const created: DraftSubject = {
          id: `auto-${idx}`,
          name: trimmed,
          code: row.subjectCode || '',
          instructor: row.instructor || '',
          color:
            SUBJECT_PALETTE[(explicitSubjects.length + extraFromTimetable.length) % SUBJECT_PALETTE.length],
          credits: inferSubjectCredits(trimmed, row.subjectCode || ''),
          minAttendance: '',
          conductedOffset: 0,
          attendedOffset: 0,
        };
        extraFromTimetable.push(created);
        byName.set(trimmed.toLowerCase(), created);
      }
    });

    const finalSubjects = [...explicitSubjects, ...extraFromTimetable];
    const effectiveWorkingDays = Array.from(
      new Set([
        ...workingDays,
        ...timetableRows.filter((r) => r.subjectName.trim().length > 0).map((r) => r.dayOfWeek),
      ])
    ).sort();

    const safeDefaultMin =
      Number.isFinite(defaultMinAttendance) && defaultMinAttendance > 0
        ? Math.min(100, Math.max(1, defaultMinAttendance))
        : 75;

    const onboardingPayload = {
      profile: {
        name: name.trim(),
        collegeName: collegeName.trim(),
        department: department.trim(),
        semester: semester.trim(),
        section: section.trim(),
        defaultMinAttendance: safeDefaultMin,
        workingDays: effectiveWorkingDays,
        semesterStartDate,
        semesterEndDate,
      },
      subjects: finalSubjects.map((s) => {
        const trimmedMin = s.minAttendance.trim();
        const parsedMin = Number(trimmedMin);
        const conductedOffset = Number.isFinite(s.conductedOffset)
          ? Math.max(0, Math.floor(s.conductedOffset))
          : 0;
        const attendedOffset = Number.isFinite(s.attendedOffset)
          ? Math.min(conductedOffset, Math.max(0, Math.floor(s.attendedOffset)))
          : 0;
        return {
          name: s.name.trim(),
          code: s.code.trim(),
          instructor: s.instructor.trim(),
          color: s.color,
          credits: Math.min(10, Math.max(1, Math.round(Number(s.credits) || 3))),
          minAttendance:
            trimmedMin === '' || !Number.isFinite(parsedMin)
              ? null
              : Math.min(100, Math.max(0, parsedMin)),
          conductedOffset,
          attendedOffset,
        };
      }),
      timetableSlots: timetableRows
        .filter((r) => r.subjectName.trim().length > 0)
        .map((r) => ({
          subjectName: r.subjectName.trim(),
          dayOfWeek: r.dayOfWeek,
          startTime: r.startTime,
          endTime: r.endTime,
          room: r.room.trim(),
          sessionType: r.sessionType,
        })),
      academicEvents: calendarRows
        .filter((ev) => ev.title.trim().length > 0 && ev.startDate)
        .map((ev) => ({
          title: ev.title.trim(),
          eventType: ev.eventType,
          startDate: ev.startDate,
          endDate: ev.endDate && ev.endDate >= ev.startDate ? ev.endDate : ev.startDate,
          affectsAttendance: ev.affectsAttendance,
          substituteDayOfWeek: ev.substituteDayOfWeek,
          description: ev.description,
        })),
    };

    setSaving(true);
    try {
      if (!isDemoUser && user) {
        await completeFirestoreOnboarding(
          user.uid,
          user.email || '',
          user.displayName || name.trim(),
          onboardingPayload
        );
      } else {
        await apiRequest('/api/onboarding/complete', getToken, {
          method: 'POST',
          body: JSON.stringify(onboardingPayload),
        });
      }
      await onComplete();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save setup.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas py-10 px-4 sm:px-6 transition-colors">
      <div className="max-w-4xl mx-auto">
        <div className="mb-8 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          <div>
            {onReturnToLanding ? (
              <button
                type="button"
                onClick={onReturnToLanding}
                title="Back to landing page"
                className="inline-flex items-center gap-2 text-xs font-semibold text-accent hover:text-accent-hover mb-2 transition-colors group"
              >
                <span className="w-6 h-6 rounded-lg flex items-center justify-center aw-btn-3d shrink-0 pointer-events-none">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path
                      d="M5.5 7.5H18.5M5.5 12H12.5M5.5 16.5H9.5M14 15.5L16.25 17.75L19.5 13"
                      stroke="#ffffff"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <span className="group-hover:underline underline-offset-2">
                  AttendWise · Back to Home
                </span>
              </button>
            ) : (
              <p className="text-xs font-semibold text-accent mb-1">
                AttendWise Setup
              </p>
            )}
            <h1 className="text-2xl font-bold font-display text-ink tracking-tight text-balance">
              Configure your semester and attendance rules
            </h1>
            <p className="text-sm text-muted mt-1">
              Set up your profile, subjects, weekly timetable, and college calendar for accurate forecasting.
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {onReturnToLanding && (
              <button
                type="button"
                onClick={onReturnToLanding}
                aria-label="Back to landing page"
                title="Back to landing page"
                className="aw-btn-3d-secondary w-9 h-9 inline-flex items-center justify-center text-ink"
              >
                <Home className="w-4 h-4 text-accent" />
              </button>
            )}
            <ThemeToggle />
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="px-3.5 py-1.5 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md transition-colors whitespace-nowrap"
              >
                Back to App
              </button>
            )}
            <div className="text-xs font-mono tabular-nums text-muted whitespace-nowrap">
              Step {step} of 4
            </div>
          </div>
        </div>

        {/* Stepper Tabs */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-6">
          {[
            { num: 1, label: 'Student & Semester' },
            { num: 2, label: 'Subjects & Rules' },
            { num: 3, label: 'Weekly Timetable' },
            { num: 4, label: 'Academic Calendar' },
          ].map((item) => {
            const active = step === item.num;
            const completed = step > item.num;
            return (
              <button
                key={item.num}
                type="button"
                onClick={() => {
                  setError(null);
                  setStep(item.num);
                }}
                className={`px-3.5 py-3 rounded-md border text-left transition-all duration-150 ${
                  active
                    ? 'bg-accent border-accent text-accent-ink'
                    : completed
                    ? 'bg-surface border-rule text-ink hover:border-ink/25'
                    : 'bg-subtle/60 border-rule/80 text-muted hover:bg-surface'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                  <span className={active ? 'text-accent-ink/80' : 'text-muted'}>
                    0{item.num}
                  </span>
                  {completed && <Check className="w-3.5 h-3.5 text-safe" />}
                </div>
                <div className="text-xs font-semibold truncate mt-0.5">{item.label}</div>
              </button>
            );
          })}
        </div>

        <div className="aw-card-3d p-6 sm:p-8 space-y-6">
          {error && (
            <div className="p-3 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md">
              {error}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-6">
              <div>
                <h2 className="text-lg font-semibold text-ink">
                  Student &amp; College Details
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Configure your academic term, working days, and institutional attendance requirement.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1.5">
                    Full Name
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Aarav Sharma"
                    className="w-full px-3 py-2 border border-rule rounded-md text-sm bg-surface text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1.5">
                    College / University Name
                  </label>
                  <input
                    type="text"
                    value={collegeName}
                    onChange={(e) => setCollegeName(e.target.value)}
                    placeholder="e.g. RV College of Engineering"
                    className="w-full px-3 py-2 border border-rule rounded-md text-sm bg-surface text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1.5">
                    Department
                  </label>
                  <input
                    type="text"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    placeholder="e.g. Computer Science & Engineering"
                    className="w-full px-3 py-2 border border-rule rounded-md text-sm bg-surface text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-ink mb-1.5">
                      Semester
                    </label>
                    <input
                      type="text"
                      value={semester}
                      onChange={(e) => setSemester(e.target.value)}
                      placeholder="e.g. 5th Sem"
                      className="w-full px-3 py-2 border border-rule rounded-md text-sm bg-surface text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink mb-1.5">
                      Section
                    </label>
                    <input
                      type="text"
                      value={section}
                      onChange={(e) => setSection(e.target.value)}
                      placeholder="e.g. B"
                      className="w-full px-3 py-2 border border-rule rounded-md text-sm bg-surface text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                    />
                  </div>
                </div>
              </div>

              <div className="border-t border-rule pt-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1.5">
                    Minimum Attendance (%)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    step={0.5}
                    value={defaultMinAttendance}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setDefaultMinAttendance(Number.isFinite(val) ? val : 0);
                    }}
                    className="w-full px-3 py-2 border border-rule rounded-md text-sm font-mono bg-surface text-ink focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                  />
                  <p className="text-[11px] text-muted mt-1">
                    Default institutional threshold is 75%.
                  </p>
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1.5">
                    Semester Start Date
                  </label>
                  <input
                    type="date"
                    value={semesterStartDate}
                    onChange={(e) => setSemesterStartDate(e.target.value)}
                    className="w-full px-3 py-2 border border-rule rounded-md text-sm font-mono bg-surface text-ink focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1.5">
                    Semester End Date
                  </label>
                  <input
                    type="date"
                    value={semesterEndDate}
                    onChange={(e) => setSemesterEndDate(e.target.value)}
                    className="w-full px-3 py-2 border border-rule rounded-md text-sm font-mono bg-surface text-ink focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-2">
                  College Working Days
                </label>
                <div className="flex flex-wrap gap-2">
                  {WEEKDAYS.map((wd) => {
                    const active = workingDays.includes(wd.value);
                    return (
                      <button
                        key={wd.value}
                        type="button"
                        onClick={() => toggleWorkingDay(wd.value)}
                        className={`px-3.5 py-2 rounded-md text-xs font-medium border transition-colors ${
                          active
                            ? 'bg-accent text-accent-ink border-accent'
                            : 'bg-surface text-muted border-rule hover:bg-subtle'
                        }`}
                      >
                        {wd.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-ink">
                    Subjects &amp; Existing Counts
                  </h2>
                  <p className="text-xs text-muted mt-0.5">
                    Add your courses. If classes have already started this semester, enter conducted &amp; attended counts so far.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={addSubject}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium aw-btn-3d transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Subject
                </button>
              </div>

              <div className="space-y-3">
                {subjects.map((sub) => (
                  <div
                    key={sub.id}
                    className="p-4 border border-rule rounded-md bg-subtle/60 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
                  >
                    <div className="sm:col-span-3">
                      <label className="block text-[11px] font-medium text-muted mb-1">
                        Subject Name
                      </label>
                      <input
                        type="text"
                        value={sub.name}
                        onChange={(e) => updateSubject(sub.id, { name: e.target.value })}
                        placeholder="e.g. Java Programming"
                        className="w-full px-2.5 py-1.5 border border-rule rounded text-xs bg-surface text-ink placeholder:text-muted/70"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-medium text-muted mb-1">
                        Code
                      </label>
                      <input
                        type="text"
                        value={sub.code}
                        onChange={(e) => updateSubject(sub.id, { code: e.target.value })}
                        placeholder="BCS302"
                        className="w-full px-2.5 py-1.5 border border-rule rounded text-xs bg-surface text-ink placeholder:text-muted/70"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-medium text-muted mb-1">
                        Faculty
                      </label>
                      <input
                        type="text"
                        value={sub.instructor}
                        onChange={(e) => updateSubject(sub.id, { instructor: e.target.value })}
                        placeholder="Instructor"
                        className="w-full px-2.5 py-1.5 border border-rule rounded text-xs bg-surface text-ink placeholder:text-muted/70"
                      />
                    </div>
                    <div className="sm:col-span-1">
                      <label className="block text-[11px] font-medium text-muted mb-1">
                        Conducted
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={sub.conductedOffset}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          const nextConducted = Number.isFinite(val)
                            ? Math.max(0, Math.floor(val))
                            : 0;
                          updateSubject(sub.id, {
                            conductedOffset: nextConducted,
                            attendedOffset: Math.min(nextConducted, sub.attendedOffset),
                          });
                        }}
                        className="w-full px-2 py-1.5 border border-rule rounded text-xs font-mono bg-surface text-ink"
                      />
                    </div>
                    <div className="sm:col-span-1">
                      <label className="block text-[11px] font-medium text-muted mb-1">
                        Attended
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={sub.conductedOffset}
                        value={sub.attendedOffset}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          updateSubject(sub.id, {
                            attendedOffset: Number.isFinite(val)
                              ? Math.min(sub.conductedOffset, Math.max(0, Math.floor(val)))
                              : 0,
                          });
                        }}
                        className="w-full px-2 py-1.5 border border-rule rounded text-xs font-mono bg-surface text-ink"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-medium text-muted mb-1">
                        Credits
                      </label>
                      <select
                        value={sub.credits}
                        onChange={(e) => updateSubject(sub.id, { credits: Number(e.target.value) })}
                        className="w-full px-2 py-1.5 border border-rule rounded text-xs font-mono bg-surface text-ink"
                      >
                        <option value={1}>1 Cr (Strict)</option>
                        <option value={2}>2 Cr</option>
                        <option value={3}>3 Cr</option>
                        <option value={4}>4 Cr</option>
                        <option value={5}>5 Cr</option>
                      </select>
                    </div>
                    <div className="sm:col-span-1">
                      <label className="block text-[11px] font-medium text-muted mb-1">
                        Min %
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={sub.minAttendance}
                        onChange={(e) => updateSubject(sub.id, { minAttendance: e.target.value })}
                        placeholder={`${defaultMinAttendance}`}
                        className="w-full px-2 py-1.5 border border-rule rounded text-xs font-mono bg-surface text-ink placeholder:text-muted/70"
                      />
                    </div>
                    <div className="sm:col-span-1 flex items-center justify-between sm:justify-end gap-2">
                      <input
                        type="color"
                        value={sub.color}
                        onChange={(e) => updateSubject(sub.id, { color: e.target.value })}
                        aria-label="Subject color"
                        className="w-7 h-7 rounded border border-rule cursor-pointer bg-surface"
                      />
                      <button
                        type="button"
                        onClick={() => removeSubject(sub.id)}
                        aria-label="Remove subject"
                        className="p-1.5 text-muted hover:text-crit rounded"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div>
                <h2 className="text-lg font-semibold text-ink">
                  Weekly Timetable
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Upload your timetable photo, PDF, or Excel file for automatic extraction, or enter weekly class slots manually.
                </p>
              </div>
              <TimetableImporter
                rows={timetableRows}
                onChange={setTimetableRows}
                availableSubjectNames={mergedSubjectNames}
                onDocumentExtracted={handleDocumentExtracted}
              />
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <div>
                <h2 className="text-lg font-semibold text-ink">
                  College Academic Calendar
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Import holidays, exam schedules, vacations, and special working days so future forecasts exclude non-instructional days automatically.
                </p>
              </div>
              <CalendarImporter rows={calendarRows} onChange={setCalendarRows} />
            </div>
          )}

          <div className="pt-5 border-t border-rule flex items-center justify-between gap-4">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep((s) => Math.max(1, s - 1));
              }}
              disabled={step === 1 || saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md disabled:opacity-40 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </button>

            <div className="flex items-center gap-3">
              {step < 4 ? (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStep((s) => Math.min(4, s + 1));
                  }}
                  className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-medium aw-btn-3d transition-colors"
                >
                  Continue
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleFinish}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-medium aw-btn-3d disabled:opacity-60 transition-colors"
                >
                  {saving ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Saving Workspace...
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Finish &amp; Open AttendWise
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
