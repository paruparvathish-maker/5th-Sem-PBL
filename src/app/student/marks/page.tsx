'use client';

import React, { useState, useEffect } from 'react';
import { useAuth } from '@/lib/auth/auth-context';
import { DashboardLayout } from '@/components/layout/dashboard-layout';
import { store } from '@/lib/data/store';
import { Award, CheckCircle2, Clock, Lock, ShieldCheck, UserCheck } from 'lucide-react';
import { Evaluation } from '@/lib/types/pbl';
import {
  PHASE1_CRITERIA,
  SHEET,
  SheetMarkMap,
  criterionForDeadline,
  criterionForText,
  phase1Total,
} from '@/lib/data/evaluation-sheet';

/** Own Phase I marks of one student, mapped to the department sheet columns. */
function buildPhaseOneMarks(evaluations: Evaluation[]): SheetMarkMap {
  const marks: SheetMarkMap = {};
  evaluations.forEach((ev) => {
    const deadlineColumn = criterionForDeadline({ id: ev.deadlineId, title: ev.deadlineTitle });
    if (deadlineColumn) {
      const mark = typeof ev.totalMarks === 'number' ? ev.totalMarks : Number(ev.totalMarks);
      if (Number.isFinite(mark)) marks[deadlineColumn.key] = mark;
      return;
    }
    (ev.criteriaScores || []).forEach((c) => {
      const column = criterionForText(c?.criterion);
      const mark = typeof c?.marksObtained === 'number' ? c.marksObtained : Number(c?.marksObtained);
      if (column && Number.isFinite(mark)) marks[column.key] = mark;
    });
  });
  return marks;
}

