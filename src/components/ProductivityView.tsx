import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BookOpen,
  Bot,
  Calendar,
  CalendarCheck,
  Check,
  CheckCircle2,
  Code2,
  Compass,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Loader2,
  Mail,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  addDays,
  computeSubjectForecasts,
  eachDateInRange,
  EngineInput,
  findProductivityDays,
  getEffectiveSessionsForDate,
  isLabSession,
  isOneCreditSubject,
  simulateDayAbsence,
} from '../lib/attendanceEngine.ts';
import {
  buildGoogleCalendarTemplateUrl,
  buildPhoneReminderMessage,
  buildSmsReminderUrl,
  buildWhatsAppReminderUrl,
  exportProductivityToIcs,
  exportScheduleWithClassesToIcs,
  GoogleCalendarEventItem,
  parseIcsEvents,
} from '../lib/googleCalendar.ts';
import {
  NotificationPreferences,
  ProductivityCategory,
  ProductivityEvent,
} from '../types/attendwise.ts';

export interface GoogleCalendarSyncRequest {
  mode: 'create' | 'update';
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  description?: string;
  attendwiseProdId?: number;
  gcalEventId?: string;
  completed?: boolean;
}

interface AgentExecutedAction {
  type: string;
  summary: string;
}

interface AgentBlockedAction {
  type: string;
  reason: string;
}

interface AgentPendingCalendarSync {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  notes: string;
  productivityId?: number;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  executedActions?: AgentExecutedAction[];
  blockedActions?: AgentBlockedAction[];
  pendingCalendarSyncs?: AgentPendingCalendarSync[];
}

interface DiscoveredEventItem {
  title: string;
  organizer: string;
  date: string;
  startTime: string;
  endTime: string;
  location?: string;
  venue?: string;
  category: 'hackathon' | 'coding' | 'project' | 'learning';
  applyUrl: string;
  description: string;
  sourceName?: string;
  monthBucket?: 'this_month' | 'next_month';
  monthLabel?: string;
}

export interface EmailScheduleFindingItem {
  emailId: string;
  subject: string;
  from: string;
  emailType:
    | 'registration'
    | 'invitation'
    | 'interview'
    | 'deadline'
    | 'cancellation'
    | 'reschedule'
    | 'other';
  eventTitle: string;
  extractedDate: string;
  extractedStartTime: string;
  extractedEndTime: string;
  link?: string;
  statusSummary: string;
}

export interface ProposedScheduleFixItem {
  id: string;
  type: 'add' | 'reschedule' | 'cancel_existing';
  emailId: string;
  emailSubject: string;
  reason: string;
  targetProductivityId?: number;
  title: string;
  category: 'hackathon' | 'coding' | 'project' | 'learning' | 'goal';
  date: string;
  startTime: string;
  endTime: string;
  priority: 'low' | 'medium' | 'high';
  notes: string;
  attendanceNote: string;
  conflictWarning?: string;
  link?: string;
}

export interface EmailSyncAnalysisPayload {
  summary: string;
  scannedCount: number;
  relevantCount: number;
  findings: EmailScheduleFindingItem[];
  proposedFixes: ProposedScheduleFixItem[];
}

interface Props {
  engineInput: EngineInput;
  productivityEvents: ProductivityEvent[];
  googleCalendarEvents: GoogleCalendarEventItem[];
  notificationPrefs: NotificationPreferences;
  calendarConnected: boolean;
  syncingCalendar: boolean;
  lastCalendarSyncAt: string | null;
  calendarError: string | null;
  onClearCalendarError?: () => void;
  calendarSyncMessage: string | null;
  emailScanBusy: boolean;
  lastEmailScanAt: string | null;
  emailAnalysis: EmailSyncAnalysisPayload | null;
  emailError: string | null;
  onSavePhonePrefs: (patch: Partial<NotificationPreferences>) => Promise<void>;
  onNavigateTab: (tab: string) => void;
  onScanEmails: () => Promise<void>;
  onAnalyzeManualEmails: (rawText: string, sourceLabel?: string) => Promise<void>;
  onApplyEmailFixes: (fixes: ProposedScheduleFixItem[], syncToCalendar: boolean) => Promise<void>;
  onUndoEmailFixes: () => Promise<void>;
  canUndoEmailFixes: boolean;
  undoEmailFixCount: number;
  undoingEmailFixes: boolean;
  onDismissEmailFix: (fixId: string) => void;
  onConnectGoogleCalendar: () => Promise<void>;
  onSyncGoogleCalendar: () => Promise<void>;
  onRequestGoogleCalendarSync: (req: GoogleCalendarSyncRequest) => void;
  onAskAgent: (payload: {
    message: string;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    referenceDate: string;
  }) => Promise<{
    reply: string;
    executedActions: AgentExecutedAction[];
    blockedActions: AgentBlockedAction[];
    pendingCalendarSyncs: AgentPendingCalendarSync[];
  }>;
  onSearchLiveEvents: (payload: {
    referenceDate: string;
    topic: string;
    location: string;
    website?: string;
  }) => Promise<{
    events: DiscoveredEventItem[];
    groundingSources?: Array<{ title?: string; url: string }>;
    sources?: Array<{ title?: string; url: string }>;
    browsedSites?: string[];
    note?: string;
  }>;
  onMarkSafeLeave: (date: string, reason: string) => Promise<void>;
  onCreateProductivity: (payload: Omit<ProductivityEvent, 'id' | 'userId'>) => Promise<ProductivityEvent | void>;
  onUpdateProductivity: (id: number, patch: Partial<Omit<ProductivityEvent, 'id' | 'userId'>>) => Promise<void>;
  onToggleComplete: (event: ProductivityEvent) => Promise<void>;
  onDeleteProductivity: (id: number) => Promise<void>;
  onDeleteMultipleProductivity: (ids: number[]) => Promise<void>;
}

const CATEGORIES: Array<{ value: ProductivityCategory; label: string }> = [
  { value: 'coding', label: 'Coding Practice' },
  { value: 'project', label: 'Project Building' },
  { value: 'hackathon', label: 'Hackathon Prep' },
  { value: 'learning', label: 'New Technology' },
  { value: 'goal', label: 'Personal Goal' },
];

const EDIT_CATEGORIES: Array<{ value: ProductivityCategory; label: string }> = [
  ...CATEGORIES,
  { value: 'other', label: 'Other' },
];

const STARTER_PROMPTS = [
  'Which upcoming days are safe without touching 1-credit classes or labs?',
  'Plan a 2-hour coding sprint on my next safe evening and sync to Google Calendar',
  'Schedule project building this weekend while keeping attendance above 75%',
];

function extractApplyUrlFromNotes(notes: string): string | null {
  const m = notes.match(/https?:\/\/[^\s\])>]+/);
  return m ? m[0] : null;
}

