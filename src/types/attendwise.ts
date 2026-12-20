export type AcademicEventType =
  | 'public_holiday'
  | 'college_holiday'
  | 'semester_holiday'
  | 'exam'
  | 'internal_assessment'
  | 'special_working_day'
  | 'college_event'
  | 'vacation';

export type AttendanceStatus =
  | 'attended'
  | 'missed'
  | 'cancelled'
  | 'planned_absence'
  | 'upcoming';

export type VerificationMethod = 'manual' | 'location_assisted' | 'qr_ready';

export type ProductivityCategory =
  | 'coding'
  | 'project'
  | 'hackathon'
  | 'learning'
  | 'goal'
  | 'other';

export type RiskStatus = 'safe' | 'warning' | 'critical' | 'no_data';

export interface NotificationPreferences {
  upcomingReminders: boolean;
  attendanceConfirmation: boolean;
  thresholdAlerts: boolean;
  plannedAbsenceWarnings: boolean;
  holidayAlerts: boolean;
  examReminders: boolean;
  reminderMinutesBefore: number;
  phoneNumber?: string;
  phoneRemindersEnabled?: boolean;
  reminderChannel?: 'sms' | 'whatsapp' | 'both';
}

export interface LocationSettings {
  enabled: boolean;
  collegeName: string;
  lat: number | null;
  lng: number | null;
  radiusMeters: number;
  askOnlyDuringClass: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  upcomingReminders: true,
  attendanceConfirmation: true,
  thresholdAlerts: true,
  plannedAbsenceWarnings: true,
  holidayAlerts: true,
  examReminders: true,
  reminderMinutesBefore: 15,
  phoneNumber: '',
  phoneRemindersEnabled: true,
  reminderChannel: 'both',
};

export const DEFAULT_LOCATION_SETTINGS: LocationSettings = {
  enabled: false,
  collegeName: '',
  lat: null,
  lng: null,
  radiusMeters: 250,
  askOnlyDuringClass: true,
};

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  name: string;
  collegeName: string;
  department: string;
  semester: string;
  section: string;
  defaultMinAttendance: number;
  workingDays: number[];
  semesterStartDate: string;
  semesterEndDate: string;
  onboardingCompleted: boolean;
  notificationPrefs: NotificationPreferences;
  locationSettings: LocationSettings;
}

export interface Subject {
  id: number;
  userId?: number;
  name: string;
  code: string;
  instructor: string;
  color: string;
  credits?: number;
  minAttendance: number | null;
  conductedOffset: number;
  attendedOffset: number;
}

export interface TimetableSlot {
  id: number;
  userId?: number;
  subjectId: number;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  room: string;
  sessionType: string;
}

export interface AcademicEvent {
  id: number;
  userId?: number;
  title: string;
  eventType: AcademicEventType | string;
  startDate: string;
  endDate: string;
  affectsAttendance: boolean;
  substituteDayOfWeek: number | null;
  description: string;
}

export interface AttendanceRecord {
  id: number;
  userId?: number;
  subjectId: number;
  slotId: number | null;
  date: string;
  startTime: string;
  endTime: string;
  status: AttendanceStatus | string;
  verificationMethod: VerificationMethod | string;
  notes: string;
}

export interface PlannedAbsence {
  id: number;
  userId?: number;
  date: string;
  subjectId: number | null;
  slotId: number | null;
  reason: string;
  status: 'active' | 'cancelled' | string;
}

export interface ProductivityEvent {
  id: number;
  userId?: number;
  title: string;
  category: ProductivityCategory | string;
  date: string;
  startTime: string;
  endTime: string;
  completed: boolean;
  priority: 'low' | 'medium' | 'high' | string;
  notes: string;
}

export interface SemesterArchive {
  id: number;
  semesterName: string;
  collegeName: string;
  startDate: string;
  endDate: string;
  overallPercentage: number;
  snapshot: Record<string, unknown>;
  createdAt: string;
}

export interface CalendarSessionInstance {
  key: string;
  date: string;
  subjectId: number;
  subjectName: string;
  subjectCode: string;
  subjectColor: string;
  slotId: number | null;
  recordId: number | null;
  startTime: string;
  endTime: string;
  room: string;
  sessionType: string;
  status: AttendanceStatus;
  isPlannedAbsent: boolean;
  plannedAbsenceId: number | null;
  isExtraClass: boolean;
  verificationMethod: VerificationMethod | string;
  notes: string;
}

export interface SubjectForecast {
  subject: Subject;
  requiredPercentage: number;
  conducted: number;
  attended: number;
  missed: number;
  currentPercentage: number | null;
  status: RiskStatus;
  upcomingClassesCount: number;
  plannedAbsencesCount: number;
  projectedConducted: number;
  projectedAttended: number;
  projectedPercentage: number | null;
  projectedStatus: RiskStatus;
  maxAdditionalMissableSemester: number;
  safeConsecutiveSkipsNow: number;
  wouldNextClassViolateCurrent: boolean;
  wouldNextClassViolateSemester: boolean;
  classesNeededToRecover: number | null;
  recoveryPossibleWithinSemester: boolean;
  nextScheduledSession: CalendarSessionInstance | null;
}

export interface DaySubjectImpact {
  subjectId: number;
  subjectName: string;
  subjectCode: string;
  subjectColor: string;
  sessionsOnDay: number;
  requiredPercentage: number;
  currentConducted: number;
  currentAttended: number;
  currentPercentage: number | null;
  immediateIfMissedPct: number;
  projectedIfAttendedPct: number;
  projectedIfAbsentPct: number;
  keepsAboveRequiredImmediate: boolean;
  keepsAboveRequiredSemester: boolean;
  riskStatus: RiskStatus;
  alreadyPlannedAbsent: boolean;
  recoveryClassesIfMissed: number | null;
}

export interface DayAbsenceSimulation {
  date: string;
  isHoliday: boolean;
  holidayTitle: string | null;
  isWorkingDay: boolean;
  scheduledClasses: CalendarSessionInstance[];
  subjectImpacts: DaySubjectImpact[];
  allSafeImmediate: boolean;
  allSafeSemester: boolean;
  hasAnyAtRisk: boolean;
  hasFullDayPlannedAbsence: boolean;
  fullDayPlannedAbsenceId: number | null;
}

export interface GeneratedNotification {
  id: string;
  type:
    | 'threshold_critical'
    | 'threshold_warning'
    | 'recovery_alert'
    | 'planned_absence_warning'
    | 'upcoming_class'
    | 'attendance_confirmation'
    | 'holiday_alert'
    | 'exam_reminder';
  severity: 'info' | 'warning' | 'critical' | 'success';
  title: string;
  message: string;
  date?: string;
  subjectId?: number;
}
