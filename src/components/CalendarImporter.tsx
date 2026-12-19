import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Plus, Trash2, Upload, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, prepareUploadPayload } from '../lib/apiClient.ts';
import { getLocalTodayISO } from '../lib/attendanceEngine.ts';
import { AcademicEventType } from '../types/attendwise.ts';

export interface DraftCalendarRow {
  id: string;
  title: string;
  eventType: AcademicEventType;
  startDate: string;
  endDate: string;
  affectsAttendance: boolean;
  substituteDayOfWeek: number | null;
  description: string;
}

const EVENT_TYPE_OPTIONS: Array<{ value: AcademicEventType; label: string; defaultAffects: boolean }> = [
  { value: 'public_holiday', label: 'Public Holiday', defaultAffects: true },
  { value: 'college_holiday', label: 'College Holiday', defaultAffects: true },
  { value: 'semester_holiday', label: 'Semester Holiday', defaultAffects: true },
  { value: 'vacation', label: 'Vacation Period', defaultAffects: true },
  { value: 'exam', label: 'Examination Period', defaultAffects: true },
  { value: 'internal_assessment', label: 'Internal Assessment', defaultAffects: false },
  { value: 'special_working_day', label: 'Special Working Day', defaultAffects: true },
  { value: 'college_event', label: 'College Event', defaultAffects: false },
];

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface Props {
  rows: DraftCalendarRow[];
  onChange: (rows: DraftCalendarRow[]) => void;
}