export default function StudentMarksPage() {
  const { user } = useAuth();
  if (!user) return null;

  const studentTokens = [user.id, user.usn, user.email];

  const [team, setTeam] = useState(store.getTeamByStudentId(user.id || user.usn || user.email || ''));
  const [evaluations, setEvaluations] = useState<Evaluation[]>(
    store.getStudentEvaluations(studentTokens, true)
  );

  const loadData = () => {
    const t = store.getTeamByStudentId(user.id || user.usn || user.email || '');
    setTeam(t);
    setEvaluations(store.getStudentEvaluations(studentTokens, true));
  };

  useEffect(() => {
    loadData();
    store.syncFromSupabase().then(() => {
      loadData();
    });
  }, [user.id, user.usn, user.email]);

  const isFifthSem = (team?.semester || 5) === 5;
  const phaseOne = buildPhaseOneMarks(evaluations);

  return (
    <DashboardLayout>
      <div className="space-y-6">

        {/* Header */}
        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900">Review Marks &amp; Scorecards</h1>
            <p className="text-sm text-slate-600 mt-1">
              View your review marks entered by your assigned faculty guide.
            </p>
          </div>
          <div className="flex items-center space-x-2 bg-emerald-50 text-emerald-800 px-3 py-1.5 rounded-xl border border-emerald-200 text-xs font-bold">
            <ShieldCheck className="h-4 w-4" />
            <span>Strict Privacy: Your scores only</span>
          </div>
        </div>

        {/* Phase I — Section-wise Marks (department sheet columns) */}
        {isFifthSem && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-slate-900 to-indigo-950 p-6 text-white">
              <span className="px-2.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-amber-500/20 text-amber-300 border border-amber-500/30">
                Phase I
              </span>
              <h2 className="text-xl font-bold text-white mt-1">{SHEET.phase1Label}</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Your own Phase I marks in the department sheet format
                {team?.section ? ` • Section ${team.section}` : ''}
                {team?.teamNumber ? ` • Group ${team.teamNumber}` : ''}
              </p>
            </div>
            <div className="p-6">
              <div className="rounded-xl border border-slate-200 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 font-semibold bg-slate-50">
                      {PHASE1_CRITERIA.map((criterion) => (
                        <th key={criterion.key} className="py-3 px-4">{criterion.label}</th>
                      ))}
                      <th className="py-3 px-4">{SHEET.phase1TotalLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="hover:bg-slate-50/50">
                      {PHASE1_CRITERIA.map((criterion) => {
                        const mark = phaseOne[criterion.key];
                        return (
                          <td key={criterion.key} className="py-3 px-4">
                            {typeof mark === 'number' ? (
                              <span className="text-lg font-black text-indigo-600">
                                {mark}
                                <span className="text-[11px] text-slate-400 ml-1">/ {criterion.maxMarks}</span>
                              </span>
                            ) : (
                              <span className="text-slate-400 font-semibold">Pending</span>
                            )}
                          </td>
                        );
                      })}
                      <td className="py-3 px-4">
                        {typeof phase1Total(phaseOne) === 'number' ? (
                          <span className="text-xl font-black text-emerald-700">
                            {phase1Total(phaseOne)}
                            <span className="text-[11px] text-slate-400 ml-1">/ {SHEET.phase1TotalMarks}</span>
                          </span>
                        ) : (
                          <span className="text-slate-400 font-semibold">Pending</span>
                        )}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-slate-500 mt-3">
                &ldquo;Pending&rdquo; means your faculty guide has not entered that mark yet.
                Your own marks are shown here. Other students&apos; marks are not visible to you.
              </p>
            </div>
          </div>
        )}

        {/* No Marks State */}
        {evaluations.length === 0 ? (
          <div className="bg-white p-12 rounded-2xl border border-slate-200 text-center shadow-sm max-w-lg mx-auto">
            <Award className="h-12 w-12 text-slate-300 mx-auto mb-3" />
            <h3 className="text-lg font-bold text-slate-800">No Marks Entered Yet</h3>
            <p className="text-xs text-slate-500 mt-1">
              Your faculty guide has not entered marks for your reviews yet.
              Check back after your review presentation.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {evaluations.map((ev) => (
              <div key={ev.id} className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">

                {/* Scorecard Header */}
                <div className="bg-gradient-to-r from-slate-900 to-indigo-950 p-6 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <span className="px-2.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                      {ev.evaluationType === 'individual' ? 'Individual Evaluation' : 'Team Evaluation'}
                    </span>
                    <h3 className="text-xl font-bold text-white mt-1">
                      {ev.deadlineTitle || 'Review Presentation'}
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Evaluator: <strong className="text-white">{ev.evaluatorName}</strong>
                      {' \u2022 '}
                      Date: {new Date(ev.evaluatedAt).toLocaleDateString()}
                    </p>
                  </div>

                  {/* Score Badge */}
                  <div className="bg-indigo-600/30 border border-indigo-500/30 px-6 py-4 rounded-xl text-center min-w-[120px]">
                    <span className="text-xs text-indigo-200 font-semibold block uppercase mb-1">Your Score</span>
                    <span className="text-4xl font-black text-white">{ev.totalMarks}</span>
                    <span className="text-sm text-indigo-300"> / {ev.maxTotalMarks || 5}</span>
                  </div>
                </div>

                {/* Criteria Breakdown */}
                <div className="p-6 space-y-5">

                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-lg bg-indigo-50">
                      <UserCheck className="h-5 w-5 text-indigo-600" />
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-slate-800">{ev.deadlineTitle || 'Review Evaluation'} — Individual Assessment</h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Evaluated out of {ev.maxTotalMarks || 5} marks by your assigned guide.
                      </p>
                    </div>
                  </div>

                  {/* Criteria Table */}
                  <div className="rounded-xl border border-slate-200 overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 font-semibold bg-slate-50">
                          <th className="py-3 px-4 rounded-l-lg">Criterion</th>
                          <th className="py-3 px-4">Max Marks</th>
                          <th className="py-3 px-4">Marks Awarded</th>
                          <th className="py-3 px-4 rounded-r-lg">Faculty Comments</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {ev.criteriaScores?.map((c, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/50">
                            <td className="py-3 px-4 font-bold text-slate-800">{c.criterion}</td>
                            <td className="py-3 px-4 font-semibold text-slate-600">{c.maxMarks}</td>
                            <td className="py-3 px-4">
                              <span className="text-lg font-black text-indigo-600">{c.marksObtained}</span>
                              <span className="text-[11px] text-slate-400 ml-1">/ {c.maxMarks}</span>
                            </td>
                            <td className="py-3 px-4 text-slate-600 italic">{c.comments || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Overall Faculty Feedback */}
                  {ev.facultyComments && (
                    <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs">
                      <strong className="text-amber-900 block mb-1">Overall Faculty Feedback:</strong>
                      <p className="text-slate-700 italic leading-relaxed">{ev.facultyComments}</p>
                    </div>
                  )}

                  {/* Published Status */}
                  <div className="flex items-center gap-2">
                    {ev.isLocked ? (
                      <>
                        <Lock className="h-4 w-4 text-slate-700" />
                        <span className="text-xs font-bold text-slate-700">Finalized &amp; Locked by Faculty</span>
                      </>
                    ) : ev.isPublished ? (
                      <>
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        <span className="text-xs font-bold text-emerald-700">Published by Faculty</span>
                      </>
                    ) : (
                      <>
                        <Clock className="h-4 w-4 text-amber-600" />
                        <span className="text-xs font-bold text-amber-700">Entered by Faculty</span>
                      </>
                    )}
                  </div>

                  {/* Privacy Notice */}
                  <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex gap-3">
                    <ShieldCheck className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-xs font-bold text-emerald-900">Privacy Protected</p>
                      <p className="text-xs text-emerald-800 mt-1 leading-relaxed">
                        Your marks are displayed only for your account. Other students&apos; marks are not visible to you.
                      </p>
                    </div>
                  </div>

                </div>
              </div>
            ))}
          </div>
        )}

      </div>
    </DashboardLayout>
  );
}
