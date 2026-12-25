'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/lib/auth/auth-context';
import { DashboardLayout } from '@/components/layout/dashboard-layout';
import { store } from '@/lib/data/store';
import { Team, UserProfile } from '@/lib/types/pbl';
import { getIndustryPersonAccess, isFullAdmin } from '@/lib/auth/roles';
import {
  PHASE2_CRITERIA,
  PHASE2_INDUSTRY_DEADLINE_ID,
  PHASE2_INDUSTRY_DEADLINE_TITLE,
  SHEET,
  criterionForText,
} from '@/lib/data/evaluation-sheet';
import {
  Save,
  Lock,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Users,
  Award,
  Clock,
  RefreshCw,
  Loader2,
} from 'lucide-react';

type MarkValues = Record<string, string>;

function emptyMarkValues(): MarkValues {
  const row: MarkValues = {};
  PHASE2_CRITERIA.forEach((criterion) => {
    row[criterion.key] = '';
  });
  return row;
}

function sortTeams(teams: Team[]): Team[] {
  return [...teams].sort(
    (a, b) =>
      a.section.localeCompare(b.section) ||
      a.teamNumber.localeCompare(b.teamNumber, undefined, { numeric: true })
  );
}

/** Existing Phase 2 marks of one team, mapped back to the four sheet columns. */
function loadTeamScores(teamId: string): Record<string, MarkValues> {
  const team = store.getAllTeams().find((t) => t.id === teamId);
  const out: Record<string, MarkValues> = {};
  const existing = store
    .getAllEvaluations()
    .filter((e) => e.isAdminOnly && e.teamId === teamId && e.deadlineId === PHASE2_INDUSTRY_DEADLINE_ID);

  (team?.members || []).forEach((member) => {
    const row = emptyMarkValues();
    const ev = existing.find(
      (e) => e.studentId === member.id || (member.usn && e.studentUsn === member.usn)
    );
    if (ev) {
      (ev.criteriaScores || []).forEach((cs) => {
        const column = criterionForText(cs.criterion);
        if (!column || !(column.key in row)) return;
        const num = Number(cs.marksObtained);
        if (Number.isFinite(num)) row[column.key] = String(num);
      });
    }
    out[member.id] = row;
  });
  return out;
}

function rowTotal(values: MarkValues): number | null {
  let total = 0;
  for (const criterion of PHASE2_CRITERIA) {
    const raw = (values[criterion.key] ?? '').trim();
    if (raw === '') return null;
    const num = Number(raw);
    if (!Number.isFinite(num)) return null;
    total += num;
  }
  return Math.round(total * 100) / 100;
}

