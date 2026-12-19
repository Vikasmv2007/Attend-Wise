import React, { useEffect, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, prepareUploadPayload } from '../lib/apiClient.ts';

export interface DraftTimetableRow {
  id: string;
  subjectName: string;
  subjectCode: string;
  instructor: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  room: string;
  sessionType: 'lecture' | 'lab' | 'tutorial';
}

export interface ExtractedSubjectLegend {
  name: string;
  code: string;
  shortName: string;
  instructor: string;
}

export interface ExtractedTimetableMetadata {
  collegeName: string;
  department: string;
  semester: string;
  section: string;
}

interface ParseTimetableResponse {
  entries: Array<Omit<DraftTimetableRow, 'id'>>;
  subjects?: ExtractedSubjectLegend[];
  metadata?: ExtractedTimetableMetadata;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface Props {
  rows: DraftTimetableRow[];
  onChange: (rows: DraftTimetableRow[]) => void;
  availableSubjectNames?: string[];
  onDocumentExtracted?: (details: {
    entries: Array<Omit<DraftTimetableRow, 'id'>>;
    subjects: ExtractedSubjectLegend[];
    metadata: ExtractedTimetableMetadata;
  }) => void;
}

export function TimetableImporter({
  rows,
  onChange,
  availableSubjectNames = [],
  onDocumentExtracted,
}: Props) {
  const { getToken } = useAuth();
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extractedNotice, setExtractedNotice] = useState<string | null>(null);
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
    setError('Extraction cancelled. You can retry, paste timetable text, or add slots manually.');
  };

  const applyExtractedResponse = (res: ParseTimetableResponse, sourceLabel: string) => {
    const entries = res.entries || [];
    const subjects = res.subjects || [];
    const metadata = res.metadata || {
      collegeName: '',
      department: '',
      semester: '',
      section: '',
    };

    const newRows: DraftTimetableRow[] = entries.map((item, idx) => ({
      id: `ext-${Date.now()}-${idx}`,
      subjectName: item.subjectName || '',
      subjectCode: item.subjectCode || '',
      instructor: item.instructor || '',
      dayOfWeek: item.dayOfWeek ?? 1,
      startTime: item.startTime || '09:00',
      endTime: item.endTime || '10:00',
      room: item.room || '',
      sessionType: item.sessionType || 'lecture',
    }));

    if (newRows.length === 0 && subjects.length === 0) {
      setError(
        `No timetable classes could be detected in ${sourceLabel}. Try a clearer crop/screenshot, paste the timetable text directly, or click "Add Slot" below.`
      );
      return;
    }

    onChange([...rows, ...newRows]);
    onDocumentExtracted?.({ entries, subjects, metadata });

    const daySet = Array.from(new Set(newRows.map((r) => DAY_NAMES[r.dayOfWeek]))).filter(Boolean);
    const syncedParts: string[] = [
      `${newRows.length} class slots`,
      `${subjects.length} subjects`,
    ];
    if (daySet.length > 0) syncedParts.push(`days (${daySet.join(', ')})`);
    if (metadata.collegeName || metadata.department || metadata.section) {
      syncedParts.push('header details');
    }

    setExtractedNotice(
      `Extracted ${syncedParts.join(', ')} from ${sourceLabel}. All subjects, working days, and header details have been synced—please review every row below before saving.`
    );
  };

  const processFile = async (file: File) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort('timeout'), 120000);

    setLastFile(file);
    setError(null);
    setExtractedNotice(null);
    setExtracting(true);
    try {
      const payload = await prepareUploadPayload(file);
      const res = await apiRequest<ParseTimetableResponse>(
        '/api/parse-timetable',
        getToken,
        {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify(payload),
        }
      );

      applyExtractedResponse(res, `"${file.name}"`);
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        const reason = controller.signal.reason;
        if (reason === 'cancelled') return;
        setError(
          'Extraction timed out because the OCR service took too long. Click Retry Upload, paste the timetable text, or add slots manually.'
        );
      } else {
        setError(err instanceof Error ? err.message : 'Failed to parse timetable file.');
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setExtracting(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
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
    setExtractedNotice(null);
    setExtracting(true);
    try {
      const res = await apiRequest<ParseTimetableResponse>(
        '/api/parse-timetable',
        getToken,
        {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({ textContent: pastedText.trim() }),
        }
      );
      applyExtractedResponse(res, 'pasted text');
      if ((res.entries || []).length > 0) {
        setPastedText('');
        setShowPasteBox(false);
      }
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        if (controller.signal.reason === 'cancelled') return;
        setError('Extraction timed out. Please try again or add entries manually.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to parse timetable text.');
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setExtracting(false);
    }
  };

  const addManualRow = () => {
    onChange([
      ...rows,
      {
        id: `man-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        subjectName: availableSubjectNames[0] || '',
        subjectCode: '',
        instructor: '',
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '10:00',
        room: '',
        sessionType: 'lecture',
      },
    ]);
  };

  const updateRow = (id: string, patch: Partial<DraftTimetableRow>) => {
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
              Upload Weekly Timetable (Image, PDF, Excel, or CSV)
            </h4>
            <p className="text-xs text-slate-600">
              Extracts subjects, faculty names, codes, rooms, and all weekly slots so you can verify and edit before saving.
            </p>
            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <ImageIcon className="w-3.5 h-3.5" /> PNG / JPG / WebP
              </span>
              <span className="inline-flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5" /> PDF
              </span>
              <span className="inline-flex items-center gap-1.5">
                <FileSpreadsheet className="w-3.5 h-3.5" /> XLSX / CSV
              </span>
              <button
                type="button"
                onClick={() => setShowPasteBox((v) => !v)}
                className="text-blue-600 hover:underline font-medium"
              >
                {showPasteBox ? 'Hide paste box' : 'Or paste timetable text'}
              </button>
            </div>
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
                  Upload File
                </>
              )}
              <input
                type="file"
                accept="image/*,.pdf,.xlsx,.csv"
                className="hidden"
                disabled={extracting}
                onChange={handleFileUpload}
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
              onClick={addManualRow}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Slot
            </button>
          </div>
        </div>

        {showPasteBox && (
          <div className="pt-3 border-t border-slate-200 space-y-2">
            <textarea
              rows={4}
              value={pastedText}
              onChange={(e) => setPastedText(e.target.value)}
              placeholder="Paste rows from your timetable (e.g. Monday 09:00-10:00 Java Programming Room 204)..."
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

      {extractedNotice && (
        <div className="p-3 text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded-lg">
          {extractedNotice}
        </div>
      )}

      {rows.length > 0 ? (
        <div className="border border-slate-200 rounded-lg overflow-x-auto bg-white">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="py-2.5 px-3 font-medium">Subject</th>
                <th className="py-2.5 px-3 font-medium">Code</th>
                <th className="py-2.5 px-3 font-medium">Faculty</th>
                <th className="py-2.5 px-3 font-medium">Day</th>
                <th className="py-2.5 px-3 font-medium">Start</th>
                <th className="py-2.5 px-3 font-medium">End</th>
                <th className="py-2.5 px-3 font-medium">Type</th>
                <th className="py-2.5 px-3 font-medium">Room</th>
                <th className="py-2.5 px-3 font-medium text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50/60">
                  <td className="py-2 px-3 min-w-[165px]">
                    <input
                      type="text"
                      list="attendwise-subject-suggestions"
                      value={row.subjectName}
                      onChange={(e) => updateRow(row.id, { subjectName: e.target.value })}
                      placeholder="e.g. Java Programming"
                      className="w-full px-2 py-1.5 border border-slate-200 rounded text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="text"
                      value={row.subjectCode}
                      onChange={(e) => updateRow(row.id, { subjectCode: e.target.value })}
                      placeholder="Code"
                      className="w-20 px-2 py-1.5 border border-slate-200 rounded text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="text"
                      value={row.instructor}
                      onChange={(e) => updateRow(row.id, { instructor: e.target.value })}
                      placeholder="Faculty"
                      className="w-28 px-2 py-1.5 border border-slate-200 rounded text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <select
                      value={row.dayOfWeek}
                      onChange={(e) => updateRow(row.id, { dayOfWeek: Number(e.target.value) })}
                      className="px-2 py-1.5 border border-slate-200 rounded text-xs text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    >
                      {DAY_NAMES.map((name, idx) => (
                        <option key={name} value={idx}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="time"
                      value={row.startTime}
                      onChange={(e) => updateRow(row.id, { startTime: e.target.value })}
                      className="px-2 py-1.5 border border-slate-200 rounded text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="time"
                      value={row.endTime}
                      onChange={(e) => updateRow(row.id, { endTime: e.target.value })}
                      className="px-2 py-1.5 border border-slate-200 rounded text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <select
                      value={row.sessionType}
                      onChange={(e) =>
                        updateRow(row.id, {
                          sessionType: e.target.value as 'lecture' | 'lab' | 'tutorial',
                        })
                      }
                      className="px-2 py-1.5 border border-slate-200 rounded text-xs text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    >
                      <option value="lecture">Lecture</option>
                      <option value="lab">Lab</option>
                      <option value="tutorial">Tutorial</option>
                    </select>
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="text"
                      value={row.room}
                      onChange={(e) => updateRow(row.id, { room: e.target.value })}
                      placeholder="Room"
                      className="w-24 px-2 py-1.5 border border-slate-200 rounded text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                  </td>
                  <td className="py-2 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => removeRow(row.id)}
                      aria-label="Remove slot"
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {availableSubjectNames.length > 0 && (
            <datalist id="attendwise-subject-suggestions">
              {availableSubjectNames.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          )}
        </div>
      ) : (
        <div className="p-6 text-center border border-slate-200 rounded-lg bg-white">
          <p className="text-xs text-slate-500">
            No weekly classes added yet. Upload a timetable image/PDF/Excel file or click &ldquo;Add Slot&rdquo; to build your schedule manually.
          </p>
        </div>
      )}
    </div>
  );
}