export function CalendarImporter({ rows, onChange }: Props) {
  const { getToken } = useAuth();
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const [lastFile, setLastFile] = useState<File | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort('cancelled');
    };
  }, []);

  const cancelExtraction = () => {
    abortControllerRef.current?.abort('cancelled');
    abortControllerRef.current = null;
    setExtracting(false);
    setError('Extraction cancelled. You can retry, paste calendar text, or add events manually.');
  };

  const applyExtracted = (entries: Array<Omit<DraftCalendarRow, 'id'>>, sourceLabel: string) => {
    const newRows: DraftCalendarRow[] = entries.map((ev, i) => ({
      id: `cal-${Date.now()}-${i}`,
      title: ev.title,
      eventType: ev.eventType,
      startDate: ev.startDate,
      endDate: ev.endDate || ev.startDate,
      affectsAttendance: Boolean(ev.affectsAttendance),
      substituteDayOfWeek: ev.substituteDayOfWeek ?? null,
      description: ev.description || '',
    }));

    if (newRows.length === 0) {
      setError(
        `No academic calendar dates found in ${sourceLabel}. You can paste the calendar text or add holidays/exams manually.`
      );
    } else {
      const sortedNewRows = [...newRows].sort((a, b) =>
        a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate)
      );
      const firstDate = sortedNewRows[0]?.startDate;
      const lastDate = sortedNewRows.reduce(
        (max, item) => (item.endDate > max ? item.endDate : max),
        sortedNewRows[0]?.endDate || ''
      );
      const rangeSuffix = firstDate && lastDate
        ? firstDate === lastDate
          ? ` (${firstDate})`
          : ` (${firstDate} to ${lastDate})`
        : '';

      const mergedRows = [...rows, ...sortedNewRows].sort((a, b) =>
        a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate)
      );
      onChange(mergedRows);
      setNotice(
        `Extracted ${sortedNewRows.length} calendar events${rangeSuffix} from ${sourceLabel}. Verify categories and attendance exclusion rules below.`
      );
    }
  };

  const processFile = async (file: File) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort('timeout'), 120000);

    setLastFile(file);
    setError(null);
    setNotice(null);
    setExtracting(true);

    try {
      const payload = await prepareUploadPayload(file);
      const res = await apiRequest<{ entries: Array<Omit<DraftCalendarRow, 'id'>> }>(
        '/api/parse-calendar',
        getToken,
        {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify(payload),
        }
      );

      applyExtracted(res.entries || [], `"${file.name}"`);
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        if (controller.signal.reason === 'cancelled') return;
        setError(
          'Extraction timed out because the OCR service took too long. Click Retry Upload, paste calendar text, or add events manually.'
        );
      } else {
        setError(err instanceof Error ? err.message : 'Failed to extract calendar events.');
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setExtracting(false);
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processFile(file);
  };

  const handleParseText = async () => {
    if (!pastedText.trim()) return;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort('timeout'), 120000);

    setError(null);
    setNotice(null);
    setExtracting(true);
    try {
      const res = await apiRequest<{ entries: Array<Omit<DraftCalendarRow, 'id'>> }>(
        '/api/parse-calendar',
        getToken,
        {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({ textContent: pastedText.trim() }),
        }
      );
      applyExtracted(res.entries || [], 'pasted text');
      if ((res.entries || []).length > 0) {
        setPastedText('');
        setShowPasteBox(false);
      }
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        if (controller.signal.reason === 'cancelled') return;
        setError('Extraction timed out. Please try again or add events manually.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to extract calendar events.');
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setExtracting(false);
    }
  };

  const addManualEvent = () => {
    const today = getLocalTodayISO();
    onChange([
      ...rows,
      {
        id: `cal-man-${Date.now()}`,
        title: '',
        eventType: 'college_holiday',
        startDate: today,
        endDate: today,
        affectsAttendance: true,
        substituteDayOfWeek: null,
        description: '',
      },
    ]);
  };

  const updateRow = (id: string, patch: Partial<DraftCalendarRow>) => {
    onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRow = (id: string) => {
    onChange(rows.filter((r) => r.id !== id));
  };

  return (
    <div className="space-y-4">
      <div className="border border-dashed border-slate-300 bg-slate-50/70 rounded-lg p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1">
            <h4 className="text-sm font-semibold text-slate-900">
              Import Academic Calendar (Holidays, Exams, Special Working Days)
            </h4>
            <p className="text-xs text-slate-600">
              Upload your college calendar PDF, image, or Excel sheet,{' '}
              <button
                type="button"
                onClick={() => setShowPasteBox((v) => !v)}
                className="text-blue-600 hover:underline font-medium"
              >
                {showPasteBox ? 'hide paste box' : 'paste calendar text'}
              </button>
              , or add key dates manually.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer transition-colors whitespace-nowrap shrink-0">
              {extracting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Extracting...
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4" />
                  Upload Calendar
                </>
              )}
              <input
                type="file"
                accept="image/*,.pdf,.xlsx,.csv"
                className="hidden"
                disabled={extracting}
                onChange={handleUpload}
              />
            </label>
            {extracting && (
              <button
                type="button"
                onClick={cancelExtraction}
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <X className="w-3.5 h-3.5" />
                Cancel
              </button>
            )}
            <button
              type="button"
              onClick={addManualEvent}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Event
            </button>
          </div>
        </div>

        {showPasteBox && (
          <div className="pt-3 border-t border-slate-200 space-y-2">
            <textarea
              rows={4}
              value={pastedText}
              onChange={(e) => setPastedText(e.target.value)}
              placeholder="Paste academic calendar events (e.g. 2026-12-25 Christmas Holiday, 2027-01-12 to 2027-01-20 End Semester Exams)..."
              className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs bg-white text-slate-900"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={extracting || !pastedText.trim()}
                onClick={handleParseText}
                className="px-4 py-1.5 text-xs font-medium text-white bg-slate-800 hover:bg-slate-900 rounded-lg disabled:opacity-50"
              >
                Extract from Text
              </button>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <span>{error}</span>
          {lastFile && (
            <button
              type="button"
              disabled={extracting}
              onClick={() => processFile(lastFile)}
              className="px-3 py-1.5 text-xs font-medium text-red-800 bg-white border border-red-200 hover:bg-red-100 rounded-md whitespace-nowrap self-start sm:self-auto"
            >
              Retry Upload
            </button>
          )}
        </div>
      )}
      {notice && (
        <div className="p-3 text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded-lg">
          {notice}
        </div>
      )}

      {rows.length > 0 ? (
        <div className="border border-slate-200 rounded-lg overflow-x-auto bg-white">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="py-2.5 px-3 font-medium">Event Title</th>
                <th className="py-2.5 px-3 font-medium">Category</th>
                <th className="py-2.5 px-3 font-medium">Start</th>
                <th className="py-2.5 px-3 font-medium">End</th>
                <th className="py-2.5 px-3 font-medium">Schedule Rule</th>
                <th className="py-2.5 px-3 font-medium text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((ev) => (
                <tr key={ev.id} className="hover:bg-slate-50/60">
                  <td className="py-2 px-3 min-w-[160px]">
                    <input
                      type="text"
                      value={ev.title}
                      onChange={(e) => updateRow(ev.id, { title: e.target.value })}
                      placeholder="e.g. Republic Day"
                      className="w-full px-2.5 py-1.5 border border-slate-200 rounded text-xs text-slate-900"
                    />
                  </td>
                  <td className="py-2 px-3">
                    <select
                      value={ev.eventType}
                      onChange={(e) => {
                        const nextType = e.target.value as AcademicEventType;
                        const opt = EVENT_TYPE_OPTIONS.find((o) => o.value === nextType);
                        updateRow(ev.id, {
                          eventType: nextType,
                          affectsAttendance: opt ? opt.defaultAffects : ev.affectsAttendance,
                        });
                      }}
                      className="px-2 py-1.5 border border-slate-200 rounded text-xs text-slate-900 bg-white"
                    >
                      {EVENT_TYPE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-2 px-3">
                    <input
                      type="date"
                      value={ev.startDate}
                      onChange={(e) =>
                        updateRow(ev.id, {
                          startDate: e.target.value,
                          endDate: ev.endDate < e.target.value ? e.target.value : ev.endDate,
                        })
                      }
                      className="px-2 py-1.5 border border-slate-200 rounded text-xs font-mono text-slate-900"
                    />
                  </td>
                  <td className="py-2 px-3">
                    <input
                      type="date"
                      value={ev.endDate}
                      onChange={(e) => updateRow(ev.id, { endDate: e.target.value })}
                      className="px-2 py-1.5 border border-slate-200 rounded text-xs font-mono text-slate-900"
                    />
                  </td>
                  <td className="py-2 px-3">
                    {ev.eventType === 'special_working_day' ? (
                      <select
                        value={ev.substituteDayOfWeek ?? ''}
                        onChange={(e) =>
                          updateRow(ev.id, {
                            substituteDayOfWeek:
                              e.target.value === '' ? null : Number(e.target.value),
                          })
                        }
                        className="px-2 py-1.5 border border-slate-200 rounded text-xs text-slate-900 bg-white"
                      >
                        <option value="">Same Day Schedule</option>
                        {DAY_NAMES.map((dn, idx) => (
                          <option key={dn} value={idx}>
                            Follow {dn} Timetable
                          </option>
                        ))}
                      </select>
                    ) : (
                      <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ev.affectsAttendance}
                          onChange={(e) =>
                            updateRow(ev.id, { affectsAttendance: e.target.checked })
                          }
                          className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                        <span>Excludes classes</span>
                      </label>
                    )}
                  </td>
                  <td className="py-2 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => removeRow(ev.id)}
                      aria-label="Remove event"
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-6 text-center border border-slate-200 rounded-lg bg-white">
          <p className="text-xs text-slate-500">
            No academic calendar events added yet. You can import a calendar document or add holidays and exam dates later from the Calendar tab.
          </p>
        </div>
      )}
    </div>
  );
}