export default function Phase2MarksPage() {
  const { user } = useAuth();

  const industryAccess = useMemo(() => getIndustryPersonAccess(user), [user]);
  const isEditor = Boolean(
    user && industryAccess.isIndustry && industryAccess.allowedSemesters.includes(5)
  );
  const isAdminViewer = Boolean(user && isFullAdmin(user));
  const sectionsKey = (industryAccess.allowedSectionsBySemester[5] || []).join(',');
  const identity = useMemo(
    () => ({ id: user?.id, email: user?.email, name: user?.name }),
    [user?.id, user?.email, user?.name]
  );

  const [teams, setTeams] = useState<Team[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState('');
  const [scores, setScores] = useState<Record<string, MarkValues>>({});
  const [locked, setLocked] = useState(false);
  const [syncing, setSyncing] = useState(true);
  const [saving, setSaving] = useState(false);
  const [locking, setLocking] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const refreshTeams = useCallback((): Team[] => {
    const sem5 = store.getAllTeams().filter((t) => (t.semester || 5) === 5);
    const sections = sectionsKey ? sectionsKey.split(',') : [];
    let list: Team[] = [];
    if (isEditor) list = sem5.filter((t) => sections.includes(t.section));
    else if (isAdminViewer) list = sem5;
    const sorted = sortTeams(list);
    setTeams(sorted);
    return sorted;
  }, [isEditor, isAdminViewer, sectionsKey]);

  useEffect(() => {
    if (!user) return;
    const initial = refreshTeams();
    setSelectedTeamId((prev) => (initial.some((t) => t.id === prev) ? prev : initial[0]?.id || ''));
    setSyncing(true);
    store
      .syncFromSupabase(true)
      .then(() => {
        const fresh = refreshTeams();
        setSelectedTeamId((prev) => (fresh.some((t) => t.id === prev) ? prev : fresh[0]?.id || ''));
      })
      .catch(() => {})
      .finally(() => setSyncing(false));
  }, [user, refreshTeams]);

  useEffect(() => {
    if (!user || !selectedTeamId) {
      setScores({});
      setLocked(false);
      return;
    }
    setScores(loadTeamScores(selectedTeamId));
    setLocked(isEditor ? store.isPhase2LockedForTeam(identity, selectedTeamId) : false);
    setMessage(null);
  }, [selectedTeamId, teams, user, identity, isEditor]);

  const selectedTeam = useMemo(
    () => teams.find((t) => t.id === selectedTeamId),
    [teams, selectedTeamId]
  );
  const members = selectedTeam?.members || [];

  const updateMark = (studentId: string, key: string, raw: string) => {
    if (locked || !isEditor) return;
    const criterion = PHASE2_CRITERIA.find((c) => c.key === key);
    if (!criterion) return;
    let next = raw;
    if (raw !== '') {
      const num = Number(raw);
      if (!Number.isFinite(num)) return;
      if (num < 0) next = '0';
      else if (num > criterion.maxMarks) next = String(criterion.maxMarks);
    }
    setScores((prev) => ({
      ...prev,
      [studentId]: { ...(prev[studentId] || emptyMarkValues()), [key]: next },
    }));
  };

  const collectRows = ():
    | { ok: true; rows: Array<{ member: UserProfile; values: Record<string, number> }> }
    | { ok: false; error: string } => {
    if (!selectedTeam) return { ok: false, error: 'Select a team.' };
    if (members.length === 0) return { ok: false, error: 'This team has no students.' };
    const rows: Array<{ member: UserProfile; values: Record<string, number> }> = [];
    for (const member of members) {
      const row = scores[member.id] || emptyMarkValues();
      const values: Record<string, number> = {};
      for (const criterion of PHASE2_CRITERIA) {
        const raw = (row[criterion.key] ?? '').trim();
        if (raw === '') {
          return {
            ok: false,
            error: `Enter ${criterion.label} for ${member.name}${member.usn ? ` (${member.usn})` : ''}.`,
          };
        }
        const num = Number(raw);
        if (!Number.isFinite(num) || num < 0 || num > criterion.maxMarks) {
          return {
            ok: false,
            error: `${criterion.label} for ${member.name} must be between 0 and ${criterion.maxMarks}.`,
          };
        }
        values[criterion.key] = num;
      }
      rows.push({ member, values });
    }
    return { ok: true, rows };
  };

  const persistMarks = async (): Promise<boolean> => {
    if (!user || !selectedTeam) return false;
    const collected = collectRows();
    if (!collected.ok) {
      setMessage({ type: 'error', text: collected.error });
      return false;
    }

    const saved = collected.rows.map(({ member, values }) => {
      const criteriaScores = PHASE2_CRITERIA.map((criterion) => ({
        criterion: criterion.label,
        maxMarks: criterion.maxMarks,
        marksObtained: values[criterion.key],
        comments: '',
      }));
      const total = Object.values(values).reduce((sum, value) => sum + value, 0);
      return store.saveEvaluation({
        deadlineId: PHASE2_INDUSTRY_DEADLINE_ID,
        deadlineTitle: PHASE2_INDUSTRY_DEADLINE_TITLE,
        teamId: selectedTeam.id,
        teamNumber: selectedTeam.teamNumber,
        evaluatorId: user.id,
        evaluatorName: user.name,
        evaluationType: 'individual',
        studentId: member.id,
        studentName: member.name,
        studentUsn: member.usn,
        criteriaScores,
        totalMarks: Math.round(total * 100) / 100,
        maxTotalMarks: SHEET.phase2TotalMarks,
        facultyComments: '',
        isPublished: false,
        isAdminOnly: true,
      });
    });

    await store.syncTargeted('evaluations', saved);
    return true;
  };

  const handleSave = async () => {
    if (locked) {
      setMessage({ type: 'error', text: 'Marks are finalized and locked. They cannot be changed.' });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const ok = await persistMarks();
      if (ok) {
        setMessage({
          type: 'success',
          text: `Saved Phase 2 marks for Group ${selectedTeam?.teamNumber}. You can edit and save again, or click Finalize & Lock Marks.`,
        });
      }
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: err?.message || 'Could not save marks. Please try again.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleFinalizeAndLock = async () => {
    if (locked || !selectedTeam) return;
    const ok = window.confirm(
      `Finalize and lock Phase 2 marks for Group ${selectedTeam.teamNumber}?\n\n` +
        'After locking, these marks cannot be changed. They stay visible only to the main administrator.'
    );
    if (!ok) return;

    setSaving(true);
    setLocking(true);
    setMessage(null);
    try {
      const saved = await persistMarks();
      if (!saved) return;
      const count = store.lockPhase2EvaluationsForTeam(identity, selectedTeam.id);
      const lockedRecords = store.getPhase2Evaluations(selectedTeam.id);
      await store.syncTargeted('evaluations', lockedRecords);
      setLocked(true);
      setScores(loadTeamScores(selectedTeam.id));
      setMessage({
        type: 'success',
        text: `Finalized and locked ${count} mark record${count === 1 ? '' : 's'} for Group ${selectedTeam.teamNumber}. Marks are now visible only to the main administrator.`,
      });
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: err?.message || 'Could not finalize and lock marks. Please try again.',
      });
    } finally {
      setSaving(false);
      setLocking(false);
    }
  };

  if (!user) return null;

  if (!isEditor && !isAdminViewer) {
    return (
      <DashboardLayout>
        <div className="bg-white p-12 rounded-2xl border border-slate-200 text-center max-w-lg mx-auto space-y-4 my-12 shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7" />
          </div>
          <h2 className="text-xl font-extrabold text-slate-900">Access Restricted</h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            Phase 2 marks are entered by the mapped industry experts and viewed by the Main Administrator only.
          </p>
        </div>
      </DashboardLayout>
    );
  }

  const allowedSectionsLabel = (industryAccess.allowedSectionsBySemester[5] || []).join(', ');

  return (
    <DashboardLayout>
      <div className="space-y-6">

        {/* Header */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900">
              {isEditor ? 'Phase 2 Marks Entry' : 'Phase 2 Marks — Industry Experts (Read Only)'}
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              {isEditor
                ? `Enter Phase 2 marks for each student. Sections: ${allowedSectionsLabel || '—'}.`
                : 'Confidential Phase 2 marks entered by the industry experts. Visible only to the main administrator.'}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-indigo-50 border border-indigo-200">
              <ShieldCheck className="w-4 h-4 text-indigo-600" />
              <span className="text-xs font-bold text-indigo-700">
                {isEditor ? `Industry Expert • Sec ${allowedSectionsLabel}` : 'Main Admin View'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSyncing(true);
                store
                  .syncFromSupabase(true)
                  .then(() => {
                    const fresh = refreshTeams();
                    setSelectedTeamId((prev) =>
                      fresh.some((t) => t.id === prev) ? prev : fresh[0]?.id || ''
                    );
                  })
                  .catch(() => {})
                  .finally(() => setSyncing(false));
              }}
              disabled={syncing}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-100 disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Syncing...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Team selection */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-2">
            Select Team
          </label>
          <select
            value={selectedTeamId}
            onChange={(e) => setSelectedTeamId(e.target.value)}
            className="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            {teams.length === 0 && <option value="">No 5th semester teams found</option>}
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                Sec {t.section} • Group {t.teamNumber} — {t.projectTitle}
              </option>
            ))}
          </select>
        </div>

        {!selectedTeam ? (
          <div className="bg-white p-12 rounded-2xl border border-slate-200 text-center shadow-sm">
            {syncing ? (
              <Loader2 className="w-8 h-8 text-indigo-500 mx-auto animate-spin" />
            ) : (
              <>
                <Users className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                <p className="font-bold text-slate-700">No team selected.</p>
              </>
            )}
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">

            {/* Team header */}
            <div className="bg-gradient-to-r from-slate-900 to-indigo-950 p-6 text-white flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-wider font-bold text-indigo-300">
                  {SHEET.phase2Label}
                </p>
                <h2 className="text-xl font-bold mt-1">
                  Group {selectedTeam.teamNumber} • Section {selectedTeam.section}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">{selectedTeam.projectTitle}</p>
              </div>
              <div className="text-center bg-indigo-600/30 border border-indigo-500/30 rounded-xl px-6 py-3">
                <span className="block text-xs text-indigo-200 uppercase font-bold mb-1">
                  Max Per Student
                </span>
                <span className="text-3xl font-black">{SHEET.phase2TotalMarks}</span>
                <span className="text-sm text-indigo-300"> marks</span>
              </div>
            </div>

            {!isEditor && !locked && (
              <div className="px-6 pt-5">
                <div className="flex items-center gap-2 rounded-xl px-4 py-3 text-xs font-bold border bg-indigo-50 text-indigo-800 border-indigo-200">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  Read-only view. Only the mapped industry expert can enter and lock these marks.
                </div>
              </div>
            )}

            {locked && (
              <div className="px-6 pt-5">
                <div className="flex items-center gap-2 rounded-xl px-4 py-3 text-xs font-bold border bg-slate-100 text-slate-800 border-slate-300">
                  <Lock className="w-4 h-4 shrink-0" />
                  Finalized and locked. These marks cannot be changed and are visible only to the main administrator.
                </div>
              </div>
            )}

            {/* Students */}
            <div className="p-6 space-y-4">
              {members.length === 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 flex items-center gap-3">
                  <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
                  <p className="text-sm font-bold text-amber-900">This team has no students.</p>
                </div>
              ) : (
                members.map((member) => {
                  const row = scores[member.id] || emptyMarkValues();
                  const total = rowTotal(row);
                  return (
                    <div key={member.id} className="border border-slate-200 rounded-xl p-5 bg-slate-50">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-indigo-100 flex items-center justify-center font-bold text-indigo-700 text-sm">
                            {member.name.charAt(0)}
                          </div>
                          <div>
                            <p className="text-sm font-bold text-slate-800">{member.name}</p>
                            <p className="text-xs font-mono text-slate-500">{member.usn}</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <span className="text-xs font-bold text-slate-500 uppercase">P2 Total</span>
                          <p className="text-lg font-black text-indigo-700">
                            {total !== null ? total : '—'}
                            <span className="text-xs text-slate-400 font-semibold"> / {SHEET.phase2TotalMarks}</span>
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        {PHASE2_CRITERIA.map((criterion) => (
                          <div key={criterion.key}>
                            <label className="text-xs font-semibold text-slate-600 block mb-1">
                              {criterion.label}
                            </label>
                            <div className="flex items-center gap-2">
                              <input
                                type="number"
                                min={0}
                                max={criterion.maxMarks}
                                step={1}
                                value={row[criterion.key] ?? ''}
                                disabled={locked || !isEditor}
                                onChange={(e) => updateMark(member.id, criterion.key, e.target.value)}
                                placeholder="0"
                                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                              />
                              <span className="text-xs text-slate-500 font-bold shrink-0">
                                / {criterion.maxMarks}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Message */}
            {message && (
              <div className="px-6 pb-4">
                <div
                  className={`flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold border ${
                    message.type === 'success'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-rose-50 text-rose-700 border-rose-200'
                  }`}
                >
                  {message.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0" />
                  )}
                  {message.text}
                </div>
              </div>
            )}

            {/* Actions */}
            {isEditor && (
              <div className="border-t border-slate-200 bg-slate-50 p-6 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="text-xs">
                  {locked ? (
                    <span className="flex items-center gap-1.5 font-bold text-slate-900 bg-slate-200/70 border border-slate-400 px-3.5 py-1.5 rounded-xl">
                      <Lock className="w-4 h-4 shrink-0" />
                      <span>Marks are finalized and locked.</span>
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5 font-bold text-amber-800 bg-amber-100/70 border border-amber-300 px-3.5 py-1.5 rounded-xl">
                      <Clock className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>Marks stay hidden from students and faculty. Visible only to the main administrator.</span>
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving || locking || locked || members.length === 0}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-bold hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
                  >
                    <Save className="w-4 h-4" />
                    <span>{saving && !locking ? 'Saving...' : 'Save Marks'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleFinalizeAndLock}
                    disabled={saving || locking || locked || members.length === 0}
                    className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold shadow-lg disabled:opacity-50 disabled:cursor-not-allowed transition"
                  >
                    <Lock className="w-4 h-4" />
                    <span>{locking ? 'Locking...' : 'Finalize & Lock Marks'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Column legend */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex items-start gap-3">
          <Award className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-600 leading-relaxed">
            <strong className="text-slate-800">Phase 2 columns:</strong>{' '}
            {PHASE2_CRITERIA.map((c) => `${c.label}`).join(' • ')} — {SHEET.phase2TotalLabel}.
            These marks fill the Phase II columns of the department sheet for the main administrator.
          </div>
        </div>

      </div>
    </DashboardLayout>
  );
}
