'use client';

import React, { useEffect, useMemo, useState, Suspense } from 'react';
import { useAuth } from '@/lib/auth/auth-context';
import { DashboardLayout } from '@/components/layout/dashboard-layout';
import { store } from '@/lib/data/store';
import { useSearchParams } from 'next/navigation';
import {
  Users,
  UserCheck,
  Save,
  Send,
  Lock,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  FileText,
  ExternalLink,
  ArrowDownToLine,
  RefreshCw,
} from 'lucide-react';
import { downloadSubmissionFile, viewSubmissionFile } from '@/lib/utils/download';
import { criterionLabelForDeadline, maxMarksForDeadline } from '@/lib/data/evaluation-sheet';

type EvaluationScope = 'team' | 'individual';

type StudentScore = {
  studentId: string;
  studentName: string;
  studentUsn: string;
  marksObtained: number;
  comments: string;
};

// Per-student marks follow the department's BCS506 evaluation sheet columns:
// Review1 (5), Review 2 (10), Demo Review 3 (15), Research Paper (20).
function maxMarksForReview(deadline?: { id?: string; title?: string }): number {
  return maxMarksForDeadline(deadline);
}

function FacultyEvaluationsContent() {
  const { user } = useAuth();
  const searchParams = useSearchParams();
  const preselectedTeamId = searchParams.get('teamId');

  if (!user) return null;

  // Load assigned teams and deadlines from store
  const [assignedTeams, setAssignedTeams] = useState(store.getTeamsByGuideId(user.id || user.email || user.name).filter(t => (t.semester || 5) === 5));
  const [allDeadlines, setAllDeadlines] = useState(store.getAllDeadlines());
  const [isSyncing, setIsSyncing] = useState(true);

  useEffect(() => {
    store.syncFromSupabase().then(() => {
      setAssignedTeams(store.getTeamsByGuideId(user.id || user.email || user.name).filter(t => (t.semester || 5) === 5));
      setAllDeadlines(store.getAllDeadlines());
      setIsSyncing(false);
    });
  }, [user.id, user.email, user.name]);

  const [selectedTeamId, setSelectedTeamId] = useState(preselectedTeamId || assignedTeams[0]?.id || '');
  const [selectedDeadlineId, setSelectedDeadlineId] = useState(
    allDeadlines.find((d) => d.deadlineType !== 'meeting')?.id || allDeadlines[0]?.id || ''
  );
  const scope: EvaluationScope = 'individual';

  // Individual student scores (for individual scope)
  const [studentScores, setStudentScores] = useState<StudentScore[]>([]);
  const [overallFeedback, setOverallFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  const [published, setPublished] = useState(false);
  const [locked, setLocked] = useState(() =>
    store.hasLockedMarksForFaculty({ id: user.id, email: user.email, name: user.name })
  );
  const [locking, setLocking] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const facultyIdentity = useMemo(
    () => ({ id: user.id, email: user.email, name: user.name }),
    [user.id, user.email, user.name]
  );

  // Derived values
  const selectedTeam = useMemo(
    () => assignedTeams.find((t) => t.id === selectedTeamId),
    [assignedTeams, selectedTeamId]
  );

  const selectedDeadline = useMemo(
    () => allDeadlines.find((d) => d.id === selectedDeadlineId),
    [allDeadlines, selectedDeadlineId]
  );

  // Max marks per student for the selected review (Review 2 = 10, others = 5)
  const maxMarks = useMemo(() => maxMarksForReview(selectedDeadline), [selectedDeadline]);

  // Load existing student scores or initialize defaults when team or deadline changes
  useEffect(() => {
    if (selectedTeam?.members) {
      const existingEvals = store.getAllEvaluations().filter(
        (e) => e.teamId === selectedTeamId && e.deadlineId === selectedDeadlineId
      );

      const hasPublished = existingEvals.some((e) => e.isPublished);
      setPublished(hasPublished);
      setLocked(store.hasLockedMarksForFaculty(facultyIdentity));

      if (existingEvals.length > 0 && existingEvals[0]?.facultyComments) {
        setOverallFeedback(existingEvals[0].facultyComments);
      } else {
        setOverallFeedback('');
      }

      setStudentScores(
        selectedTeam.members.map((m) => {
          const existing = existingEvals.find((e) => e.studentId === m.id);
          return {
            studentId: m.id,
            studentName: m.name,
            studentUsn: m.usn || '',
            marksObtained: existing ? Math.min(existing.totalMarks, maxMarks) : maxMarks,
            comments: existing?.criteriaScores?.[0]?.comments || existing?.facultyComments || '',
          };
        })
      );
    } else {
      setStudentScores([]);
      setPublished(false);
      setLocked(store.hasLockedMarksForFaculty(facultyIdentity));
      setOverallFeedback('');
    }
    setMessage(null);
  }, [selectedTeamId, selectedDeadlineId, selectedTeam, maxMarks, facultyIdentity]);

  // --- Score Updates ---
  const updateStudentMarks = (studentId: string, marks: number) => {
    if (locked) return;
    setStudentScores((prev) =>
      prev.map((s) =>
        s.studentId === studentId
          ? { ...s, marksObtained: Math.max(0, Math.min(maxMarks, marks)) }
          : s
      )
    );
  };

  const updateStudentComment = (studentId: string, comments: string) => {
    if (locked) return;
    setStudentScores((prev) =>
      prev.map((s) => (s.studentId === studentId ? { ...s, comments } : s))
    );
  };

  // --- Validation ---
  const validate = () => {
    if (!selectedTeamId) {
      setMessage({ type: 'error', text: 'Please select an assigned team.' });
      return false;
    }
    if (!selectedDeadlineId) {
      setMessage({ type: 'error', text: 'Please select a review milestone.' });
      return false;
    }
    if (scope === 'individual' && studentScores.length === 0) {
      setMessage({ type: 'error', text: 'No students found in the selected team.' });
      return false;
    }
    return true;
  };

  // --- Save / Publish ---
  const handleSave = (isPublished: boolean) => {
    if (locked) {
      setMessage({ type: 'error', text: 'Marks are finalized and locked. They cannot be changed.' });
      return;
    }
    if (!validate()) return;
    setSaving(true);
    setMessage(null);

    try {
      // Save one evaluation per student
      studentScores.forEach((s) => {
        store.saveEvaluation({
          deadlineId: selectedDeadlineId,
          deadlineTitle: selectedDeadline?.title || '1st Review Evaluation',
          teamId: selectedTeamId,
          teamNumber: selectedTeam?.teamNumber,
          evaluatorId: user.id,
          evaluatorName: user.name,
          evaluationType: 'individual',
          studentId: s.studentId,
          studentName: s.studentName,
          studentUsn: s.studentUsn,
          criteriaScores: [
            {
              // Stored under the department sheet's own column label.
              criterion: criterionLabelForDeadline(selectedDeadline),
              maxMarks,
              marksObtained: s.marksObtained,
              comments: s.comments,
            },
          ],
          totalMarks: s.marksObtained,
          maxTotalMarks: maxMarks,
          facultyComments: overallFeedback,
          isPublished,
        });
      });

      setPublished(isPublished);
      setMessage({
        type: 'success',
        text: isPublished
          ? `Marks saved and published successfully for Group ${selectedTeam?.teamNumber}! You can modify them anytime.`
          : `Draft saved for Group ${selectedTeam?.teamNumber}.`,
      });
    } catch (err) {
      console.error(err);
      setMessage({ type: 'error', text: 'Failed to save evaluation. Please try again.' });
    } finally {
      setSaving(false);
    }
  };

  // --- Finalize & Lock All Marks (for every team this faculty grades) ---
  const handleFinalizeAndLockAll = () => {
    setMessage(null);
    const keys = [user.id, user.email, user.name]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => v.trim().toLowerCase());
    const teamIds = new Set(assignedTeams.map((t) => t.id));
    const evalsToLock = store.getAllEvaluations().filter((e) => {
      if (e.isLocked || e.isAdminOnly) return false;
      if (teamIds.has(e.teamId)) return true;
      return [e.evaluatorId, e.evaluatorName].some(
        (v) => v && keys.includes(v.trim().toLowerCase())
      );
    });

    if (evalsToLock.length === 0) {
      setMessage({
        type: 'error',
        text: 'No saved marks found to finalize. Save or publish marks first.',
      });
      return;
    }

    const teamCount = assignedTeams.length;
    const ok = window.confirm(
      `Finalize and lock marks for all ${teamCount} team${teamCount === 1 ? '' : 's'} under your evaluation and grading?\n\n` +
      'Draft marks will be published to students. After locking, you cannot change any marks or comments.'
    );
    if (!ok) return;

    setLocking(true);
    try {
      const lockedCount = store.lockFacultyEvaluations(facultyIdentity);
      const selectedEvals = store.getAllEvaluations().filter(
        (e) => e.teamId === selectedTeamId && e.deadlineId === selectedDeadlineId
      );
      setLocked(true);
      setPublished(selectedEvals.some((e) => e.isPublished));
      setMessage({
        type: 'success',
        text: `Finalized and locked ${lockedCount} mark record${lockedCount === 1 ? '' : 's'} for all ${teamCount} team${teamCount === 1 ? '' : 's'}. Marks can no longer be changed.`,
      });
    } catch (err) {
      console.error(err);
      setMessage({ type: 'error', text: 'Failed to finalize and lock marks. Please try again.' });
    } finally {
      setLocking(false);
    }
  };

  return (
    <DashboardLayout>
      <div className="space-y-6">

        {/* ── Header ── */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900">
              5th Semester PBL Evaluation Interface
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Individual marks per student for the selected review — {maxMarks} marks for {selectedDeadline?.title || 'this review'}. (4th Sem research papers do not have graded marks).
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-amber-50 border border-amber-200">
              <Lock className="w-4 h-4 text-amber-600" />
              <span className="text-xs font-bold text-amber-700">5th Sem PBL Grading Only</span>
            </div>
            {locked ? (
              <span className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold">
                <Lock className="w-4 h-4 shrink-0" />
                <span>All Marks Finalized &amp; Locked</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={handleFinalizeAndLockAll}
                disabled={locking || saving}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shadow-sm disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer"
                title="Finalize and lock marks for all teams you evaluate and grade"
              >
                <Lock className="w-4 h-4 shrink-0" />
                <span>{locking ? 'Locking...' : 'Finalize & Lock All Marks'}</span>
              </button>
            )}
          </div>
        </div>

        {/* ── Team / Deadline Selection ── */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">

            {/* Team */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-2">
                Select Assigned Team
              </label>
              <select
                value={selectedTeamId}
                onChange={(e) => {
                  setSelectedTeamId(e.target.value);
                  setMessage(null);
                }}
                className="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                {assignedTeams.map((t) => (
                  <option key={t.id} value={t.id}>
                    Sec {t.section} • Group {t.teamNumber} — {t.projectTitle}
                  </option>
                ))}
              </select>
            </div>

            {/* Deadline / Review */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-2">
                Select Review Milestone
              </label>
              <select
                value={selectedDeadlineId}
                onChange={(e) => {
                  setSelectedDeadlineId(e.target.value);
                  setMessage(null);
                }}
                className="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                {/* Guide meetings carry no marks, so they are not graded here. */}
                {allDeadlines
                  .filter((d) => d.deadlineType !== 'meeting')
                  .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

        </div>

        {/* ── Evaluation Card ── */}
        {selectedTeamId && selectedDeadlineId && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">

            {/* Card Header */}
            <div className="bg-gradient-to-r from-slate-900 to-indigo-950 p-6 text-white flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-wider font-bold text-indigo-300">
                  {selectedDeadline?.title}
                </p>
                <h2 className="text-xl font-bold mt-1">
                  Rubric Scoring — Group {selectedTeam?.teamNumber}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Individual Student Evaluation ({maxMarks} marks max each)
                </p>
              </div>
              <div className="text-center bg-indigo-600/30 border border-indigo-500/30 rounded-xl px-6 py-3">
                <span className="block text-xs text-indigo-200 uppercase font-bold mb-1">Max Per Student</span>
                <span className="text-3xl font-black">{maxMarks}</span>
                <span className="text-sm text-indigo-300"> marks</span>
              </div>
            </div>

            {/* ── INDIVIDUAL STUDENT ── */}
            <div className="p-6 space-y-4">
                {(() => {
                  // The 2nd Review Evaluation has no separate upload milestone: it is graded
                  // on the report the group submitted for the 1st Review.
                  const isReviewTwo =
                    selectedDeadlineId === 'dl-review-2' ||
                    /2nd review|second review/i.test(selectedDeadline?.title || '');

                  const teamSubs = store.getSubmissionsForTeam(selectedTeamId);
                  const isReviewOneSubmission = (s: { deadlineId?: string; deadlineTitle?: string }) =>
                    s.deadlineId === 'dl-review-1' ||
                    /1st review|first review/i.test(s.deadlineTitle || '');

                  const ownSub = teamSubs.find(s =>
                    s.deadlineId === selectedDeadlineId ||
                    (selectedDeadlineId === 'dl-review-1' && isReviewOneSubmission(s))
                  );
                  const teamSub = ownSub || (isReviewTwo ? teamSubs.find(isReviewOneSubmission) : undefined);

                  if (teamSub) {
                    const basedOnReviewOne = !ownSub;
                    return (
                      <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className="p-2.5 bg-white rounded-xl border border-emerald-200 text-emerald-600 shrink-0">
                            <FileText className="w-5 h-5" />
                          </div>
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-sm font-extrabold text-slate-900">{teamSub.fileName}</p>
                              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                                Locked Submission
                              </span>
                              {basedOnReviewOne && (
                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-100 text-indigo-800">
                                  1st Review Report — basis for this evaluation
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-500 mt-0.5">
                              Submitted by <strong>{teamSub.studentName}</strong> on {new Date(teamSub.submissionTime).toLocaleDateString()}
                            </p>
                            {basedOnReviewOne && (
                              <p className="text-xs text-slate-500 mt-1">
                                2nd Review Evaluation marks are awarded on this submitted 1st Review report.
                              </p>
                            )}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => viewSubmissionFile(teamSub)}
                          className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-sm flex items-center justify-center gap-1.5 transition shrink-0 cursor-pointer"
                          title="Open report document in new tab"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>View Document</span>
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div className="p-4 rounded-xl border border-amber-200 bg-amber-50 flex items-center gap-3">
                      <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
                      <div>
                        <p className="text-sm font-bold text-amber-900">
                          {isReviewTwo ? '1st Review Report' : `${selectedDeadline?.title || 'Review'} Deliverable`}
                        </p>
                        <p className="text-xs text-amber-700 mt-0.5">
                          {isReviewTwo
                            ? `Group ${selectedTeam?.teamNumber} has not uploaded their 1st Review report yet. The 2nd Review Evaluation is graded on that report, so you can still enter and publish marks.`
                            : `Group ${selectedTeam?.teamNumber} has not uploaded their report document for this review yet.`}
                        </p>
                      </div>
                    </div>
                  );
                })()}

                <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Individual Student Marks (Out of {maxMarks})
                </h3>

                {studentScores.map((s, i) => (
                  <div key={s.studentId} className="border border-slate-200 rounded-xl p-5 bg-slate-50">
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">

                      {/* Student info */}
                      <div className="lg:col-span-4 flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-indigo-100 flex items-center justify-center font-bold text-indigo-700 text-sm">
                          {s.studentName.charAt(0)}
                        </div>
                        <div>
                          <p className="text-sm font-bold text-slate-800">{s.studentName}</p>
                          <p className="text-xs font-mono text-slate-500">{s.studentUsn}</p>
                        </div>
                      </div>

                      {/* Max marks */}
                      <div className="lg:col-span-2">
                        <p className="text-xs font-semibold text-slate-500">Max Marks</p>
                        <p className="text-sm font-bold text-slate-800 mt-1">{maxMarks}</p>
                      </div>

                      {/* Marks awarded */}
                      <div className="lg:col-span-2">
                        <label className="text-xs font-semibold text-slate-500">Marks Awarded</label>
                        <div className="flex items-center gap-2 mt-1">
                          <input
                            type="number"
                            min={0}
                            max={maxMarks}
                            step={1}
                            value={s.marksObtained}
                            disabled={locked}
                            onChange={(e) => updateStudentMarks(s.studentId, Number(e.target.value))}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                          />
                          <span className="text-xs text-slate-500 font-bold">/ {maxMarks}</span>
                        </div>
                      </div>

                      {/* Comment */}
                      <div className="lg:col-span-4">
                        <label className="text-xs font-semibold text-slate-500">Comment</label>
                        <input
                          type="text"
                          value={s.comments}
                          disabled={locked}
                          onChange={(e) => updateStudentComment(s.studentId, e.target.value)}
                          placeholder="Optional comment..."
                          className="w-full mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

            {/* ── Overall Feedback ── */}
            <div className="border-t border-slate-200 p-6">
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-2">
                Overall Faculty Summary Feedback
              </label>
              <textarea
                rows={3}
                value={overallFeedback}
                disabled={locked}
                onChange={(e) => { if (!locked) setOverallFeedback(e.target.value); }}
                placeholder="Provide constructive feedback, recommendations for next review..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
              />
            </div>

            {/* ── Message ── */}
            {message && (
              <div className="px-6 pb-4">
                <div className={`flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold border ${
                  message.type === 'success'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border-rose-200'
                }`}>
                  {message.type === 'success'
                    ? <CheckCircle2 className="w-4 h-4 shrink-0" />
                    : <AlertCircle className="w-4 h-4 shrink-0" />
                  }
                  {message.text}
                </div>
              </div>
            )}

            {/* ── Actions ── */}
            <div className="border-t border-slate-200 bg-slate-50 p-6 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="text-xs">
                {locked ? (
                  <span className="flex items-center gap-1.5 font-bold text-slate-900 bg-slate-200/70 border border-slate-400 px-3.5 py-1.5 rounded-xl">
                    <Lock className="w-4 h-4 shrink-0" />
                    <span>Marks are finalized and locked. You cannot change them.</span>
                  </span>
                ) : published ? (
                  <span className="flex items-center gap-1.5 font-bold text-emerald-800 bg-emerald-100/70 border border-emerald-300 px-3.5 py-1.5 rounded-xl">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Marks are currently Published. You can modify scores above and click "Update & Republish Marks".</span>
                  </span>
                ) : (
                  <span className="flex items-center gap-1.5 font-bold text-amber-800 bg-amber-100/70 border border-amber-300 px-3.5 py-1.5 rounded-xl">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Marks are not yet published to students.</span>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => handleSave(false)}
                  disabled={saving || locked}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-bold hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
                >
                  <Save className="w-4 h-4" />
                  <span>{saving ? 'Saving...' : 'Save Draft'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSave(true)}
                  disabled={saving || locked}
                  className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-sm font-bold shadow-lg shadow-amber-600/30 disabled:opacity-50 disabled:cursor-not-allowed transition"
                >
                  <Send className="w-4 h-4" />
                  <span>{published ? 'Update & Republish Marks' : 'Publish Marks to Students'}</span>
                </button>
              </div>
            </div>

          </div>
        )}

      </div>
    </DashboardLayout>
  );
}

export default function FacultyEvaluationsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs font-bold text-slate-500">Loading evaluation interface...</div>}>
      <FacultyEvaluationsContent />
    </Suspense>
  );
}
