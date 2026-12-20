import React, { useEffect, useState } from 'react';
import {
  Archive,
  Bell,
  Download,
  Loader2,
  MapPin,
  Moon,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sun,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useTheme } from '../context/ThemeContext.tsx';
import { apiRequest } from '../lib/apiClient.ts';
import {
  bootstrapFirestoreWorkspace,
  createFirestoreSemesterArchive,
  restoreFirestoreWorkspace,
  updateFirestoreProfile,
} from '../lib/firestoreWorkspace.ts';
import { getLocalTodayISO } from '../lib/attendanceEngine.ts';
import { requestBrowserCoordinates } from '../lib/geolocation.ts';
import {
  LocationSettings,
  NotificationPreferences,
  SemesterArchive,
  UserProfile,
} from '../types/attendwise.ts';

interface Props {
  profile: UserProfile;
  overallPercentage: number | null;
  semesterArchives: SemesterArchive[];
  onRefreshWorkspace: () => Promise<void>;
  onCheckCampusProximity: () => Promise<void>;
  onReopenOnboarding: () => void;
}

const WEEKDAYS = [
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
  { value: 0, label: 'Sun' },
];

export function SettingsView({
  profile,
  overallPercentage,
  semesterArchives,
  onRefreshWorkspace,
  onCheckCampusProximity,
  onReopenOnboarding,
}: Props) {
  const { user, isDemoUser, getToken } = useAuth();
  const { theme, setTheme } = useTheme();
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [name, setName] = useState(profile.name);
  const [collegeName, setCollegeName] = useState(profile.collegeName);
  const [department, setDepartment] = useState(profile.department);
  const [semester, setSemester] = useState(profile.semester);
  const [section, setSection] = useState(profile.section);
  const [defaultMinAttendance, setDefaultMinAttendance] = useState(profile.defaultMinAttendance);
  const [workingDays, setWorkingDays] = useState<number[]>(profile.workingDays || [1, 2, 3, 4, 5]);
  const [semesterStartDate, setSemesterStartDate] = useState(profile.semesterStartDate);
  const [semesterEndDate, setSemesterEndDate] = useState(profile.semesterEndDate);

  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences>(profile.notificationPrefs);
  const [locSettings, setLocSettings] = useState<LocationSettings>(profile.locationSettings);
  const [locLoading, setLocLoading] = useState(false);
  const [archiveName, setArchiveName] = useState(profile.semester || 'Semester Archive');

  useEffect(() => {
    setName(profile.name);
    setCollegeName(profile.collegeName);
    setDepartment(profile.department);
    setSemester(profile.semester);
    setSection(profile.section);
    setDefaultMinAttendance(profile.defaultMinAttendance);
    setWorkingDays(profile.workingDays || [1, 2, 3, 4, 5]);
    setSemesterStartDate(profile.semesterStartDate);
    setSemesterEndDate(profile.semesterEndDate);
    setNotifPrefs(profile.notificationPrefs);
    setLocSettings(profile.locationSettings);
    setArchiveName(profile.semester || 'Semester Archive');
  }, [profile]);

  const toggleDay = (d: number) => {
    setWorkingDays((prev) =>
      prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b)
    );
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    if (semesterStartDate && semesterEndDate && semesterEndDate < semesterStartDate) {
      setErrorMsg('Term End date must be on or after Term Start date.');
      return;
    }
    const safeDefaultMin =
      Number.isFinite(defaultMinAttendance) && defaultMinAttendance > 0
        ? Math.min(100, Math.max(1, defaultMinAttendance))
        : 75;
    const safeReminderMins = Number.isFinite(notifPrefs.reminderMinutesBefore)
      ? Math.min(120, Math.max(5, Math.round(notifPrefs.reminderMinutesBefore)))
      : 15;
    setSaving(true);
    try {
      const patch = {
        name,
        collegeName,
        department,
        semester,
        section,
        defaultMinAttendance: safeDefaultMin,
        workingDays,
        semesterStartDate,
        semesterEndDate,
        notificationPrefs: {
          ...notifPrefs,
          reminderMinutesBefore: safeReminderMins,
        },
        locationSettings: locSettings,
      };
      if (!isDemoUser && user) {
        await updateFirestoreProfile(
          user.uid,
          user.email || '',
          user.displayName || name,
          patch
        );
      } else {
        await apiRequest('/api/profile', getToken, {
          method: 'PUT',
          body: JSON.stringify(patch),
        });
      }
      await onRefreshWorkspace();
      setStatusMsg('Settings saved and forecasts updated.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const handleCaptureGPS = async () => {
    setLocLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const coords = await requestBrowserCoordinates();
      const updatedLoc: LocationSettings = {
        ...locSettings,
        enabled: true,
        collegeName: locSettings.collegeName || collegeName || 'My Campus',
        lat: Number(coords.lat.toFixed(6)),
        lng: Number(coords.lng.toFixed(6)),
      };
      setLocSettings(updatedLoc);
      if (!isDemoUser && user) {
        await updateFirestoreProfile(
          user.uid,
          user.email || '',
          user.displayName || name,
          { locationSettings: updatedLoc }
        );
      } else {
        await apiRequest('/api/profile', getToken, {
          method: 'PUT',
          body: JSON.stringify({ locationSettings: updatedLoc }),
        });
      }
      await onRefreshWorkspace();
      setStatusMsg(
        `Campus coordinates captured (±${Math.round(coords.accuracy)}m GPS accuracy). Live class-time tracking is now active.`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to capture GPS coordinates.');
    } finally {
      setLocLoading(false);
    }
  };

  const handleExport = async () => {
    setErrorMsg(null);
    try {
      let backup: Record<string, unknown>;
      if (!isDemoUser && user) {
        const ws = await bootstrapFirestoreWorkspace(
          user.uid,
          user.email || '',
          user.displayName || name
        );
        backup = {
          exportedAt: new Date().toISOString(),
          ...ws,
        };
      } else {
        backup = await apiRequest<Record<string, unknown>>('/api/export', getToken);
      }
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `attendwise-backup-${getLocalTodayISO()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatusMsg('Backup JSON downloaded.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to export backup');
    }
  };

  const handleRestore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg(null);
    try {
      const text = await file.text();
      const json = JSON.parse(text) as Record<string, unknown>;
      if (!isDemoUser && user) {
        await restoreFirestoreWorkspace(
          user.uid,
          user.email || '',
          user.displayName || name,
          json
        );
      } else {
        await apiRequest('/api/restore', getToken, {
          method: 'POST',
          body: JSON.stringify(json),
        });
      }
      await onRefreshWorkspace();
      setStatusMsg('Backup restored successfully.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Invalid backup JSON file.');
    }
  };

  const handleArchiveSemester = async () => {
    if (!archiveName.trim()) return;
    setErrorMsg(null);
    try {
      if (!isDemoUser && user) {
        const ws = await bootstrapFirestoreWorkspace(
          user.uid,
          user.email || '',
          user.displayName || name
        );
        await createFirestoreSemesterArchive(
          user.uid,
          ws,
          archiveName.trim(),
          overallPercentage ?? 0
        );
      } else {
        await apiRequest('/api/archives', getToken, {
          method: 'POST',
          body: JSON.stringify({
            semesterName: archiveName.trim(),
            overallPercentage: overallPercentage ?? 0,
          }),
        });
      }
      await onRefreshWorkspace();
      setStatusMsg(`Archived snapshot "${archiveName.trim()}".`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to archive semester.');
    }
  };

  const requestBrowserNotifications = async () => {
    setErrorMsg(null);
    if (typeof Notification === 'undefined') {
      setErrorMsg('Browser notifications are not supported on this device.');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      setStatusMsg(
        perm === 'granted'
          ? 'Browser push notifications enabled.'
          : 'Notification permission not granted; in-app alerts remain active.'
      );
    } catch {
      setErrorMsg('Browser notification prompts are blocked in this preview window.');
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold font-display text-ink tracking-tight">
            Settings, Location &amp; Data
          </h1>
          <p className="text-xs text-muted mt-0.5">
            Manage appearance, institutional rules, location-assisted confirmation, notifications, and semester backups.
          </p>
        </div>
        <button
          type="button"
          onClick={onReopenOnboarding}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md self-start whitespace-nowrap shrink-0 transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Re-import Timetable / Setup
        </button>
      </div>

      {/* Appearance / Theme */}
      <div className="aw-card-3d p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-ink">Appearance</h2>
          <p className="text-xs text-muted mt-0.5">
            Choose between light and dark mode. Your preference is saved on this device.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-md">
          <button
            type="button"
            onClick={() => setTheme('light')}
            className={`flex items-center gap-3 px-4 py-3 rounded-md border text-left transition-colors ${
              theme === 'light'
                ? 'bg-accent-soft border-accent text-accent ring-1 ring-accent/25'
                : 'bg-subtle/60 border-rule text-ink hover:bg-subtle'
            }`}
          >
            <Sun className="w-4 h-4 shrink-0" />
            <div>
              <div className="text-xs font-semibold">Light Mode</div>
              <div className="text-[11px] opacity-75">Crisp daylight canvas</div>
            </div>
          </button>
          <button
            type="button"
            onClick={() => setTheme('dark')}
            className={`flex items-center gap-3 px-4 py-3 rounded-md border text-left transition-colors ${
              theme === 'dark'
                ? 'bg-accent-soft border-accent text-accent ring-1 ring-accent/25'
                : 'bg-subtle/60 border-rule text-ink hover:bg-subtle'
            }`}
          >
            <Moon className="w-4 h-4 shrink-0" />
            <div>
              <div className="text-xs font-semibold">Dark Mode</div>
              <div className="text-[11px] opacity-75">Low-glare obsidian UI</div>
            </div>
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="p-3 text-xs text-safe bg-safe-soft border border-safe/30 rounded-md">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="p-3 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md">
          {errorMsg}
        </div>
      )}

      <form onSubmit={handleSaveSettings} className="space-y-6">
        {/* Academic Profile */}
        <div className="aw-card-3d p-6 space-y-4">
          <h2 className="text-base font-semibold text-ink">
            Academic Profile &amp; Term Rules
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Full Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                College Name
              </label>
              <input
                type="text"
                value={collegeName}
                onChange={(e) => setCollegeName(e.target.value)}
                className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Department
              </label>
              <input
                type="text"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  Semester
                </label>
                <input
                  type="text"
                  value={semester}
                  onChange={(e) => setSemester(e.target.value)}
                  className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  Section
                </label>
                <input
                  type="text"
                  value={section}
                  onChange={(e) => setSection(e.target.value)}
                  className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Default Minimum Attendance (%)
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
                className="w-full px-3 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  Term Start
                </label>
                <input
                  type="date"
                  value={semesterStartDate}
                  onChange={(e) => setSemesterStartDate(e.target.value)}
                  className="w-full px-3 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  Term End
                </label>
                <input
                  type="date"
                  value={semesterEndDate}
                  onChange={(e) => setSemesterEndDate(e.target.value)}
                  className="w-full px-3 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-ink mb-2">
              Working Days
            </label>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((wd) => (
                <button
                  key={wd.value}
                  type="button"
                  onClick={() => toggleDay(wd.value)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                    workingDays.includes(wd.value)
                      ? 'bg-accent text-accent-ink border-accent'
                      : 'bg-surface text-muted border-rule hover:bg-subtle'
                  }`}
                >
                  {wd.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Location-Assisted Attendance Detection */}
        <div className="aw-card-3d p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-accent" />
              <h2 className="text-base font-semibold text-ink">
                Location-Assisted Attendance Confirmation
              </h2>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-ink cursor-pointer">
              <input
                type="checkbox"
                checked={locSettings.enabled}
                onChange={(e) => setLocSettings({ ...locSettings, enabled: e.target.checked })}
                className="rounded border-rule accent-[var(--aw-accent)]"
              />
              <span>Enable campus check-in prompts</span>
            </label>
          </div>

          <div className="p-3.5 rounded-md bg-subtle/70 border border-rule text-xs text-muted flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-safe mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p>
                Location runs automatically only while a scheduled class is active (±15 minutes of class time) to detect whether you are on campus or away and prompt you to mark Present or Absent.
              </p>
              <p className="text-muted">
                Being on campus or away never auto-logs your attendance silently — it sends a notification &amp; banner asking you to confirm (&ldquo;Mark Present&rdquo; / &ldquo;Mark Absent&rdquo;).
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-ink cursor-pointer">
            <input
              type="checkbox"
              checked={locSettings.askOnlyDuringClass}
              onChange={(e) => setLocSettings({ ...locSettings, askOnlyDuringClass: e.target.checked })}
              className="rounded border-rule accent-[var(--aw-accent)]"
            />
            <span>Track and notify strictly during active class hours (recommended)</span>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Campus Label
              </label>
              <input
                type="text"
                value={locSettings.collegeName}
                onChange={(e) => setLocSettings({ ...locSettings, collegeName: e.target.value })}
                placeholder="Main Engineering Campus"
                className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Latitude
              </label>
              <input
                type="number"
                step="any"
                value={locSettings.lat ?? ''}
                onChange={(e) => {
                  const raw = e.target.value;
                  const val = Number(raw);
                  setLocSettings({
                    ...locSettings,
                    lat: raw === '' || !Number.isFinite(val) ? null : val,
                  });
                }}
                placeholder="e.g. 12.9237"
                className="w-full px-3 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink placeholder:text-muted/70"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Longitude
              </label>
              <input
                type="number"
                step="any"
                value={locSettings.lng ?? ''}
                onChange={(e) => {
                  const raw = e.target.value;
                  const val = Number(raw);
                  setLocSettings({
                    ...locSettings,
                    lng: raw === '' || !Number.isFinite(val) ? null : val,
                  });
                }}
                placeholder="e.g. 77.4987"
                className="w-full px-3 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink placeholder:text-muted/70"
              />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-1">
            <div className="flex-1 max-w-xs">
              <label className="block text-xs font-medium text-ink mb-1">
                Geofence Radius: <span className="font-mono tabular-nums">{locSettings.radiusMeters}m</span>
              </label>
              <input
                type="range"
                min={50}
                max={1000}
                step={25}
                value={locSettings.radiusMeters}
                onChange={(e) =>
                  setLocSettings({ ...locSettings, radiusMeters: Number(e.target.value) })
                }
                className="w-full accent-[var(--aw-accent)]"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={locLoading}
                onClick={handleCaptureGPS}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md whitespace-nowrap"
              >
                {locLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <MapPin className="w-3.5 h-3.5" />}
                Set Campus Location from GPS
              </button>
              <button
                type="button"
                onClick={onCheckCampusProximity}
                disabled={!locSettings.enabled || locSettings.lat === null || locSettings.lng === null}
                className="px-3.5 py-2 text-xs font-medium text-accent bg-accent-soft border border-accent/30 hover:bg-accent-soft rounded-md disabled:opacity-40 whitespace-nowrap"
              >
                Check Campus Proximity Now
              </button>
            </div>
          </div>

          <div className="pt-2 border-t border-rule flex items-center gap-2 text-xs text-muted">
            <QrCode className="w-4 h-4 text-muted shrink-0" />
            <span>
              Future enhancement ready: college-authorized QR attendance check-ins can attach directly to attendance verification logs.
            </span>
          </div>
        </div>

        {/* Notifications */}
        <div className="aw-card-3d p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-accent" />
              <h2 className="text-base font-semibold text-ink">
                Notifications &amp; Reminders
              </h2>
            </div>
            <button
              type="button"
              onClick={requestBrowserNotifications}
              className="px-3 py-1.5 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md self-start whitespace-nowrap"
            >
              Enable Browser Notifications
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            {(
              [
                ['upcomingReminders', 'Upcoming class reminders'],
                ['attendanceConfirmation', 'Attendance confirmation prompts'],
                ['thresholdAlerts', 'Attendance falling below / near threshold'],
                ['plannedAbsenceWarnings', 'Planned absence risk warnings'],
                ['holidayAlerts', 'Upcoming holiday alerts'],
                ['examReminders', 'Examination & assessment reminders'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2.5 text-ink cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifPrefs[key]}
                  onChange={(e) => setNotifPrefs({ ...notifPrefs, [key]: e.target.checked })}
                  className="rounded border-rule accent-[var(--aw-accent)]"
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Phone Number (SMS / WhatsApp)
              </label>
              <input
                type="tel"
                value={notifPrefs.phoneNumber || ''}
                onChange={(e) =>
                  setNotifPrefs({ ...notifPrefs, phoneNumber: e.target.value })
                }
                placeholder="+91 98765 43210"
                className="w-full px-3 py-1.5 border border-rule rounded-md text-xs font-mono bg-surface text-ink placeholder:text-muted/70"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Reminder Channel
              </label>
              <select
                value={notifPrefs.reminderChannel || 'both'}
                onChange={(e) =>
                  setNotifPrefs({
                    ...notifPrefs,
                    reminderChannel: e.target.value as 'sms' | 'whatsapp' | 'both',
                  })
                }
                className="w-full px-3 py-1.5 border border-rule rounded-md text-xs bg-surface text-ink"
              >
                <option value="both">SMS + WhatsApp + Phone Calendar</option>
                <option value="whatsapp">WhatsApp + Phone Calendar</option>
                <option value="sms">SMS + Phone Calendar</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Reminder Lead Time (minutes before class)
              </label>
              <input
                type="number"
                min={5}
                max={120}
                value={notifPrefs.reminderMinutesBefore}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setNotifPrefs({
                    ...notifPrefs,
                    reminderMinutesBefore: Number.isFinite(val) ? val : 15,
                  });
                }}
                className="w-full px-3 py-1.5 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
              />
            </div>
          </div>
          <p className="text-[11px] text-muted">
            Tip: For automatic push alerts directly to your phone without opening the app, sync your college classes &amp; tasks to Google Calendar (with popup/email reminders) or download the Phone Reminders (.ics) file from the Productivity page.
          </p>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 text-xs font-medium aw-btn-3d disabled:opacity-50 transition-colors"
          >
            {saving ? 'Saving...' : 'Save All Settings'}
          </button>
        </div>
      </form>

      {/* Data Export, Restore & Semester Archives */}
      <div className="aw-card-3d p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-ink">
            Data Backup &amp; Semester Records
          </h2>
          <p className="text-xs text-muted mt-0.5">
            Export your complete attendance history and timetable as JSON, restore from a backup, or archive completed semesters.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON Backup
          </button>

          <label className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            Restore JSON Backup
            <input type="file" accept="application/json,.json" className="hidden" onChange={handleRestore} />
          </label>
        </div>

        <div className="pt-4 border-t border-rule space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Archive Current Semester Snapshot
              </label>
              <input
                type="text"
                value={archiveName}
                onChange={(e) => setArchiveName(e.target.value)}
                placeholder="e.g. Fall 2026 - Sem 5"
                className="w-60 px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
              />
            </div>
            <button
              type="button"
              onClick={handleArchiveSemester}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium aw-btn-3d transition-colors"
            >
              <Archive className="w-3.5 h-3.5" />
              Save Snapshot
            </button>
          </div>

          {semesterArchives.length > 0 && (
            <div className="divide-y divide-rule border border-rule rounded-md overflow-hidden">
              {semesterArchives.map((arch) => (
                <div key={arch.id} className="px-4 py-2.5 flex items-center justify-between text-xs bg-surface/40">
                  <div>
                    <span className="font-semibold text-ink">{arch.semesterName}</span>{' '}
                    <span className="text-muted">
                      · {arch.startDate || '—'} to {arch.endDate || '—'}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums font-semibold text-ink">
                    {Number(arch.overallPercentage ?? 0).toFixed(2)}%
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
