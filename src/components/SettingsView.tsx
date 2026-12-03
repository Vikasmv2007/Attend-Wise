import React, { useEffect, useState } from 'react';
import {
  Archive,
  Bell,
  Download,
  Loader2,
  MapPin,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/apiClient.ts';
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
  const { getToken } = useAuth();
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
      await apiRequest('/api/profile', getToken, {
        method: 'PUT',
        body: JSON.stringify({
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
        }),
      });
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
      await apiRequest('/api/profile', getToken, {
        method: 'PUT',
        body: JSON.stringify({ locationSettings: updatedLoc }),
      });
      await onRefreshWorkspace();
      setStatusMsg(
        `Campus coordinates captured (±${Math.round(coords.accuracy)}m GPS accuracy).`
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
      const backup = await apiRequest<Record<string, unknown>>('/api/export', getToken);
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `attendwise-backup-${getLocalTodayISO()}.json`;
      a.click();
      URL.revokeObjectURL(url);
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
      const json = JSON.parse(text);
      await apiRequest('/api/restore', getToken, {
        method: 'POST',
        body: JSON.stringify(json),
      });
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
      await apiRequest('/api/archives', getToken, {
        method: 'POST',
        body: JSON.stringify({
          semesterName: archiveName.trim(),
          overallPercentage: overallPercentage ?? 0,
        }),
      });
      await onRefreshWorkspace();
      setStatusMsg(`Archived snapshot "${archiveName.trim()}".`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to archive semester.');
    }
  };

  const requestBrowserNotifications = async () => {
    if (typeof Notification === 'undefined') {
      setErrorMsg('Browser notifications are not supported on this device.');
      return;
    }
    const perm = await Notification.requestPermission();
    setStatusMsg(
      perm === 'granted'
        ? 'Browser push notifications enabled.'
        : 'Notification permission not granted; in-app alerts remain active.'
    );
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Settings, Location &amp; Data</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage institutional rules, location-assisted confirmation, notifications, and semester backups.
          </p>
        </div>
        <button
          type="button"
          onClick={onReopenOnboarding}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg self-start"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Re-import Timetable / Setup
        </button>
      </div>

      {statusMsg && (
        <div className="p-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {errorMsg}
        </div>
      )}

      <form onSubmit={handleSaveSettings} className="space-y-6">
        {/* Academic Profile */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-6 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <h2 className="text-base font-semibold text-slate-900">Academic Profile &amp; Term Rules</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">College Name</label>
              <input
                type="text"
                value={collegeName}
                onChange={(e) => setCollegeName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Department</label>
              <input
                type="text"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Semester</label>
                <input
                  type="text"
                  value={semester}
                  onChange={(e) => setSemester(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Section</label>
                <input
                  type="text"
                  value={section}
                  onChange={(e) => setSection(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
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
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Term Start</label>
                <input
                  type="date"
                  value={semesterStartDate}
                  onChange={(e) => setSemesterStartDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Term End</label>
                <input
                  type="date"
                  value={semesterEndDate}
                  onChange={(e) => setSemesterEndDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-2">Working Days</label>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((wd) => (
                <button
                  key={wd.value}
                  type="button"
                  onClick={() => toggleDay(wd.value)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                    workingDays.includes(wd.value)
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white text-slate-600 border-slate-200'
                  }`}
                >
                  {wd.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Location-Assisted Attendance Detection */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-6 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-blue-600" />
              <h2 className="text-base font-semibold text-slate-900">
                Location-Assisted Attendance Confirmation
              </h2>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={locSettings.enabled}
                onChange={(e) => setLocSettings({ ...locSettings, enabled: e.target.checked })}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Enable campus check-in prompts</span>
            </label>
          </div>

          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p>
                Location is used strictly as a confirmation aid during scheduled class windows and is never tracked continuously in the background or shared with third parties.
              </p>
              <p className="text-slate-500">
                Being on campus does not automatically mark classroom attendance — you will always be asked to confirm (&ldquo;Yes, I&apos;m attending&rdquo; / &ldquo;No&rdquo;).
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Campus Label</label>
              <input
                type="text"
                value={locSettings.collegeName}
                onChange={(e) => setLocSettings({ ...locSettings, collegeName: e.target.value })}
                placeholder="Main Engineering Campus"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Latitude</label>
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
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Longitude</label>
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
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono"
              />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-1">
            <div className="flex-1 max-w-xs">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Geofence Radius: <span className="font-mono">{locSettings.radiusMeters}m</span>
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
                className="w-full accent-blue-600"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={locLoading}
                onClick={handleCaptureGPS}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
              >
                {locLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <MapPin className="w-3.5 h-3.5" />}
                Set Campus Location from GPS
              </button>
              <button
                type="button"
                onClick={onCheckCampusProximity}
                disabled={!locSettings.enabled || locSettings.lat === null || locSettings.lng === null}
                className="px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg disabled:opacity-40"
              >
                Check Campus Proximity Now
              </button>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 flex items-center gap-2 text-xs text-slate-500">
            <QrCode className="w-4 h-4 text-slate-400 shrink-0" />
            <span>
              Future enhancement ready: college-authorized QR attendance check-ins can attach directly to attendance verification logs.
            </span>
          </div>
        </div>

        {/* Notifications */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-6 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-blue-600" />
              <h2 className="text-base font-semibold text-slate-900">Notifications &amp; Reminders</h2>
            </div>
            <button
              type="button"
              onClick={requestBrowserNotifications}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg self-start"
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
              <label key={key} className="flex items-center gap-2.5 text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifPrefs[key]}
                  onChange={(e) => setNotifPrefs({ ...notifPrefs, [key]: e.target.checked })}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          <div className="max-w-xs">
            <label className="block text-xs font-medium text-slate-700 mb-1">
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
              className="w-32 px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-mono"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save All Settings'}
          </button>
        </div>
      </form>

      {/* Data Export, Restore & Semester Archives */}
      <div className="bg-white border border-slate-200/90 rounded-xl p-6 space-y-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Data Backup &amp; Semester Records</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Export your complete attendance history and timetable as JSON, restore from a backup, or archive completed semesters.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON Backup
          </button>

          <label className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            Restore JSON Backup
            <input type="file" accept="application/json,.json" className="hidden" onChange={handleRestore} />
          </label>
        </div>

        <div className="pt-4 border-t border-slate-100 space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Archive Current Semester Snapshot
              </label>
              <input
                type="text"
                value={archiveName}
                onChange={(e) => setArchiveName(e.target.value)}
                placeholder="e.g. Fall 2026 - Sem 5"
                className="w-60 px-3 py-2 border border-slate-200 rounded-lg text-xs"
              />
            </div>
            <button
              type="button"
              onClick={handleArchiveSemester}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-800 hover:bg-slate-900 rounded-lg"
            >
              <Archive className="w-3.5 h-3.5" />
              Save Snapshot
            </button>
          </div>

          {semesterArchives.length > 0 && (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {semesterArchives.map((arch) => (
                <div key={arch.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <span className="font-semibold text-slate-900">{arch.semesterName}</span>{' '}
                    <span className="text-slate-500">
                      · {arch.startDate || '—'} to {arch.endDate || '—'}
                    </span>
                  </div>
                  <span className="font-mono font-semibold text-slate-800">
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
