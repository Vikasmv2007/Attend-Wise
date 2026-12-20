import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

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

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  name: text('name').default('').notNull(),
  collegeName: text('college_name').default('').notNull(),
  department: text('department').default('').notNull(),
  semester: text('semester').default('').notNull(),
  section: text('section').default('').notNull(),
  defaultMinAttendance: doublePrecision('default_min_attendance').default(75).notNull(),
  workingDays: jsonb('working_days').$type<number[]>().default([1, 2, 3, 4, 5]).notNull(),
  semesterStartDate: text('semester_start_date').default('').notNull(),
  semesterEndDate: text('semester_end_date').default('').notNull(),
  onboardingCompleted: boolean('onboarding_completed').default(false).notNull(),
  notificationPrefs: jsonb('notification_prefs')
    .$type<NotificationPreferences>()
    .default(DEFAULT_NOTIFICATION_PREFS)
    .notNull(),
  locationSettings: jsonb('location_settings')
    .$type<LocationSettings>()
    .default(DEFAULT_LOCATION_SETTINGS)
    .notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const subjects = pgTable('subjects', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  code: text('code').default('').notNull(),
  instructor: text('instructor').default('').notNull(),
  color: text('color').default('#2563EB').notNull(),
  credits: integer('credits').default(3).notNull(),
  minAttendance: doublePrecision('min_attendance'),
  conductedOffset: integer('conducted_offset').default(0).notNull(),
  attendedOffset: integer('attended_offset').default(0).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const timetableSlots = pgTable('timetable_slots', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id')
    .references(() => subjects.id, { onDelete: 'cascade' })
    .notNull(),
  dayOfWeek: integer('day_of_week').notNull(),
  startTime: text('start_time').notNull(),
  endTime: text('end_time').notNull(),
  room: text('room').default('').notNull(),
  sessionType: text('session_type').default('lecture').notNull(),
});

export const academicEvents = pgTable('academic_events', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  eventType: text('event_type').notNull(),
  startDate: text('start_date').notNull(),
  endDate: text('end_date').notNull(),
  affectsAttendance: boolean('affects_attendance').default(true).notNull(),
  substituteDayOfWeek: integer('substitute_day_of_week'),
  description: text('description').default('').notNull(),
});

export const attendanceRecords = pgTable('attendance_records', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id')
    .references(() => subjects.id, { onDelete: 'cascade' })
    .notNull(),
  slotId: integer('slot_id').references(() => timetableSlots.id, { onDelete: 'set null' }),
  date: text('date').notNull(),
  startTime: text('start_time').notNull(),
  endTime: text('end_time').notNull(),
  status: text('status').notNull(),
  verificationMethod: text('verification_method').default('manual').notNull(),
  notes: text('notes').default('').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const plannedAbsences = pgTable('planned_absences', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  date: text('date').notNull(),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'cascade' }),
  slotId: integer('slot_id').references(() => timetableSlots.id, { onDelete: 'cascade' }),
  reason: text('reason').default('').notNull(),
  status: text('status').default('active').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const productivityEvents = pgTable('productivity_events', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  category: text('category').default('coding').notNull(),
  date: text('date').notNull(),
  startTime: text('start_time').notNull(),
  endTime: text('end_time').notNull(),
  completed: boolean('completed').default(false).notNull(),
  priority: text('priority').default('medium').notNull(),
  notes: text('notes').default('').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const semesterArchives = pgTable('semester_archives', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  semesterName: text('semester_name').notNull(),
  collegeName: text('college_name').default('').notNull(),
  startDate: text('start_date').default('').notNull(),
  endDate: text('end_date').default('').notNull(),
  overallPercentage: doublePrecision('overall_percentage').default(0).notNull(),
  snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  subjects: many(subjects),
  timetableSlots: many(timetableSlots),
  academicEvents: many(academicEvents),
  attendanceRecords: many(attendanceRecords),
  plannedAbsences: many(plannedAbsences),
  productivityEvents: many(productivityEvents),
  semesterArchives: many(semesterArchives),
}));

export const subjectsRelations = relations(subjects, ({ one, many }) => ({
  user: one(users, { fields: [subjects.userId], references: [users.id] }),
  timetableSlots: many(timetableSlots),
  attendanceRecords: many(attendanceRecords),
}));

export const timetableSlotsRelations = relations(timetableSlots, ({ one }) => ({
  user: one(users, { fields: [timetableSlots.userId], references: [users.id] }),
  subject: one(subjects, { fields: [timetableSlots.subjectId], references: [subjects.id] }),
}));

export const academicEventsRelations = relations(academicEvents, ({ one }) => ({
  user: one(users, { fields: [academicEvents.userId], references: [users.id] }),
}));

export const attendanceRecordsRelations = relations(attendanceRecords, ({ one }) => ({
  user: one(users, { fields: [attendanceRecords.userId], references: [users.id] }),
  subject: one(subjects, { fields: [attendanceRecords.subjectId], references: [subjects.id] }),
  slot: one(timetableSlots, { fields: [attendanceRecords.slotId], references: [timetableSlots.id] }),
}));

export const plannedAbsencesRelations = relations(plannedAbsences, ({ one }) => ({
  user: one(users, { fields: [plannedAbsences.userId], references: [users.id] }),
  subject: one(subjects, { fields: [plannedAbsences.subjectId], references: [subjects.id] }),
  slot: one(timetableSlots, { fields: [plannedAbsences.slotId], references: [timetableSlots.id] }),
}));

export const productivityEventsRelations = relations(productivityEvents, ({ one }) => ({
  user: one(users, { fields: [productivityEvents.userId], references: [users.id] }),
}));

export const semesterArchivesRelations = relations(semesterArchives, ({ one }) => ({
  user: one(users, { fields: [semesterArchives.userId], references: [users.id] }),
}));