export function ProductivityView({
  engineInput,
  productivityEvents,
  googleCalendarEvents,
  notificationPrefs,
  calendarConnected,
  syncingCalendar,
  lastCalendarSyncAt,
  calendarError,
  onClearCalendarError,
  calendarSyncMessage,
  emailScanBusy,
  lastEmailScanAt,
  emailAnalysis,
  emailError,
  onSavePhonePrefs,
  onNavigateTab,
  onScanEmails,
  onAnalyzeManualEmails,
  onApplyEmailFixes,
  onUndoEmailFixes,
  canUndoEmailFixes,
  undoEmailFixCount,
  undoingEmailFixes,
  onDismissEmailFix,
  onConnectGoogleCalendar,
  onSyncGoogleCalendar,
  onRequestGoogleCalendarSync,
  onAskAgent,
  onSearchLiveEvents,
  onMarkSafeLeave,
  onCreateProductivity,
  onUpdateProductivity,
  onToggleComplete,
  onDeleteProductivity,
  onDeleteMultipleProductivity,
}: Props) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<ProductivityCategory>('coding');
  const [date, setDate] = useState(engineInput.referenceDate);
  const [startTime, setStartTime] = useState('18:00');
  const [endTime, setEndTime] = useState('20:00');
  const [priority, setPriority] = useState<'low' | 'medium' | 'high'>('medium');
  const [notes, setNotes] = useState('');
  const [filterCat, setFilterCat] = useState<string>('all');
  const [filterSelectedDateOnly, setFilterSelectedDateOnly] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Inline Edit & Clear-Day state
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<{
    title: string;
    category: ProductivityCategory;
    date: string;
    startTime: string;
    endTime: string;
    priority: 'low' | 'medium' | 'high';
    notes: string;
  } | null>(null);
  const [confirmClearDayDate, setConfirmClearDayDate] = useState<string | null>(null);

  // Email fix review checklist + OAuth-free paste/upload fallback state
  const [uncheckedFixIds, setUncheckedFixIds] = useState<Set<string>>(() => new Set());
  const [alsoSyncEmailFixesToGcal, setAlsoSyncEmailFixesToGcal] = useState(false);
  const [applyingFixes, setApplyingFixes] = useState(false);
  const [showManualEmailBox, setShowManualEmailBox] = useState(false);
  const [manualEmailText, setManualEmailText] = useState('');

  // Track which event links were opened without auto-marking Going
  const [openedApplyKeys, setOpenedApplyKeys] = useState<Set<string>>(() => new Set());

  // Phone Reminder Messaging & Alerts state
  const [phoneInput, setPhoneInput] = useState(notificationPrefs.phoneNumber || '');
  const [leadMinutesInput, setLeadMinutesInput] = useState(
    notificationPrefs.reminderMinutesBefore || 15
  );
  const [savingPhone, setSavingPhone] = useState(false);
  const [copiedReminder, setCopiedReminder] = useState(false);
  const [showPhoneReminderPanel, setShowPhoneReminderPanel] = useState(true);

  useEffect(() => {
    setPhoneInput(notificationPrefs.phoneNumber || '');
    setLeadMinutesInput(notificationPrefs.reminderMinutesBefore || 15);
  }, [notificationPrefs.phoneNumber, notificationPrefs.reminderMinutesBefore]);

  // Conversational AI Planner Agent state
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Tell me what coding sprint, hackathon, or project goal you want to plan. I enforce your 1-credit subject protection, lab rules, and ≥75% attendance requirement automatically.',
    },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [agentBusy, setAgentBusy] = useState(false);

  // Live Browser Event Finder state
  const [eventTopic, setEventTopic] = useState('AI, hackathons, developer meetups');
  const [eventLocation, setEventLocation] = useState('Bengaluru / Online');
  const [eventWebsite, setEventWebsite] = useState('');
  const [searchingEvents, setSearchingEvents] = useState(false);
  const [discoveredEvents, setDiscoveredEvents] = useState<DiscoveredEventItem[]>([]);
  const [groundingSources, setGroundingSources] = useState<Array<{ title: string; url: string }>>([]);
  const [browsedSites, setBrowsedSites] = useState<string[]>([]);
  const [eventSearchNote, setEventSearchNote] = useState<string | null>(null);
  const [hasSearchedEvents, setHasSearchedEvents] = useState(false);

  const freeDays = useMemo(
    () => findProductivityDays(engineInput, productivityEvents, 21),
    [engineInput, productivityEvents]
  );

  const freeDayMap = useMemo(
    () => new Map(freeDays.map((d) => [d.date, d])),
    [freeDays]
  );

  const selectedDayRuleInfo = useMemo(
    () => freeDayMap.get(date) || findProductivityDays({ ...engineInput, referenceDate: date }, productivityEvents, 0)[0],
    [date, freeDayMap, engineInput, productivityEvents]
  );

  const selectedDateImpact = useMemo(
    () => simulateDayAbsence(date, engineInput),
    [date, engineInput]
  );

  const gcalByDate = useMemo(() => {
    const map = new Map<string, GoogleCalendarEventItem[]>();
    for (const ev of googleCalendarEvents) {
      const list = map.get(ev.date) || [];
      list.push(ev);
      map.set(ev.date, list);
    }
    return map;
  }, [googleCalendarEvents]);

  const gcalByProdId = useMemo(() => {
    const map = new Map<number, GoogleCalendarEventItem>();
    for (const g of googleCalendarEvents) {
      if (g.attendwiseProdId) map.set(g.attendwiseProdId, g);
    }
    return map;
  }, [googleCalendarEvents]);

  const filteredEvents = useMemo(() => {
    let list = filterCat === 'all' ? productivityEvents : productivityEvents.filter((e) => e.category === filterCat);
    if (filterSelectedDateOnly) {
      list = list.filter((e) => e.date === date);
    }
    return list;
  }, [productivityEvents, filterCat, filterSelectedDateOnly, date]);

  const selectedDayTasks = useMemo(
    () =>
      productivityEvents
        .filter((e) => e.date === date)
        .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [productivityEvents, date]
  );

  const subjectMap = useMemo(
    () => new Map(engineInput.subjects.map((s) => [s.id, s])),
    [engineInput.subjects]
  );

  const forecastMap = useMemo(() => {
    const list = computeSubjectForecasts(engineInput);
    return new Map(list.map((f) => [f.subject.id, f]));
  }, [engineInput]);

  const selectedDayClasses = useMemo(
    () => selectedDateImpact.scheduledClasses.filter((c) => c.status !== 'cancelled'),
    [selectedDateImpact]
  );

  const selectedDayImpactMap = useMemo(
    () => new Map(selectedDateImpact.subjectImpacts.map((imp) => [imp.subjectId, imp])),
    [selectedDateImpact]
  );

  const phoneReminderMessage = useMemo(
    () =>
      buildPhoneReminderMessage({
        date,
        classes: selectedDayClasses.map((cls) => ({
          subjectName: cls.subjectName,
          startTime: cls.startTime,
          endTime: cls.endTime,
          room: cls.room,
          sessionType: cls.sessionType,
          currentPct: forecastMap.get(cls.subjectId)?.currentPercentage ?? null,
        })),
        tasks: selectedDayTasks.map((t) => ({
          title: t.title,
          startTime: t.startTime,
          endTime: t.endTime,
          completed: t.completed,
        })),
        warningNote: selectedDayRuleInfo?.eligibleForProductivityLeave
          ? null
          : selectedDayRuleInfo?.blockReasonText || null,
      }),
    [date, selectedDayClasses, selectedDayTasks, forecastMap, selectedDayRuleInfo]
  );

  const handleSavePhoneSettings = async () => {
    setErrorMsg(null);
    setSavingPhone(true);
    try {
      const safeLead = Math.min(120, Math.max(5, Math.round(Number(leadMinutesInput) || 15)));
      await onSavePhonePrefs({
        phoneNumber: phoneInput.trim(),
        reminderMinutesBefore: safeLead,
        phoneRemindersEnabled: true,
      });
      setStatusNote(
        phoneInput.trim()
          ? `Saved phone reminder number (${phoneInput.trim()}) · ${safeLead}m alert before each class & task.`
          : `Saved ${safeLead}m reminder lead time.`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save phone reminder settings.');
    } finally {
      setSavingPhone(false);
    }
  };

  const handleExportClassesAndTasksIcs = () => {
    setErrorMsg(null);
    setStatusNote(null);
    const dates = eachDateInRange(
      engineInput.referenceDate,
      addDays(engineInput.referenceDate, 21)
    );
    const upcomingClasses = dates.flatMap((d) =>
      getEffectiveSessionsForDate(d, engineInput)
        .filter((c) => c.status !== 'cancelled')
        .map((c) => ({
          key: c.key,
          subjectName: c.subjectName,
          subjectCode: c.subjectCode,
          date: c.date,
          startTime: c.startTime,
          endTime: c.endTime,
          room: c.room,
          sessionType: c.sessionType,
        }))
    );
    if (upcomingClasses.length === 0 && productivityEvents.length === 0) {
      setErrorMsg('No college classes or productivity tasks scheduled to export yet.');
      return;
    }
    const lead = notificationPrefs.reminderMinutesBefore || 15;
    const ics = exportScheduleWithClassesToIcs(upcomingClasses, productivityEvents, lead);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `attendwise-phone-reminders-${engineInput.referenceDate}.ics`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusNote(
      `Downloaded Phone Reminders (.ics) with ${upcomingClasses.length} college class${
        upcomingClasses.length === 1 ? '' : 'es'
      } & ${productivityEvents.length} task${
        productivityEvents.length === 1 ? '' : 's'
      } — each with a ${lead}-min phone notification alarm.`
    );
  };

  const handleSendTestPhoneAlert = async () => {
    setErrorMsg(null);
    if (typeof Notification === 'undefined') {
      setErrorMsg(
        'Device notifications are not available in this browser view. Use WhatsApp, SMS, or Download Phone Alarms (.ics) below to get alerts on your phone.'
      );
      return;
    }
    try {
      let perm = Notification.permission;
      if (perm !== 'granted') {
        perm = await Notification.requestPermission();
      }
      if (perm !== 'granted') {
        setErrorMsg(
          'Notification permission was blocked. Use WhatsApp, SMS, or Download Phone Alarms (.ics) below for reliable phone alerts.'
        );
        return;
      }
      new Notification(`AttendWise Reminder · ${date}`, {
        body:
          selectedDayClasses.length > 0
            ? `${selectedDayClasses.length} college class${
                selectedDayClasses.length === 1 ? '' : 'es'
              } starting with ${selectedDayClasses[0].subjectName} at ${selectedDayClasses[0].startTime}.`
            : `${selectedDayTasks.length} scheduled task${
                selectedDayTasks.length === 1 ? '' : 's'
              } on ${date}.`,
        tag: `attendwise-test-${date}`,
      });
      setStatusNote('Test reminder notification sent to this device.');
    } catch {
      setErrorMsg(
        'This preview window blocks popup notifications — open AttendWise on your phone browser or use WhatsApp/SMS/.ics reminders below.'
      );
    }
  };

  const startEditingTask = (ev: ProductivityEvent) => {
    setErrorMsg(null);
    setEditingTaskId(ev.id);
    const validCategory: ProductivityCategory = CATEGORIES.some((c) => c.value === ev.category)
      ? (ev.category as ProductivityCategory)
      : 'other';
    const validPriority: 'low' | 'medium' | 'high' =
      ev.priority === 'low' || ev.priority === 'high' ? ev.priority : 'medium';
    setEditDraft({
      title: ev.title,
      category: validCategory,
      date: ev.date,
      startTime: ev.startTime,
      endTime: ev.endTime,
      priority: validPriority,
      notes: ev.notes,
    });
  };

  const cancelEditingTask = () => {
    setEditingTaskId(null);
    setEditDraft(null);
  };

  const handleSaveTaskEdit = async (taskId: number) => {
    if (!editDraft || !editDraft.title.trim()) {
      setErrorMsg('Task title cannot be empty.');
      return;
    }
    if (editDraft.endTime <= editDraft.startTime) {
      setErrorMsg('End time must be after start time.');
      return;
    }
    setErrorMsg(null);
    setBusy(true);
    try {
      await onUpdateProductivity(taskId, {
        title: editDraft.title.trim(),
        category: editDraft.category,
        date: editDraft.date,
        startTime: editDraft.startTime,
        endTime: editDraft.endTime,
        priority: editDraft.priority,
        notes: editDraft.notes.trim(),
      });
      setStatusNote(`Updated "${editDraft.title.trim()}" on ${editDraft.date}.`);
      setEditingTaskId(null);
      setEditDraft(null);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update task.');
    } finally {
      setBusy(false);
    }
  };

  const appliedEventMap = useMemo(() => {
    const map = new Map<string, ProductivityEvent>();
    for (const p of productivityEvents) {
      map.set(`${p.date}|${p.title.toLowerCase().trim()}`, p);
    }
    return map;
  }, [productivityEvents]);

  const appliedKeySet = useMemo(
    () => new Set(appliedEventMap.keys()),
    [appliedEventMap]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (endTime <= startTime) {
      setErrorMsg('End time must be after start time.');
      return;
    }
    setErrorMsg(null);
    setBusy(true);
    try {
      await onCreateProductivity({
        title: title.trim(),
        category,
        date,
        startTime,
        endTime,
        completed: false,
        priority,
        notes: notes.trim(),
      });
      setTitle('');
      setNotes('');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create productivity block.');
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (fn: () => Promise<void>, fallbackMsg: string) => {
    setErrorMsg(null);
    setBusy(true);
    try {
      await fn();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : fallbackMsg);
    } finally {
      setBusy(false);
    }
  };

  const handleSendAgentMessage = async (overrideText?: string) => {
    const text = (overrideText ?? chatInput).trim();
    if (!text || agentBusy) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text,
    };
    const nextHistory = [...chatMessages, userMsg]
      .filter((m) => m.id !== 'welcome')
      .map((m) => ({ role: m.role, text: m.text }));

    setChatMessages((prev) => [...prev, userMsg]);
    if (!overrideText) setChatInput('');
    setAgentBusy(true);
    setErrorMsg(null);

    try {
      const result = await onAskAgent({
        message: text,
        history: nextHistory,
        referenceDate: engineInput.referenceDate,
      });
      const assistantMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: result.reply,
        executedActions: result.executedActions,
        blockedActions: result.blockedActions,
        pendingCalendarSyncs: result.pendingCalendarSyncs,
      };
      setChatMessages((prev) => [...prev, assistantMsg]);
      if (result.pendingCalendarSyncs && result.pendingCalendarSyncs.length > 0) {
        const firstSync = result.pendingCalendarSyncs[0];
        onRequestGoogleCalendarSync({
          mode: 'create',
          title: firstSync.title,
          date: firstSync.date,
          startTime: firstSync.startTime,
          endTime: firstSync.endTime,
          description: firstSync.notes,
          attendwiseProdId: firstSync.productivityId,
        });
      }
    } catch (err: unknown) {
      setChatMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          text:
            err instanceof Error
              ? `Could not process request: ${err.message}`
              : 'Could not reach the AI planner right now.',
        },
      ]);
    } finally {
      setAgentBusy(false);
    }
  };

  const handleRunLiveEventSearch = async (
    e?: React.FormEvent,
    overrides?: { topic?: string; website?: string; location?: string }
  ) => {
    if (e) e.preventDefault();
    const resolvedTopic = (overrides?.topic ?? eventTopic).trim();
    const resolvedLocation = (overrides?.location ?? eventLocation).trim();
    const resolvedWebsite = (overrides?.website ?? eventWebsite).trim();
    setSearchingEvents(true);
    setErrorMsg(null);
    setEventSearchNote(null);
    try {
      const res = await onSearchLiveEvents({
        referenceDate: engineInput.referenceDate,
        topic: resolvedTopic || 'tech hackathons and developer meetups',
        location: resolvedLocation || 'Online',
        website: resolvedWebsite || undefined,
      });
      const thisMonthPrefix = engineInput.referenceDate.slice(0, 7);
      const normalizedEvents: DiscoveredEventItem[] = (res.events || []).map((ev) => ({
        ...ev,
        location: (ev.location || ev.venue || 'Online').trim(),
        monthBucket:
          ev.monthBucket ||
          (ev.date?.slice(0, 7) === thisMonthPrefix ? 'this_month' : 'next_month'),
      }));
      const rawSources = res.groundingSources || res.sources || [];
      setDiscoveredEvents(normalizedEvents);
      setGroundingSources(
        rawSources
          .filter((s) => Boolean(s?.url))
          .map((s) => ({ title: s.title || s.url, url: s.url }))
      );
      setBrowsedSites(res.browsedSites || []);
      setEventSearchNote(res.note || null);
      setHasSearchedEvents(true);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to search live events.');
    } finally {
      setSearchingEvents(false);
    }
  };

  const handleApplyAndMarkGoing = async (ev: DiscoveredEventItem) => {
    const evKey = `${ev.date}|${ev.title.toLowerCase().trim()}`;
    if (appliedKeySet.has(evKey)) {
      setDate(ev.date);
      return;
    }
    setErrorMsg(null);
    setStatusNote(null);
    setBusy(true);
    try {
      const resolvedLocation = ev.location || ev.venue || 'Online';
      const safeNotes = `[Going] Applied via ${ev.applyUrl} · ${resolvedLocation}${
        ev.description ? ` — ${ev.description}` : ''
      }`.slice(0, 390);
      await onCreateProductivity({
        title: ev.title,
        category: ev.category || 'hackathon',
        date: ev.date,
        startTime: ev.startTime || '18:00',
        endTime: ev.endTime || '20:30',
        completed: false,
        priority: 'high',
        notes: safeNotes,
      });
      setDate(ev.date);
      setStatusNote(`Marked "${ev.title}" as Going on ${ev.date} (${ev.startTime}–${ev.endTime}).`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to mark event as Going.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportIcs = () => {
    setErrorMsg(null);
    setStatusNote(null);
    if (productivityEvents.length === 0) {
      setErrorMsg('No productivity sessions or applied events to export yet.');
      return;
    }
    const lead = notificationPrefs.reminderMinutesBefore || 15;
    const ics = exportProductivityToIcs(productivityEvents, lead);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `attendwise-productivity-${engineInput.referenceDate}.ics`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusNote(
      `Downloaded ${productivityEvents.length} event${productivityEvents.length === 1 ? '' : 's'} as .ics with ${lead}-min phone alarms.`
    );
  };

  const handleImportIcs = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg(null);
    setStatusNote(null);
    setBusy(true);
    try {
      const text = await file.text();
      const parsed = parseIcsEvents(text);
      if (parsed.length === 0) {
        setErrorMsg('No calendar events found in this .ics file.');
        return;
      }
      let addedCount = 0;
      const seenKeys = new Set(appliedKeySet);
      for (const item of parsed.slice(0, 60)) {
        const key = `${item.date}|${item.title.toLowerCase().trim()}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        await onCreateProductivity({
          title: item.title,
          category: /hack/i.test(item.title) ? 'hackathon' : 'coding',
          date: item.date,
          startTime: item.startTime,
          endTime: item.endTime,
          completed: item.completed,
          priority: 'medium',
          notes: item.notes ? `${item.notes} [ICS]`.slice(0, 390) : '[ICS]',
        });
        addedCount++;
      }
      setStatusNote(
        addedCount > 0
          ? `Imported ${addedCount} event${addedCount === 1 ? '' : 's'} from Google Calendar (.ics).`
          : 'All events in this .ics file are already in your AttendWise schedule.'
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse .ics calendar file.');
    } finally {
      setBusy(false);
    }
  };

  const thisMonthPrefix = engineInput.referenceDate.slice(0, 7);
  const thisMonthEvents = discoveredEvents.filter(
    (e) => (e.monthBucket || (e.date.slice(0, 7) === thisMonthPrefix ? 'this_month' : 'next_month')) === 'this_month'
  );
  const nextMonthEvents = discoveredEvents.filter(
    (e) => (e.monthBucket || (e.date.slice(0, 7) === thisMonthPrefix ? 'this_month' : 'next_month')) === 'next_month'
  );
  const selectedDayGcalEvents = gcalByDate.get(date) || [];

  return (
    <div className="space-y-6">
      {/* Header + Gmail & Google Calendar Two-Way Sync Control */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold font-display text-ink tracking-tight">
            Productivity &amp; Free-Day Planner
          </h1>
          <p className="text-xs text-muted mt-0.5">
            Protects 1-credit courses, labs, and your ≥75% minimum threshold while syncing with Gmail and Google Calendar.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {calendarConnected ? (
            <>
              <span className="text-xs text-safe font-medium inline-flex items-center gap-1.5">
                <CalendarCheck className="w-3.5 h-3.5" />
                Gmail &amp; Calendar connected
                {lastCalendarSyncAt ? ` · Synced ${lastCalendarSyncAt}` : ''}
              </span>
              <button
                type="button"
                disabled={emailScanBusy}
                onClick={() => void onScanEmails()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold aw-btn-3d disabled:opacity-50"
              >
                {emailScanBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Mail className="w-3.5 h-3.5" />
                )}
                {emailScanBusy ? 'Scanning Emails…' : 'Scan Emails & Fix Schedule'}
              </button>
              <button
                type="button"
                disabled={syncingCalendar}
                onClick={onSyncGoogleCalendar}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium aw-btn-3d-secondary text-ink disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingCalendar ? 'animate-spin' : ''}`} />
                {syncingCalendar ? 'Syncing…' : 'Sync Calendar'}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onConnectGoogleCalendar}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold aw-btn-3d whitespace-nowrap"
            >
              <Mail className="w-3.5 h-3.5" />
              Connect Gmail &amp; Calendar
            </button>
          )}

          <button
            type="button"
            onClick={handleExportIcs}
            title="Download .ics file to import into Google Calendar without OAuth"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium aw-btn-3d-secondary text-ink whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export .ics
          </button>

          <label
            title="Import a Google Calendar .ics export into AttendWise"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium aw-btn-3d-secondary text-ink cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Import .ics
            <input
              type="file"
              accept=".ics,text/calendar"
              className="hidden"
              onChange={handleImportIcs}
            />
          </label>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md">
          {errorMsg}
        </div>
      )}

      {emailError && (
        <div className="p-3.5 text-xs bg-warn-soft border border-warn/40 rounded-md flex flex-wrap items-center justify-between gap-2">
          <span className="text-ink">{emailError}</span>
          <button
            type="button"
            onClick={onConnectGoogleCalendar}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold aw-btn-3d"
          >
            <RefreshCw className="w-3 h-3" />
            Reconnect Gmail &amp; Calendar
          </button>
        </div>
      )}

      {calendarError && (() => {
        const lowerCalErr = calendarError.toLowerCase();
        const isAccessDenied =
          lowerCalErr.includes('access_denied') ||
          lowerCalErr.includes('testing mode') ||
          lowerCalErr.includes('test users');
        const isUnauthorizedDomain = lowerCalErr.includes('not authorized for this domain');
        const isPopupBlocked = lowerCalErr.includes('blocked the');
        const isPopupClosed = lowerCalErr.includes('popup was closed');
        const bannerTitle = isAccessDenied
          ? 'Google blocked this Gmail ("Error 403: access_denied")'
          : isUnauthorizedDomain
          ? 'This domain is not authorized in Firebase Auth'
          : isPopupBlocked
          ? 'Browser blocked the Google sign-in popup'
          : isPopupClosed
          ? 'Google Calendar & Gmail connection cancelled'
          : 'Google Calendar & Gmail connection failed';

        return (
          <div className="p-4 text-xs bg-warn-soft border border-warn/40 rounded-md space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="font-semibold text-ink">{bannerTitle}</div>
              {onClearCalendarError && (
                <button
                  type="button"
                  onClick={onClearCalendarError}
                  aria-label="Dismiss Google Calendar error"
                  className="p-0.5 text-muted hover:text-ink rounded shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <p className="text-muted leading-relaxed">{calendarError}</p>
            <ul className="list-disc list-inside space-y-1 text-ink/90">
              {isUnauthorizedDomain ? (
                <li>
                  <strong>Enable live sync locally:</strong> Add this hostname under Firebase Console → Authentication → Settings → Authorized domains for project <span className="font-mono font-semibold">inlaid-cocoa-gdzmz</span>, or point <span className="font-mono">firebase-applet-config.json</span> at your own Firebase project.
                </li>
              ) : (
                <li>
                  <strong>Live Gmail &amp; Calendar sync right now:</strong> Retry and select the Google account that owns this app (or add your Gmail as a Test user if you control <span className="font-mono font-semibold">inlaid-cocoa-gdzmz</span>).
                </li>
              )}
              <li>
                <strong>No OAuth setup needed:</strong> Use <strong>Paste / Upload Email</strong> to extract events &amp; fix your schedule, plus <strong>Download .ics</strong> / <strong>Open in GCal</strong> links for Calendar.
              </li>
            </ul>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onConnectGoogleCalendar}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold aw-btn-3d"
              >
                <RefreshCw className="w-3 h-3" />
                {isAccessDenied ? 'Retry with Owner Gmail' : 'Retry Connection'}
              </button>
              <button
                type="button"
                onClick={() => setShowManualEmailBox(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium bg-surface border border-rule text-ink hover:bg-subtle rounded"
              >
                <Mail className="w-3 h-3 text-accent" />
                Paste / Upload Email (No OAuth)
              </button>
              <button
                type="button"
                onClick={handleExportIcs}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium bg-surface border border-rule text-ink hover:bg-subtle rounded"
              >
                <Download className="w-3 h-3" />
                Download .ics
              </button>
            </div>
          </div>
        );
      })()}

      {(calendarSyncMessage || statusNote) && (
        <div className="p-3 text-xs text-safe bg-safe-soft border border-safe/30 rounded-md flex flex-wrap items-center justify-between gap-2">
          <span>{statusNote || calendarSyncMessage}</span>
          {canUndoEmailFixes && (
            <button
              type="button"
              disabled={undoingEmailFixes}
              onClick={() =>
                runAction(async () => {
                  await onUndoEmailFixes();
                  setStatusNote('Undid the last applied email schedule fixes and restored them to review.');
                }, 'Failed to undo last email fixes.')
              }
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-surface border border-rule text-ink hover:bg-subtle rounded disabled:opacity-50"
            >
              <RotateCcw className="w-3 h-3" />
              {undoingEmailFixes ? 'Undoing…' : `Undo Last Fixes (${undoEmailFixCount})`}
            </button>
          )}
        </div>
      )}

      {/* Email Schedule Tracker & Auto-Fixer */}
      <div className="aw-card-3d p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink flex items-center gap-2">
              <Mail className="w-4 h-4 text-accent" />
              Gmail Email Tracker &amp; Schedule Fixer
            </h2>
            <p className="text-xs text-muted">
              Tracks your event confirmations, hackathon invites, interviews, deadlines, and cancellations in Gmail and fixes your schedule without risking 1-credit classes, labs, or 75% attendance.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canUndoEmailFixes && (
              <button
                type="button"
                disabled={undoingEmailFixes}
                onClick={() =>
                  runAction(async () => {
                    await onUndoEmailFixes();
                    setStatusNote('Undid the last applied email schedule fixes and restored them to review.');
                  }, 'Failed to undo last email fixes.')
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-warn-soft border border-warn/40 text-ink hover:opacity-90 rounded-lg disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {undoingEmailFixes ? 'Undoing…' : `Undo Last Fixes (${undoEmailFixCount})`}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowManualEmailBox((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium aw-btn-3d-secondary text-ink"
            >
              {showManualEmailBox ? 'Hide Paste Email' : 'Paste / Upload Email'}
            </button>
            <button
              type="button"
              disabled={emailScanBusy}
              onClick={() => void onScanEmails()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold aw-btn-3d disabled:opacity-50"
            >
              {emailScanBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Mail className="w-3.5 h-3.5" />
              )}
              {emailScanBusy
                ? 'Scanning…'
                : calendarConnected
                ? 'Scan Gmail & Propose Fixes'
                : 'Connect Gmail & Scan Inbox'}
            </button>
          </div>
        </div>

        {showManualEmailBox && (
          <div className="p-3.5 rounded-md bg-subtle/70 border border-rule space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-ink">
                Works on any Gmail without Google OAuth approval — paste email text or upload .eml / .txt
              </span>
              <label className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-surface border border-rule rounded cursor-pointer hover:bg-subtle">
                <Upload className="w-3 h-3" />
                Upload .eml / .txt
                <input
                  type="file"
                  accept=".eml,.txt,message/rfc822,text/plain"
                  className="hidden"
                  onChange={async (ev) => {
                    const file = ev.target.files?.[0];
                    ev.target.value = '';
                    if (!file) return;
                    const text = await file.text();
                    setManualEmailText(text.slice(0, 12000));
                    await onAnalyzeManualEmails(text, file.name);
                  }}
                />
              </label>
            </div>
            <textarea
              rows={4}
              value={manualEmailText}
              onChange={(ev) => setManualEmailText(ev.target.value)}
              placeholder={'Paste one or more emails (separate multiple emails with ---)\nExample:\nSubject: Registration confirmed: BuildAI Hackathon 2026\nYour slot is confirmed for Dec 24, 2026 from 6:00 PM to 9:00 PM. Link: https://unstop.com/...'}
              className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={emailScanBusy || !manualEmailText.trim()}
                onClick={() => void onAnalyzeManualEmails(manualEmailText, 'Pasted Email')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold aw-btn-3d disabled:opacity-50"
              >
                {emailScanBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                Analyze Email &amp; Fix Schedule
              </button>
            </div>
          </div>
        )}

        {!emailAnalysis ? (
          <div className="p-3.5 rounded-md bg-subtle/60 border border-rule text-xs text-muted">
            {calendarConnected
              ? 'Click "Scan Gmail & Propose Fixes" to inspect your recent inbox for registrations, invites, deadlines, or cancellations and fix conflicting productivity tasks.'
              : 'Connect Gmail & Calendar to scan automatically — or click "Paste / Upload Email" right now to extract events and fix your schedule on any Gmail account while OAuth verification is pending.'}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-subtle/70 border border-rule rounded-md px-3.5 py-2.5">
              <span className="text-ink font-medium">{emailAnalysis.summary}</span>
              <span className="font-mono text-[11px] text-muted">
                {emailAnalysis.scannedCount} scanned · {emailAnalysis.relevantCount} matched
                {lastEmailScanAt ? ` · ${lastEmailScanAt}` : ''}
              </span>
            </div>

            {emailAnalysis.findings.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Tracked Emails ({emailAnalysis.findings.length})
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {emailAnalysis.findings.slice(0, 6).map((f) => (
                    <div
                      key={f.emailId}
                      className="p-3 rounded-md border border-rule bg-surface space-y-1 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-semibold text-ink line-clamp-1">
                          {f.eventTitle || f.subject}
                        </span>
                        <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-accent-soft text-accent shrink-0">
                          {f.emailType}
                        </span>
                      </div>
                      <div className="text-[11px] text-muted truncate">{f.from}</div>
                      <div className="text-[11px] font-mono text-muted">
                        {f.extractedDate} · {f.extractedStartTime}–{f.extractedEndTime}
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="text-[11px] text-muted line-clamp-1">{f.statusSummary}</span>
                        {f.link && (
                          <a
                            href={f.link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline shrink-0"
                          >
                            Open
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {emailAnalysis.proposedFixes.length > 0 && (
              <div className="space-y-2.5 pt-1 border-t border-rule">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                    Review &amp; Confirm Schedule Fixes ({emailAnalysis.proposedFixes.length})
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-xs text-muted cursor-pointer">
                    <input
                      type="checkbox"
                      checked={alsoSyncEmailFixesToGcal}
                      onChange={(e) => setAlsoSyncEmailFixesToGcal(e.target.checked)}
                      className="rounded border-rule"
                    />
                    Also queue added blocks to Google Calendar
                  </label>
                </div>

                <div className="space-y-2">
                  {emailAnalysis.proposedFixes.map((fx) => {
                    const checked = !uncheckedFixIds.has(fx.id);
                    const actionLabel =
                      fx.type === 'cancel_existing'
                        ? 'Delete Cancelled'
                        : fx.type === 'reschedule'
                        ? 'Reschedule'
                        : 'Add to Schedule';
                    const badgeColor =
                      fx.type === 'cancel_existing'
                        ? 'bg-crit-soft text-crit'
                        : fx.type === 'reschedule'
                        ? 'bg-warn-soft text-warn'
                        : 'bg-safe-soft text-safe';
                    return (
                      <div
                        key={fx.id}
                        className="p-3 rounded-md border border-rule bg-surface flex items-start justify-between gap-3 text-xs"
                      >
                        <label className="flex items-start gap-2.5 min-w-0 cursor-pointer flex-1">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setUncheckedFixIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(fx.id)) next.delete(fx.id);
                                else next.add(fx.id);
                                return next;
                              });
                            }}
                            className="mt-1 rounded border-rule shrink-0"
                          />
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded ${badgeColor}`}>
                                {actionLabel}
                              </span>
                              <span className="font-semibold text-ink">{fx.title}</span>
                              <span className="font-mono text-[11px] text-muted">
                                {fx.date} · {fx.startTime}–{fx.endTime}
                              </span>
                            </div>
                            <p className="text-[11px] text-muted">
                              {fx.reason} <span className="text-safe font-medium">· {fx.attendanceNote}</span>
                            </p>
                            {fx.conflictWarning && (
                              <p className="text-[11px] text-crit font-medium">
                                Warning: {fx.conflictWarning}
                              </p>
                            )}
                          </div>
                        </label>
                        <button
                          type="button"
                          onClick={() => onDismissEmailFix(fx.id)}
                          title="Delete / ignore this proposed fix"
                          aria-label="Delete proposed fix"
                          className="p-1 text-muted hover:text-crit shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    disabled={
                      applyingFixes ||
                      emailAnalysis.proposedFixes.filter((fx) => !uncheckedFixIds.has(fx.id)).length === 0
                    }
                    onClick={async () => {
                      const chosen = emailAnalysis.proposedFixes.filter(
                        (fx) => !uncheckedFixIds.has(fx.id)
                      );
                      if (chosen.length === 0) return;
                      setApplyingFixes(true);
                      setErrorMsg(null);
                      try {
                        await onApplyEmailFixes(chosen, alsoSyncEmailFixesToGcal);
                        setStatusNote(
                          `Applied ${chosen.length} email schedule fix${chosen.length === 1 ? '' : 'es'} while keeping your 1-credit, lab, and ≥75% rules protected.`
                        );
                      } catch (err: unknown) {
                        setErrorMsg(
                          err instanceof Error ? err.message : 'Failed to apply schedule fixes.'
                        );
                      } finally {
                        setApplyingFixes(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold aw-btn-3d disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {applyingFixes
                      ? 'Applying Fixes…'
                      : `Confirm & Apply Selected Fixes (${
                          emailAnalysis.proposedFixes.filter((fx) => !uncheckedFixIds.has(fx.id)).length
                        })`}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 1. Rule-Protected 21-Day Availability Explorer */}
      <div className="aw-card-3d p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-ink flex items-center gap-2">
              <Compass className="w-4 h-4 text-accent" />
              Upcoming 21-Day Availability Explorer
            </h2>
            <p className="text-xs text-muted">
              Includes your college classes, 1-credit/lab blocks, and ≥75% checks. Working days without classes entered yet are flagged so you never accidentally drop to 0%.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted">
            <span className="text-safe font-medium">Holiday / Weekend</span>
            <span>·</span>
            <span className="text-accent font-medium">Safe (≥75%)</span>
            <span>·</span>
            <span className="text-crit font-medium">1-Credit / Risk</span>
            <span>·</span>
            <span className="text-warn font-medium">Lab / Add Classes</span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
          {freeDays.map((day) => {
            const isSelected = day.date === date;
            const gcalCount = (gcalByDate.get(day.date) || []).length;
            const tone =
              day.reason === 'holiday' || day.reason === 'non_working_day'
                ? 'bg-safe-soft border-safe/35 text-ink'
                : day.reason === 'attendance_safe_day'
                ? 'bg-accent-soft border-accent/35 text-ink'
                : day.reason === 'blocked_one_credit'
                ? 'bg-crit-soft border-crit/35 text-ink'
                : day.reason === 'blocked_lab' || day.isMissingWorkingDayTimetable
                ? 'bg-warn-soft border-warn/40 text-ink'
                : 'bg-crit-soft/60 border-crit/30 text-ink';

            const statusLabel =
              day.reason === 'holiday'
                ? 'Holiday'
                : day.reason === 'non_working_day'
                ? 'Weekend Off'
                : day.isMissingWorkingDayTimetable
                ? day.hasTimetableConfigured
                  ? 'Add Classes'
                  : 'Setup Req'
                : day.reason === 'attendance_safe_day'
                ? `${day.scheduledClassCount}c (Safe ≥75%)`
                : day.reason === 'blocked_one_credit'
                ? `${day.scheduledClassCount}c · 1-Cr`
                : day.reason === 'blocked_lab'
                ? `${day.scheduledClassCount}c · Lab`
                : `${day.scheduledClassCount}c (<75% Risk)`;

            return (
              <button
                key={day.date}
                type="button"
                onClick={() => setDate(day.date)}
                className={`p-2.5 rounded-md border text-left transition-colors ${tone} ${
                  isSelected ? 'ring-2 ring-accent' : 'hover:border-ink/30'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                  <span>{day.dayName}</span>
                  <span>{day.date.slice(5)}</span>
                </div>
                <div className="text-xs font-semibold mt-1 truncate">
                  {statusLabel}
                </div>
                {(day.existingProductivityCount > 0 || gcalCount > 0) && (
                  <div className="text-[10px] text-stamp mt-0.5 font-mono tabular-nums truncate">
                    {day.existingProductivityCount > 0
                      ? `${day.existingProductivityCount} task${day.existingProductivityCount === 1 ? '' : 's'}`
                      : ''}
                    {day.existingProductivityCount > 0 && gcalCount > 0 ? ' · ' : ''}
                    {gcalCount > 0 ? `${gcalCount} GCal` : ''}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* Selected Day Strict Rule Breakdown */}
        <div className="p-4 rounded-md bg-subtle/70 border border-rule text-xs space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
            <div className="space-y-1.5">
              <div>
                <span className="font-semibold text-ink font-mono tabular-nums">{date}:</span>{' '}
                {selectedDateImpact.isHoliday && selectedDayClasses.length === 0 ? (
                  <span className="text-safe font-medium">
                    College holiday ({selectedDateImpact.holidayTitle}) — full day open for projects or events.
                  </span>
                ) : selectedDayClasses.length === 0 ? (
                  selectedDayRuleInfo?.isMissingWorkingDayTimetable ? (
                    <span className="text-warn font-medium">
                      {selectedDayRuleInfo.blockReasonText}
                    </span>
                  ) : (
                    <span className="text-safe font-medium">
                      Weekend / non-working day with no classes scheduled — open for personal development.
                    </span>
                  )
                ) : selectedDayRuleInfo?.eligibleForProductivityLeave ? (
                  <span className="text-accent font-medium">
                    {selectedDayClasses.length}{' '}
                    {selectedDayClasses.length === 1 ? 'class' : 'classes'} scheduled (no 1-credit or lab sessions, and attendance stays ≥75% if skipped).
                  </span>
                ) : (
                  <span className="text-crit font-medium">
                    {selectedDayRuleInfo?.blockReasonText ||
                      'Full-day leave blocked to keep attendance ≥75% and protect 1-credit/lab sessions.'}{' '}
                    Attend these classes and plan tasks outside class hours.
                  </span>
                )}
              </div>
              {selectedDayRuleInfo?.isMissingWorkingDayTimetable && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => onNavigateTab('attendance')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-accent text-accent-ink rounded hover:opacity-90"
                  >
                    <BookOpen className="w-3 h-3" />
                    Add {selectedDayRuleInfo.dayName} Classes (Timetable)
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('settings')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-surface border border-rule text-ink rounded hover:bg-subtle"
                  >
                    Change Working Days (Settings)
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {selectedDayRuleInfo?.eligibleForProductivityLeave &&
                selectedDayClasses.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        () => onMarkSafeLeave(date, 'Productivity Day (≥75% Safe)'),
                        'Failed to save planned leave.'
                      )
                    }
                    className="px-2.5 py-1 text-[11px] font-medium bg-accent-soft text-accent border border-accent/30 rounded hover:bg-accent/15 disabled:opacity-50"
                  >
                    Mark Safe Day Off
                  </button>
                )}
              <button
                type="button"
                onClick={handleExportClassesAndTasksIcs}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-surface border border-rule text-ink hover:bg-subtle rounded"
              >
                <Bell className="w-3 h-3 text-accent" />
                Classes + Alerts (.ics)
              </button>
              <span className="font-mono tabular-nums text-[11px] text-muted">
                {selectedDayClasses.length}{' '}
                {selectedDayClasses.length === 1 ? 'class' : 'classes'} on {date}
              </span>
            </div>
          </div>

          {/* College Classes on Selected Day */}
          <div className="pt-2.5 border-t border-rule/60 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-ink inline-flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 text-accent" />
                College Classes on {date} ({selectedDayClasses.length})
              </span>
              <button
                type="button"
                onClick={() => onNavigateTab('attendance')}
                className="text-[11px] font-medium text-accent hover:underline"
              >
                Edit Weekly Timetable →
              </button>
            </div>

            {selectedDayClasses.length === 0 ? (
              <p className="text-[11px] text-muted">
                {selectedDayRuleInfo?.isMissingWorkingDayTimetable
                  ? `No college classes entered for ${selectedDayRuleInfo.dayName} yet — do NOT skip this working day until you enter your ${selectedDayRuleInfo.dayName} classes or mark it non-working in Settings.`
                  : 'No college classes scheduled on this day.'}
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {selectedDayClasses.map((cls) => {
                  const subj = subjectMap.get(cls.subjectId);
                  const fc = forecastMap.get(cls.subjectId);
                  const imp = selectedDayImpactMap.get(cls.subjectId);
                  const isOneCredit = isOneCreditSubject(subj);
                  const isLab = isLabSession(cls);
                  const currentPct = fc?.currentPercentage;
                  const pctBadgeTone =
                    currentPct === null || currentPct === undefined || currentPct < 75
                      ? 'text-crit bg-crit-soft border-crit/30'
                      : currentPct < 80
                      ? 'text-warn bg-warn-soft border-warn/30'
                      : 'text-safe bg-safe-soft border-safe/30';

                  return (
                    <div
                      key={cls.key}
                      className="p-2.5 rounded border border-rule bg-surface flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: cls.subjectColor }}
                          />
                          <span className="font-semibold text-ink truncate">
                            {cls.subjectName}
                          </span>
                          {isOneCredit && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-crit-soft text-crit">
                              1-Cr
                            </span>
                          )}
                          {isLab && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-warn-soft text-warn">
                              LAB
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-muted">
                          {cls.startTime}–{cls.endTime}
                          {cls.room ? ` · ${cls.room}` : ''}
                          {cls.subjectCode ? ` · ${cls.subjectCode}` : ''}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className={`px-1.5 py-0.5 rounded border font-mono ${pctBadgeTone}`}>
                            Now:{' '}
                            {currentPct !== null && currentPct !== undefined
                              ? `${currentPct.toFixed(1)}%`
                              : '0% logged'}
                          </span>
                          {imp && (
                            <span className="text-muted font-mono">
                              If missed: {imp.immediateIfMissedPct.toFixed(1)}%
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            onRequestGoogleCalendarSync({
                              mode: 'create',
                              title: `[Class] ${cls.subjectName}`,
                              date: cls.date,
                              startTime: cls.startTime,
                              endTime: cls.endTime,
                              description: `AttendWise college class reminder${
                                cls.room ? ` · Room: ${cls.room}` : ''
                              } · Keep attendance ≥75%!`,
                            })
                          }
                          title={`Sync ${cls.subjectName} to Google Calendar with ${notificationPrefs.reminderMinutesBefore || 15}-min phone alert`}
                          aria-label={`Add phone reminder for ${cls.subjectName}`}
                          className="p-1.5 text-muted hover:text-accent bg-subtle rounded"
                        >
                          <Bell className="w-3.5 h-3.5" />
                        </button>
                        <a
                          href={buildGoogleCalendarTemplateUrl({
                            title: `[Class] ${cls.subjectName}`,
                            date: cls.date,
                            startTime: cls.startTime,
                            endTime: cls.endTime,
                            description: `AttendWise college class reminder${
                              cls.room ? ` · Room: ${cls.room}` : ''
                            }`,
                          })}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open class reminder in Google Calendar"
                          aria-label="Open class reminder in Google Calendar"
                          className="p-1.5 text-muted hover:text-accent bg-subtle rounded"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {selectedDayGcalEvents.length > 0 && (
            <div className="pt-2 border-t border-rule/60 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted">
              <span className="font-semibold text-ink">Google Calendar on {date}:</span>
              {selectedDayGcalEvents.map((g) => (
                <span key={g.id} className="inline-flex items-center gap-1.5 font-mono tabular-nums text-accent">
                  {g.isAllDay ? 'All day' : `${g.startTime}–${g.endTime}`} · {g.summary}
                  {g.htmlLink && (
                    <a
                      href={g.htmlLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Edit or delete in Google Calendar"
                      className="text-muted hover:text-accent"
                    >
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </span>
              ))}
            </div>
          )}

          {/* Scheduled Tasks / Applied Events on Selected Day (Direct Edit & Delete) */}
          <div className="pt-2.5 border-t border-rule/60 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-ink">
                Scheduled Tasks on {date} ({selectedDayTasks.length})
              </span>
              {selectedDayTasks.length > 0 && (
                <div className="flex items-center gap-2">
                  {confirmClearDayDate === date ? (
                    <div className="inline-flex items-center gap-1.5 bg-crit-soft border border-crit/30 rounded px-2 py-1 text-[11px]">
                      <span className="text-crit font-medium">
                        Delete all {selectedDayTasks.length} tasks?
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(async () => {
                            const ids = selectedDayTasks.map((t) => t.id);
                            await onDeleteMultipleProductivity(ids);
                            setConfirmClearDayDate(null);
                            setStatusNote(`Deleted ${ids.length} task${ids.length === 1 ? '' : 's'} from ${date}.`);
                          }, 'Failed to clear tasks on selected day.')
                        }
                        className="px-2 py-0.5 bg-crit text-white font-semibold rounded hover:opacity-90 disabled:opacity-50"
                      >
                        Yes, Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearDayDate(null)}
                        className="px-1.5 py-0.5 text-ink hover:underline"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearDayDate(date)}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-crit bg-crit-soft border border-crit/30 rounded hover:opacity-90"
                    >
                      <Trash2 className="w-3 h-3" />
                      Clear Day ({selectedDayTasks.length})
                    </button>
                  )}
                </div>
              )}
            </div>

            {selectedDayTasks.length === 0 ? (
              <p className="text-[11px] text-muted">
                No tasks scheduled on {date}. Add one below or pick another day.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-0.5">
                {selectedDayTasks.map((task) => {
                  const isEditingThis = editingTaskId === task.id && editDraft;
                  if (isEditingThis) {
                    return (
                      <div
                        key={task.id}
                        className="p-2.5 rounded border border-accent/40 bg-surface space-y-2"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={editDraft.title}
                            onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                            placeholder="Task title"
                            className="px-2.5 py-1.5 border border-rule rounded text-xs bg-surface text-ink"
                          />
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              value={editDraft.category}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  category: e.target.value as ProductivityCategory,
                                })
                              }
                              className="px-2 py-1.5 border border-rule rounded text-xs bg-surface text-ink"
                            >
                              {EDIT_CATEGORIES.map((c) => (
                                <option key={c.value} value={c.value}>
                                  {c.label}
                                </option>
                              ))}
                            </select>
                            <select
                              value={editDraft.priority}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  priority: e.target.value as 'low' | 'medium' | 'high',
                                })
                              }
                              className="px-2 py-1.5 border border-rule rounded text-xs bg-surface text-ink"
                            >
                              <option value="high">High</option>
                              <option value="medium">Medium</option>
                              <option value="low">Low</option>
                            </select>
                          </div>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          <input
                            type="date"
                            value={editDraft.date}
                            onChange={(e) => setEditDraft({ ...editDraft, date: e.target.value })}
                            className="px-2 py-1 border border-rule rounded text-xs font-mono bg-surface text-ink"
                          />
                          <input
                            type="time"
                            value={editDraft.startTime}
                            onChange={(e) => setEditDraft({ ...editDraft, startTime: e.target.value })}
                            className="px-2 py-1 border border-rule rounded text-xs font-mono bg-surface text-ink"
                          />
                          <input
                            type="time"
                            value={editDraft.endTime}
                            onChange={(e) => setEditDraft({ ...editDraft, endTime: e.target.value })}
                            className="px-2 py-1 border border-rule rounded text-xs font-mono bg-surface text-ink"
                          />
                        </div>
                        <input
                          type="text"
                          value={editDraft.notes}
                          onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                          placeholder="Notes / link"
                          className="w-full px-2.5 py-1 border border-rule rounded text-xs bg-surface text-ink"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={cancelEditingTask}
                            className="px-2.5 py-1 text-[11px] font-medium bg-surface border border-rule rounded text-ink hover:bg-subtle"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleSaveTaskEdit(task.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold aw-btn-3d disabled:opacity-50"
                          >
                            <Save className="w-3 h-3" />
                            Save
                          </button>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={task.id}
                      className="px-3 py-2 rounded border border-rule bg-surface flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(() => onToggleComplete(task), 'Failed to update task status.')
                          }
                          aria-label="Toggle completed"
                          className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 ${
                            task.completed
                              ? 'bg-safe border-safe text-surface'
                              : 'border-rule bg-surface hover:border-accent'
                          }`}
                        >
                          {task.completed && <Check className="w-2.5 h-2.5" />}
                        </button>
                        <div className="min-w-0">
                          <span
                            className={`font-medium truncate block ${
                              task.completed ? 'line-through text-muted' : 'text-ink'
                            }`}
                          >
                            {task.title}
                          </span>
                          <span className="text-[10px] font-mono text-muted">
                            {task.startTime}–{task.endTime} ·{' '}
                            <span className="font-sans capitalize">{task.category}</span>
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => startEditingTask(task)}
                          title="Edit task"
                          aria-label="Edit task"
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-ink bg-subtle hover:bg-accent-soft hover:text-accent rounded"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              await onDeleteProductivity(task.id);
                              setStatusNote(`Deleted "${task.title}" from ${task.date}.`);
                            }, 'Failed to delete task.')
                          }
                          title="Delete task"
                          aria-label="Delete task"
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-crit bg-crit-soft hover:opacity-90 rounded disabled:opacity-40"
                        >
                          <Trash2 className="w-3 h-3" />
                          Delete
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Phone Reminder Message & Alerts */}
          <div className="pt-2.5 border-t border-rule/60 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowPhoneReminderPanel((v) => !v)}
                className="font-semibold text-ink inline-flex items-center gap-1.5 hover:text-accent"
              >
                <Smartphone className="w-3.5 h-3.5 text-accent" />
                Phone Reminder Message for {date}
                <span className="text-[10px] font-mono text-muted">
                  ({showPhoneReminderPanel ? 'Hide' : 'Show'})
                </span>
              </button>
              <span className="text-[11px] text-muted">
                SMS, WhatsApp, or Phone Calendar (.ics alarms)
              </span>
            </div>

            {showPhoneReminderPanel && (
              <div className="p-3 rounded-md border border-rule bg-surface space-y-2.5">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="flex-1 min-w-[180px]">
                    <label className="block text-[10px] font-medium text-muted mb-1">
                      Your Phone Number (with country code, e.g. +91...)
                    </label>
                    <input
                      type="tel"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      placeholder="+91 98765 43210"
                      className="w-full px-2.5 py-1.5 border border-rule rounded text-xs font-mono bg-canvas text-ink placeholder:text-muted/70"
                    />
                  </div>
                  <div className="w-28">
                    <label className="block text-[10px] font-medium text-muted mb-1">
                      Alert Before (min)
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={120}
                      value={leadMinutesInput}
                      onChange={(e) => setLeadMinutesInput(Number(e.target.value) || 15)}
                      className="w-full px-2.5 py-1.5 border border-rule rounded text-xs font-mono bg-canvas text-ink"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={savingPhone}
                    onClick={() => void handleSavePhoneSettings()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold aw-btn-3d disabled:opacity-50"
                  >
                    <Save className="w-3 h-3" />
                    {savingPhone ? 'Saving…' : 'Save'}
                  </button>
                </div>

                <pre className="p-2.5 rounded bg-subtle/80 border border-rule text-[11px] font-mono text-ink whitespace-pre-wrap leading-relaxed max-h-[150px] overflow-y-auto">
                  {phoneReminderMessage}
                </pre>

                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={buildWhatsAppReminderUrl(phoneInput, phoneReminderMessage)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold bg-safe text-white rounded hover:opacity-90"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    Send to WhatsApp
                  </a>
                  <a
                    href={buildSmsReminderUrl(phoneInput, phoneReminderMessage)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold bg-accent text-accent-ink rounded hover:opacity-90"
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    Send SMS Reminder
                  </a>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(phoneReminderMessage);
                        setCopiedReminder(true);
                        window.setTimeout(() => setCopiedReminder(false), 2000);
                      } catch {
                        setErrorMsg('Could not copy automatically — select the preview text above.');
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium bg-subtle border border-rule text-ink rounded hover:bg-canvas"
                  >
                    {copiedReminder ? <Check className="w-3 h-3 text-safe" /> : <Copy className="w-3 h-3" />}
                    {copiedReminder ? 'Copied!' : 'Copy Message'}
                  </button>
                  <button
                    type="button"
                    onClick={handleExportClassesAndTasksIcs}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium bg-subtle border border-rule text-ink rounded hover:bg-canvas"
                  >
                    <Download className="w-3 h-3 text-accent" />
                    Download Phone Alarms (.ics)
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSendTestPhoneAlert()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium bg-subtle border border-rule text-ink rounded hover:bg-canvas"
                  >
                    <Bell className="w-3 h-3 text-warn" />
                    Test Live Alert
                  </button>
                </div>
                <p className="text-[10px] text-muted">
                  Direct background SMS isn&apos;t sent without a carrier gateway — tap <strong>WhatsApp</strong> / <strong>SMS</strong> to deliver the message straight to your phone, or import the <strong>.ics</strong> file for automatic ringing alarms on every college class &amp; task.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 2. Conversational AI Productivity Agent + Live Web Event Finder */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Conversational AI Agent */}
        <div className="xl:col-span-6 aw-card-3d flex flex-col overflow-hidden">
          <div className="px-5 py-4 border-b border-rule flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-ink flex items-center gap-2">
                <Bot className="w-4 h-4 text-accent" />
                AI Productivity &amp; Schedule Agent
              </h2>
              <p className="text-xs text-muted">
                Chat naturally to schedule sprints, check safe dates, or update subject credits.
              </p>
            </div>
            <span className="text-[11px] font-mono text-muted">Rule-Aware</span>
          </div>

          <div className="p-4 space-y-3 max-h-[340px] overflow-y-auto bg-canvas/35">
            {chatMessages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[90%] rounded-lg px-3.5 py-2.5 text-xs leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-accent text-accent-ink'
                      : 'bg-surface border border-rule text-ink'
                  }`}
                >
                  <p className="whitespace-pre-line">{msg.text}</p>

                  {msg.executedActions && msg.executedActions.length > 0 && (
                    <div className="mt-2 pt-2 border-t border-rule/60 space-y-1">
                      {msg.executedActions.map((act, i) => (
                        <div key={i} className="flex items-start gap-1.5 text-[11px] text-safe font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{act.summary}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {msg.blockedActions && msg.blockedActions.length > 0 && (
                    <div className="mt-2 pt-2 border-t border-rule/60 space-y-1">
                      {msg.blockedActions.map((blk, i) => (
                        <div key={i} className="flex items-start gap-1.5 text-[11px] text-crit font-medium">
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{blk.reason}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {msg.pendingCalendarSyncs && msg.pendingCalendarSyncs.length > 0 && (
                    <div className="mt-2 pt-2 border-t border-rule/60 flex flex-wrap gap-2">
                      {msg.pendingCalendarSyncs.map((syncItem, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            onRequestGoogleCalendarSync({
                              mode: 'create',
                              title: syncItem.title,
                              date: syncItem.date,
                              startTime: syncItem.startTime,
                              endTime: syncItem.endTime,
                              description: syncItem.notes,
                              attendwiseProdId: syncItem.productivityId,
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-accent-soft text-accent border border-accent/30 rounded hover:bg-accent/15"
                        >
                          <Calendar className="w-3 h-3" />
                          Add &ldquo;{syncItem.title}&rdquo; to Google Calendar
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {agentBusy && (
              <div className="flex items-center gap-2 text-xs text-muted px-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
                Planning around your timetable &amp; 75% threshold…
              </div>
            )}
          </div>

          <div className="px-4 py-2.5 border-t border-rule bg-subtle/40 flex flex-wrap gap-1.5">
            {STARTER_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={agentBusy}
                onClick={() => handleSendAgentMessage(prompt)}
                className="text-[11px] px-2.5 py-1 bg-surface border border-rule rounded-md text-muted hover:text-ink hover:border-accent/40 transition-colors text-left"
              >
                {prompt}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendAgentMessage();
            }}
            className="p-3 border-t border-rule flex items-center gap-2"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="e.g. Plan a 2h system design block on my next safe evening…"
              className="flex-1 px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
            />
            <button
              type="submit"
              disabled={agentBusy || !chatInput.trim()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold aw-btn-3d disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              Send
            </button>
          </form>
        </div>

        {/* Live Web Event Discovery (This Month & Next Month) */}
        <div className="xl:col-span-6 aw-card-3d flex flex-col overflow-hidden">
          <div className="px-5 py-4 border-b border-rule flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-ink flex items-center gap-2">
                <Globe className="w-4 h-4 text-accent" />
                Live Evening Events (This Month &amp; Next Month)
              </h2>
              <p className="text-xs text-muted">
                Browse events and open registration links first — click &ldquo;I Applied — Mark Going&rdquo; only after you actually apply.
              </p>
            </div>
            <Sparkles className="w-4 h-4 text-warn shrink-0" />
          </div>

          <form onSubmit={(e) => void handleRunLiveEventSearch(e)} className="p-4 border-b border-rule space-y-3 bg-subtle/30">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-muted mb-1">
                  Content / Theme / Topic
                </label>
                <input
                  type="text"
                  value={eventTopic}
                  onChange={(e) => setEventTopic(e.target.value)}
                  placeholder="e.g. Cybersecurity CTF, Robotics, AI, UI/UX, DSA"
                  className="w-full px-3 py-1.5 border border-rule rounded-md text-xs bg-surface text-ink"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-muted mb-1">
                  City / Mode
                </label>
                <input
                  type="text"
                  value={eventLocation}
                  onChange={(e) => setEventLocation(e.target.value)}
                  placeholder="e.g. Bengaluru or Online"
                  className="w-full px-3 py-1.5 border border-rule rounded-md text-xs bg-surface text-ink"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-muted mb-1">
                Specific Website or URL (optional — leave blank to search all platforms)
              </label>
              <input
                type="text"
                value={eventWebsite}
                onChange={(e) => setEventWebsite(e.target.value)}
                placeholder="e.g. unstop.com, devpost.com, lu.ma/bengaluru, ctftime.org, or any https:// site"
                className="w-full px-3 py-1.5 border border-rule rounded-md text-xs bg-surface text-ink"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-muted mr-1">
                  Themes:
                </span>
                {[
                  'AI & Agents',
                  'Cybersecurity CTF',
                  'Robotics & IoT',
                  'DSA / Coding',
                  'UI/UX Design',
                  'Web3 / Startups',
                ].map((presetTopic) => (
                  <button
                    key={presetTopic}
                    type="button"
                    disabled={searchingEvents}
                    onClick={() => {
                      setEventTopic(presetTopic);
                      void handleRunLiveEventSearch(undefined, { topic: presetTopic });
                    }}
                    className={`text-[11px] px-2 py-0.5 border rounded-md transition-colors ${
                      eventTopic.toLowerCase() === presetTopic.toLowerCase()
                        ? 'bg-accent-soft border-accent/40 text-accent font-medium'
                        : 'bg-surface border-rule text-muted hover:text-ink'
                    }`}
                  >
                    {presetTopic}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-muted mr-1">
                  Websites:
                </span>
                {[
                  { label: 'All Sites', value: '' },
                  { label: 'unstop.com', value: 'unstop.com' },
                  { label: 'devpost.com', value: 'devpost.com' },
                  { label: 'lu.ma/bengaluru', value: 'lu.ma/bengaluru' },
                  { label: 'ctftime.org', value: 'ctftime.org' },
                  { label: 'codeforces.com', value: 'codeforces.com' },
                  { label: 'gdg.community.dev', value: 'gdg.community.dev' },
                ].map((siteOpt) => (
                  <button
                    key={siteOpt.label}
                    type="button"
                    disabled={searchingEvents}
                    onClick={() => {
                      setEventWebsite(siteOpt.value);
                      void handleRunLiveEventSearch(undefined, { website: siteOpt.value });
                    }}
                    className={`text-[11px] px-2 py-0.5 border rounded-md transition-colors ${
                      eventWebsite.trim().toLowerCase() === siteOpt.value.toLowerCase()
                        ? 'bg-accent-soft border-accent/40 text-accent font-medium'
                        : 'bg-surface border-rule text-muted hover:text-ink'
                    }`}
                  >
                    {siteOpt.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={searchingEvents}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold aw-btn-3d disabled:opacity-50"
            >
              {searchingEvents ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Browsing Websites for Events…
                </>
              ) : (
                <>
                  <Globe className="w-3.5 h-3.5" />
                  Search Upcoming Events
                </>
              )}
            </button>
          </form>

          <div className="p-4 space-y-4 max-h-[420px] overflow-y-auto">
            {hasSearchedEvents && browsedSites.length > 0 && (
              <div className="text-[11px] text-muted flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-ink">Browsed live:</span>
                <span className="font-mono">{browsedSites.join(' · ')}</span>
              </div>
            )}

            {eventSearchNote && (
              <div className="p-3 text-xs text-warn bg-warn-soft border border-warn/30 rounded-md">
                {eventSearchNote}
              </div>
            )}

            {!hasSearchedEvents ? (
              <div className="py-8 text-center text-xs text-muted space-y-1.5">
                <Globe className="w-6 h-6 text-muted/60 mx-auto" />
                <p>Type any theme or website (like unstop.com, devpost.com, lu.ma/bengaluru, or ctftime.org) and click &ldquo;Search Upcoming Events&rdquo;.</p>
              </div>
            ) : discoveredEvents.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted">
                No upcoming verified events returned for this query. Try broadening the theme or leaving Website blank.
              </div>
            ) : (
              <>
                {[
                  { label: 'This Month', items: thisMonthEvents },
                  { label: 'Next Month', items: nextMonthEvents },
                ]
                  .filter((grp) => grp.items.length > 0)
                  .map((grp) => (
                    <div key={grp.label} className="space-y-2.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        {grp.label} ({grp.items.length})
                      </div>
                      {grp.items.map((ev, idx) => {
                        const evKey = `${ev.date}|${ev.title.toLowerCase().trim()}`;
                        const matchedProd = appliedEventMap.get(evKey);
                        const isGoing = Boolean(matchedProd) || appliedKeySet.has(evKey);
                        const wasLinkOpened = openedApplyKeys.has(evKey);
                        const daySafety = freeDayMap.get(ev.date);
                        return (
                          <div
                            key={`${ev.date}-${ev.title}-${idx}`}
                            className="p-3.5 rounded-md border border-rule bg-surface space-y-2"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-ink">
                                  {ev.title}
                                </div>
                                <div className="text-[11px] text-muted font-mono tabular-nums mt-0.5">
                                  {ev.date} · {ev.startTime}–{ev.endTime} ·{' '}
                                  <span className="font-sans">
                                    {ev.organizer ? `${ev.organizer} · ` : ''}
                                    {ev.location || ev.venue || 'Online'}
                                    {ev.sourceName ? ` · via ${ev.sourceName}` : ''}
                                  </span>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {daySafety && (
                                  <span
                                    className={`text-[11px] font-medium whitespace-nowrap ${
                                      daySafety.eligibleForProductivityLeave
                                        ? 'text-safe'
                                        : 'text-warn'
                                    }`}
                                  >
                                    {daySafety.eligibleForProductivityLeave
                                      ? 'Day Safe'
                                      : 'Evening After Class'}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDiscoveredEvents((prev) =>
                                      prev.filter(
                                        (item) =>
                                          !(
                                            item.date === ev.date &&
                                            item.title === ev.title &&
                                            item.applyUrl === ev.applyUrl
                                          )
                                      )
                                    )
                                  }
                                  title="Dismiss event card"
                                  aria-label="Dismiss event card"
                                  className="p-1 text-muted hover:text-crit rounded"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            {ev.description && (
                              <p className="text-xs text-muted leading-relaxed">
                                {ev.description}
                              </p>
                            )}

                            {wasLinkOpened && !isGoing && (
                              <p className="text-[11px] text-accent">
                                Registration page opened — click &ldquo;I Applied — Mark Going&rdquo; only if you submitted it.
                              </p>
                            )}

                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <a
                                href={ev.applyUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => {
                                  setOpenedApplyKeys((prev) => {
                                    const next = new Set(prev);
                                    next.add(evKey);
                                    return next;
                                  });
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-accent-ink bg-accent hover:bg-accent-hover rounded"
                              >
                                <ExternalLink className="w-3 h-3" />
                                Apply
                              </a>
                              <button
                                type="button"
                                disabled={busy || isGoing}
                                onClick={() => void handleApplyAndMarkGoing(ev)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border ${
                                  isGoing
                                    ? 'bg-safe-soft border-safe/35 text-safe cursor-default'
                                    : 'bg-surface border-rule text-ink hover:bg-subtle'
                                }`}
                              >
                                <Check className="w-3 h-3" />
                                {isGoing ? 'Going (Saved)' : 'I Applied — Mark Going'}
                              </button>
                              {isGoing && matchedProd && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    runAction(async () => {
                                      await onDeleteProductivity(matchedProd.id);
                                      setStatusNote(`Removed "${ev.title}" from your Going schedule.`);
                                    }, 'Failed to delete Going event.')
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-crit-soft border border-crit/30 text-crit hover:opacity-90 rounded disabled:opacity-50"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  Delete
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  onRequestGoogleCalendarSync({
                                    mode: 'create',
                                    title: ev.title,
                                    date: ev.date,
                                    startTime: ev.startTime || '18:00',
                                    endTime: ev.endTime || '20:30',
                                    description: `${ev.description || ''}\nApply / Info: ${ev.applyUrl}`.trim(),
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-surface border border-rule text-ink hover:bg-subtle rounded"
                              >
                                <Calendar className="w-3 h-3 text-accent" />
                                Add to Google Calendar
                              </button>
                              <a
                                href={buildGoogleCalendarTemplateUrl({
                                  title: ev.title,
                                  date: ev.date,
                                  startTime: ev.startTime || '18:00',
                                  endTime: ev.endTime || '20:30',
                                  description: `${ev.description || ''}\nApply / Info: ${ev.applyUrl}`.trim(),
                                })}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-surface border border-rule text-accent hover:bg-subtle rounded"
                              >
                                <ExternalLink className="w-3 h-3" />
                                Open in GCal
                              </a>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ))}

                {groundingSources.length > 0 && (
                  <div className="pt-2 border-t border-rule space-y-1">
                    <div className="text-[11px] font-medium text-muted">
                      Verified Web Sources
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1">
                      {groundingSources.slice(0, 5).map((src) => (
                        <a
                          key={src.url}
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-accent hover:underline inline-flex items-center gap-1"
                        >
                          {src.title}
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* 3. Schedule Focus Block + Planned Tasks & Google Calendar Sync Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-5 aw-card-3d p-5 space-y-4"
        >
          <div className="flex items-center gap-2">
            <Rocket className="w-4 h-4 text-accent" />
            <h2 className="text-base font-semibold text-ink">
              Schedule Focus Block
            </h2>
          </div>

          <div>
            <label className="block text-xs font-medium text-ink mb-1">
              Title
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Implement Graph Algorithms / Smart India Hackathon"
              className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ProductivityCategory)}
                className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
              >
                {CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Priority
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'low' | 'medium' | 'high')}
                className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Date
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-2.5 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Start
              </label>
              <input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full px-2.5 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                End
              </label>
              <input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="w-full px-2.5 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-ink mb-1">
              Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Milestones, repo links, or study topics"
              className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium aw-btn-3d disabled:opacity-50 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            {busy ? 'Saving...' : 'Add to Productivity Schedule'}
          </button>
        </form>

        <div className="lg:col-span-7 aw-card-3d overflow-hidden">
          <div className="px-5 py-4 border-b border-rule flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-ink">
                Planned Tasks, Applied Events &amp; Synced Schedule
              </h2>
              <button
                type="button"
                onClick={() => setFilterSelectedDateOnly((v) => !v)}
                className={`px-2 py-0.5 text-[11px] font-mono rounded border transition-colors ${
                  filterSelectedDateOnly
                    ? 'bg-accent-soft border-accent/40 text-accent font-semibold'
                    : 'bg-surface border-rule text-muted hover:text-ink'
                }`}
              >
                {filterSelectedDateOnly ? `Only ${date} ×` : `Filter ${date}`}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-subtle border border-rule rounded-md">
              {[
                { value: 'all', label: 'All' },
                ...CATEGORIES.map((c) => ({ value: c.value, label: c.label.split(' ')[0] })),
              ].map((tab) => (
                <button
                  key={tab.value}
                  type="button"
                  onClick={() => setFilterCat(tab.value)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
                    filterCat === tab.value
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredEvents.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted">
              <Code2 className="w-6 h-6 text-muted/60 mx-auto mb-2" />
              No productivity events in this view yet. Add a session, ask the AI agent, or apply to an upcoming event above.
            </div>
          ) : (
            <div className="divide-y divide-rule">
              {filteredEvents.map((ev) => {
                const linkedGcal =
                  gcalByProdId.get(ev.id) ||
                  googleCalendarEvents.find((g) => ev.notes.includes(`[GCal:${g.id}]`));
                const applyLink = extractApplyUrlFromNotes(ev.notes);
                const isGoing = ev.notes.startsWith('[Going]');
                const isEditingRow = editingTaskId === ev.id && editDraft;

                if (isEditingRow) {
                  return (
                    <div key={ev.id} className="px-5 py-4 bg-subtle/40 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <input
                          type="text"
                          value={editDraft.title}
                          onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                          placeholder="Task title"
                          className="px-3 py-1.5 border border-rule rounded-md text-xs bg-surface text-ink"
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <select
                            value={editDraft.category}
                            onChange={(e) =>
                              setEditDraft({
                                ...editDraft,
                                category: e.target.value as ProductivityCategory,
                              })
                            }
                            className="px-2.5 py-1.5 border border-rule rounded-md text-xs bg-surface text-ink"
                          >
                            {EDIT_CATEGORIES.map((c) => (
                              <option key={c.value} value={c.value}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                          <select
                            value={editDraft.priority}
                            onChange={(e) =>
                              setEditDraft({
                                ...editDraft,
                                priority: e.target.value as 'low' | 'medium' | 'high',
                              })
                            }
                            className="px-2.5 py-1.5 border border-rule rounded-md text-xs bg-surface text-ink"
                          >
                            <option value="high">High</option>
                            <option value="medium">Medium</option>
                            <option value="low">Low</option>
                          </select>
                        </div>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <input
                          type="date"
                          value={editDraft.date}
                          onChange={(e) => setEditDraft({ ...editDraft, date: e.target.value })}
                          className="px-2.5 py-1.5 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
                        />
                        <input
                          type="time"
                          value={editDraft.startTime}
                          onChange={(e) => setEditDraft({ ...editDraft, startTime: e.target.value })}
                          className="px-2.5 py-1.5 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
                        />
                        <input
                          type="time"
                          value={editDraft.endTime}
                          onChange={(e) => setEditDraft({ ...editDraft, endTime: e.target.value })}
                          className="px-2.5 py-1.5 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
                        />
                      </div>
                      <textarea
                        rows={2}
                        value={editDraft.notes}
                        onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                        placeholder="Notes or registration URL"
                        className="w-full px-3 py-1.5 border border-rule rounded-md text-xs bg-surface text-ink"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              await onDeleteProductivity(ev.id);
                              cancelEditingTask();
                              setStatusNote(`Deleted "${ev.title}".`);
                            }, 'Failed to delete task.')
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-crit bg-crit-soft border border-crit/30 rounded hover:opacity-90"
                        >
                          <Trash2 className="w-3 h-3" />
                          Delete
                        </button>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={cancelEditingTask}
                            className="px-3 py-1 text-[11px] font-medium bg-surface border border-rule text-ink rounded hover:bg-subtle"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleSaveTaskEdit(ev.id)}
                            className="inline-flex items-center gap-1 px-3 py-1 text-[11px] font-semibold aw-btn-3d disabled:opacity-50"
                          >
                            <Save className="w-3 h-3" />
                            Save Changes
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={ev.id}
                    className="px-5 py-3.5 flex items-start justify-between gap-3 hover:bg-subtle/60"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(() => onToggleComplete(ev), 'Failed to update task status.')
                        }
                        aria-label="Toggle completed"
                        className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 disabled:opacity-50 ${
                          ev.completed
                            ? 'bg-safe border-safe text-surface'
                            : 'border-rule bg-surface hover:border-accent'
                        }`}
                      >
                        {ev.completed && <Check className="w-3 h-3" />}
                      </button>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`text-xs font-semibold ${
                              ev.completed ? 'line-through text-muted' : 'text-ink'
                            }`}
                          >
                            {ev.title}
                          </span>
                          {isGoing && (
                            <span className="text-[11px] font-medium text-safe">
                              Going
                            </span>
                          )}
                          {linkedGcal && (
                            <span className="text-[11px] font-medium text-accent">
                              In Google Calendar
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-muted font-mono tabular-nums mt-0.5">
                          {ev.date} · {ev.startTime}–{ev.endTime} ·{' '}
                          <span className="font-sans capitalize">
                            {ev.category} · {ev.priority} priority
                          </span>
                        </div>
                        {ev.notes && (
                          <p className="text-xs text-muted mt-1 break-words">{ev.notes}</p>
                        )}
                        {applyLink && (
                          <a
                            href={applyLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline mt-1"
                          >
                            Event registration link
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startEditingTask(ev)}
                        title="Edit task"
                        aria-label="Edit task"
                        className="p-1.5 text-muted hover:text-accent rounded disabled:opacity-40"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <a
                        href={buildGoogleCalendarTemplateUrl({
                          title: ev.title,
                          date: ev.date,
                          startTime: ev.startTime,
                          endTime: ev.endTime,
                          description: ev.notes,
                        })}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open pre-filled event in Google Calendar (works for any Gmail)"
                        aria-label="Open pre-filled event in Google Calendar"
                        className="p-1.5 text-muted hover:text-accent rounded"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          onRequestGoogleCalendarSync(
                            linkedGcal
                              ? {
                                  mode: 'update',
                                  title: ev.title,
                                  date: ev.date,
                                  startTime: ev.startTime,
                                  endTime: ev.endTime,
                                  description: ev.notes,
                                  attendwiseProdId: ev.id,
                                  gcalEventId: linkedGcal.id,
                                  completed: ev.completed,
                                }
                              : {
                                  mode: 'create',
                                  title: ev.title,
                                  date: ev.date,
                                  startTime: ev.startTime,
                                  endTime: ev.endTime,
                                  description: ev.notes,
                                  attendwiseProdId: ev.id,
                                  completed: ev.completed,
                                }
                          )
                        }
                        title={linkedGcal ? 'Update in Google Calendar' : 'Sync to Google Calendar API'}
                        aria-label={linkedGcal ? 'Update in Google Calendar' : 'Sync to Google Calendar API'}
                        className="p-1.5 text-muted hover:text-accent rounded"
                      >
                        <Calendar className="w-3.5 h-3.5" />
                      </button>
                      {ev.completed && <CheckCircle2 className="w-3.5 h-3.5 text-safe" />}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(async () => {
                            await onDeleteProductivity(ev.id);
                            setStatusNote(`Deleted "${ev.title}".`);
                          }, 'Failed to delete task.')
                        }
                        title="Delete task"
                        aria-label="Delete task"
                        className="p-1.5 text-muted hover:text-crit disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
