'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '@/lib/auth/auth-context';
import { DashboardLayout } from '@/components/layout/dashboard-layout';
import { store } from '@/lib/data/store';
import {
  FileText, CheckCircle2, AlertOctagon, Lock,
  Upload, FileCheck, ArrowDownToLine, Users, ShieldAlert,
  Clock, AlertCircle, Info, Sparkles, ExternalLink
} from 'lucide-react';
import { Deadline, Submission, Team } from '@/lib/types/pbl';
import { downloadSubmissionFile, viewSubmissionFile } from '@/lib/utils/download';
import { getFileFromIdb, saveFileToIdb } from '@/lib/utils/idb-storage';
import { saveCloudSubmission } from '@/lib/data/cloud-sync';
import { MAX_UPLOAD_BYTES, uploadDocument } from '@/lib/utils/chunked-upload';

export default function StudentSubmissionsPage() {
  const { user } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Hooks must run on every render, so the signed-out case is handled after them.
  const studentKey = user ? user.id || user.usn || user.email : '';

  const [team, setTeam] = useState<Team | undefined>(store.getTeamByStudentId(studentKey));
  const [activeDeadline, setActiveDeadline] = useState<Deadline | undefined>(undefined);
  const [milestones, setMilestones] = useState<Deadline[]>([]);
  const [teamSubmissions, setTeamSubmissions] = useState<Submission[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileDataUrl, setFileDataUrl] = useState<string>('');
  const [remarks, setRemarks] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadData = () => {
    if (!user) return;
    const currentTeam = store.getTeamByStudentId(studentKey);
    setTeam(currentTeam);
    // Deadlines applicable to student
    const deadlines = store
      .getDeadlinesForStudent(user.section)
      .filter((deadline) => deadline.submissionRequired);
    setMilestones(deadlines);
    // A link from the deadlines page names the milestone it wants opened.
    const requestedId =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('deadlineId') : null;
    const selected =
      (requestedId ? deadlines.find((deadline) => deadline.id === requestedId) : undefined) ||
      deadlines.find((deadline) => deadline.id === 'dl-review-1' || deadline.title.toLowerCase().includes('1st review')) ||
      deadlines[0];
    setActiveDeadline(selected);

    if (currentTeam) {
      const subs = store.getSubmissionsForTeam(currentTeam.id);
      setTeamSubmissions(subs);
    }
  };

  useEffect(() => {
    if (!user) return;
    loadData();
    store.syncFromSupabase().then(() => {
      loadData();
      repairMissingFiles();
    });
  }, [studentKey, user?.section]);

  /**
   * Self-repair: if this browser still holds a document the server never
   * received, send it again through the chunked path. The submission's lock,
   * version and timestamp are never touched.
   */
  const repairMissingFiles = async () => {
    const currentTeam = store.getTeamByStudentId(studentKey);
    if (!currentTeam) return;
    const subs = store.getSubmissionsForTeam(currentTeam.id);

    for (const sub of subs) {
      if (!sub.id) continue;
      try {
        const meta = await fetch(`/api/submissions/file?id=${encodeURIComponent(sub.id)}&meta=1`, {
          cache: 'no-store',
        });
        if (meta.ok) continue; // The server already has a verified file.

        const local = await getFileFromIdb(sub.id);
        if (!local || !local.startsWith('data:')) continue;

        const uploaded = await uploadDocument({
          url: '/api/submissions/file',
          idField: 'submissionId',
          id: sub.id,
          version: sub.version || 1,
          dataUrl: local,
        });
        setMessage(
          uploaded.ok
            ? {
                type: 'success',
                text: `Your file was re-sent to the server for Group ${sub.teamNumber || currentTeam.teamNumber} (v${sub.version || 1}).`,
              }
            : {
                type: 'error',
                text: `Your file is on this device but could not be re-sent: ${uploaded.error}`,
              }
        );
      } catch {
        // A failed repair is reported by the upload branch above; nothing changes here.
      }
    }
  };

  // Existing submission for 1st Review
  // Only the document for the milestone on screen: a group that submitted one
  // milestone must still be able to upload the next one.
  const currentSubmission = activeDeadline
    ? teamSubmissions.find(
        (submission) =>
          submission.deadlineId === activeDeadline.id ||
          (submission.deadlineTitle || '').trim().toLowerCase() === activeDeadline.title.trim().toLowerCase()
      )
    : undefined;

  const isLocked = !!currentSubmission && currentSubmission.isLocked !== false;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > MAX_UPLOAD_BYTES) {
      setSelectedFile(null);
      setFileDataUrl('');
      setMessage({
        type: 'error',
        text: `That file is ${(file.size / (1024 * 1024)).toFixed(1)} MB. The maximum is 10 MB — compress the PDF and select it again.`,
      });
      return;
    }

    setSelectedFile(file);
    setMessage(null);

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setFileDataUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveAndLock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!team) {
      setMessage({ type: 'error', text: 'You are not assigned to a team.' });
      return;
    }

    if (!selectedFile) {
      setMessage({ type: 'error', text: 'Please select a document file (.pdf, .doc, .docx) to upload.' });
      return;
    }

    const deadlineId = activeDeadline?.id || 'dl-review-1';

    const confirmed = window.confirm(
      'Are you sure you want to Save & Lock this submission?\n\nOnce locked, this report will be finalized for your entire team and immediately submitted to your Guide and Admin.'
    );
    if (!confirmed) return;

    setIsSubmitting(true);
    setMessage(null);

    try {
      if (!fileDataUrl) {
        setMessage({ type: 'error', text: 'The file is still being read. Wait a moment and try again.' });
        return;
      }

      // 1. Upload and verify the document FIRST. Nothing is created or locked
      //    until the server confirms it holds every part with a matching SHA-256.
      const submissionId = store.submissionIdFor(deadlineId, team.id);
      const existing = store.getSubmissionsForTeam(team.id).find(s => s.id === submissionId);
      const uploaded = await uploadDocument({
        url: '/api/submissions/file',
        idField: 'submissionId',
        id: submissionId,
        version: (existing?.version || 0) + 1,
        dataUrl: fileDataUrl,
      });

      if (!uploaded.ok) {
        setMessage({
          type: 'error',
          text: `Upload failed, so nothing was submitted and nothing was locked. ${uploaded.error || ''}`.trim(),
        });
        return;
      }

      // 2. The document is safely stored: now create and lock the submission.
      const res = store.submitDocument(
        deadlineId,
        team.id,
        studentKey,
        selectedFile.name,
        selectedFile.type || 'application/pdf',
        selectedFile.size,
        fileDataUrl,
        remarks,
        submissionId
      );

      if (res.success && res.submission) {
        // Keep this browser's copy and persist the record for other devices.
        saveFileToIdb(res.submission.id, fileDataUrl).catch(console.error);
        await saveCloudSubmission(res.submission).catch(console.error);
        await store.syncToSupabase().catch(console.error);

        setMessage({
          type: 'success',
          text: `Document "${selectedFile.name}" saved and locked for Team Group ${team.teamNumber}. The server verified the file (SHA-256 ${(uploaded.sha256 || '').slice(0, 12)}…).`
        });
        setSelectedFile(null);
        setFileDataUrl('');
        setRemarks('');
        loadData();
      } else {
        setMessage({ type: 'error', text: res.error || 'Submission failed.' });
      }
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'An unexpected error occurred.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const formatFileSize = (bytes: number) => {
    if (!bytes) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
  };

  if (!user) return null;

  return (
    <DashboardLayout>
      <div className="space-y-6 max-w-4xl mx-auto">

        {/* Header */}
        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wider bg-indigo-100 text-indigo-700">
                Phase 1 Deliverable
              </span>
              <span className="px-2.5 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wider bg-emerald-100 text-emerald-800">
                5th Semester PBL
              </span>
            </div>
            <h1 className="text-2xl font-extrabold text-slate-900 mt-2">
              {activeDeadline ? `${activeDeadline.title} Submission` : 'Phase 1 Submission'}
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              {activeDeadline?.description ||
                'Upload your completed Phase 1 deliverable. Once saved and locked, the document is visible to all teammates, your Faculty Guide, and Admin.'}
            </p>
          </div>
          <div className="flex flex-col items-start md:items-end gap-1.5 shrink-0">
            <div className="flex items-center space-x-2 bg-slate-50 px-3.5 py-2 rounded-xl border border-slate-200">
              <Users className="h-4 w-4 text-indigo-600" />
              <span className="text-xs font-bold text-slate-800">Group {team?.teamNumber || 'N/A'} • Sec {user.section}</span>
            </div>
            <span className="text-[11px] text-slate-500 font-medium">Guide: {team?.guideName || 'Assigned Guide'}</span>
          </div>
        </div>

        {/* Milestone switcher: every submission milestone is uploadable */}
        {milestones.length > 1 && (
          <div className="bg-white p-3 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap gap-2">
            {milestones.map((milestone) => {
              const isActive = activeDeadline?.id === milestone.id;
              const isDone = teamSubmissions.some((submission) => submission.deadlineId === milestone.id);
              return (
                <button
                  key={milestone.id}
                  type="button"
                  onClick={() => {
                    setActiveDeadline(milestone);
                    setSelectedFile(null);
                    setFileDataUrl('');
                    setRemarks('');
                    setMessage(null);
                  }}
                  className={`px-3 py-2 rounded-xl text-xs font-bold border transition ${
                    isActive
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <span>{milestone.title}</span>
                  {isDone && <span className={isActive ? 'ml-1.5' : 'ml-1.5 text-emerald-600'}>✓</span>}
                </button>
              );
            })}
          </div>
        )}

        {/* Team & Project Overview Card */}
        {team && (
          <div className="bg-gradient-to-r from-slate-900 to-indigo-950 rounded-2xl p-6 text-white shadow-md">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-4">
              <div>
                <span className="text-xs uppercase font-extrabold tracking-wider text-amber-400">
                  Registered Project
                </span>
                <h2 className="text-lg font-bold mt-1 text-white">
                  {team.projectTitle && team.projectTitle !== 'To Be Decided (TBD)' ? team.projectTitle : 'DSATM 5th Sem PBL Project'}
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {isLocked ? (
                  <span className="flex items-center gap-1.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-3 py-1 rounded-xl text-xs font-extrabold">
                    <Lock className="w-3.5 h-3.5" /> Locked & Submitted
                  </span>
                ) : (
                  <span className="flex items-center gap-1.5 bg-amber-500/20 text-amber-300 border border-amber-500/30 px-3 py-1 rounded-xl text-xs font-extrabold">
                    <Clock className="w-3.5 h-3.5" /> Awaiting Submission
                  </span>
                )}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 text-xs">
              <div className="bg-white/5 rounded-xl p-3 border border-white/10">
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Faculty Guide</span>
                <span className="font-bold text-slate-100">{team.guideName}</span>
              </div>
              <div className="bg-white/5 rounded-xl p-3 border border-white/10">
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Team Members</span>
                <span className="font-bold text-slate-100">{team.members?.length || 0} Students</span>
              </div>
              <div className="bg-white/5 rounded-xl p-3 border border-white/10">
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Milestone Deadline</span>
                <span className="font-bold text-amber-300">
                  {activeDeadline?.dueDate ? new Date(activeDeadline.dueDate).toLocaleDateString() : 'Active'}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Message Feedback */}
        {message && (
          <div className={`p-4 rounded-xl text-xs font-semibold flex items-start space-x-2 border ${
            message.type === 'success' ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-rose-50 text-rose-800 border-rose-200'
          }`}>
            {message.type === 'success' ? <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" /> : <AlertOctagon className="h-4 w-4 shrink-0 mt-0.5" />}
            <span>{message.text}</span>
          </div>
        )}

        {/* ── CASE 1: SUBMISSION SAVED & LOCKED ── */}
        {isLocked && currentSubmission && (
          <div className="bg-white rounded-2xl border border-emerald-200 p-6 md:p-8 shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-slate-100 gap-3">
              <div className="flex items-center space-x-3">
                <div className="p-3 rounded-2xl bg-emerald-100 text-emerald-700">
                  <FileCheck className="h-6 w-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-extrabold text-slate-900 text-lg">
                      {activeDeadline?.title || 'Deliverable'} Submitted
                    </h3>
                    <span className="flex items-center gap-1 bg-emerald-100 text-emerald-800 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full border border-emerald-200">
                      <Lock className="w-3 h-3" /> Locked
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Your report is verified and synced with all team members and your faculty guide.
                  </p>
                </div>
              </div>

              {/* Download / View Button */}
              <button
                type="button"
                onClick={() => viewSubmissionFile(currentSubmission)}
                className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-md transition flex items-center justify-center gap-2 shrink-0 cursor-pointer"
                title="Open submitted document in new tab"
              >
                <ExternalLink className="w-4 h-4" />
                <span>View Document</span>
              </button>
            </div>

            {/* Submission File Card */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-white border border-slate-200 text-indigo-600">
                    <FileText className="h-6 w-6" />
                  </div>
                  <div>
                    <h4 className="font-bold text-slate-900 text-sm">{currentSubmission.fileName}</h4>
                    <p className="text-xs text-slate-500 font-mono mt-0.5">
                      {formatFileSize(currentSubmission.fileSize)} • Version {currentSubmission.version || 1}
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold">
                  {currentSubmission.status === 'late' ? 'Submitted Late' : 'Submitted on Time'}
                </span>
              </div>

              <div className="pt-3 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-slate-400 block text-[10px] font-bold uppercase">Submitted By</span>
                  <p className="font-bold text-slate-800">
                    {currentSubmission.studentName} {currentSubmission.studentUsn ? `(${currentSubmission.studentUsn})` : ''}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400 block text-[10px] font-bold uppercase">Submission Timestamp</span>
                  <p className="font-bold text-slate-800">
                    {new Date(currentSubmission.submissionTime).toLocaleString()}
                  </p>
                </div>
              </div>

              {currentSubmission.remarks && (
                <div className="pt-3 border-t border-slate-200">
                  <span className="text-slate-400 block text-[10px] font-bold uppercase">Student Remarks</span>
                  <p className="text-xs text-slate-700 mt-1 italic">"{currentSubmission.remarks}"</p>
                </div>
              )}
            </div>

            {/* Shared Awareness Notice */}
            <div className="p-4 rounded-xl bg-indigo-50 border border-indigo-200 flex items-start gap-3">
              <Info className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
              <div className="text-xs text-indigo-900 leading-relaxed">
                <p className="font-bold">Team Shared Submission</p>
                <p className="text-indigo-700 mt-0.5">
                  This submission applies to all <strong>{team?.members?.length || 0} members</strong> in Group {team?.teamNumber}. All teammates see this locked document in their respective logins.
                  Only the College Administrator can unlock this submission if a document replacement is required.
                </p>
              </div>
            </div>

            {/* AI Summary / Highlights */}
            {currentSubmission.aiSummary && (
              <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-600">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Automated AI Verification Check</span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">{currentSubmission.aiSummary}</p>
              </div>
            )}
          </div>
        )}

        {/* ── CASE 2: OPEN FOR SUBMISSION (UPLOAD & LOCK) ── */}
        {!isLocked && (
          <div className="bg-white rounded-2xl border border-slate-200 p-6 md:p-8 shadow-sm space-y-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center space-x-3">
                <div className="p-3 rounded-2xl bg-indigo-50 text-indigo-600">
                  <Upload className="h-6 w-6" />
                </div>
                <div>
                  <h3 className="font-extrabold text-slate-900 text-lg">
                    Upload {activeDeadline?.title || 'Phase 1 Deliverable'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Upload your Phase 1 report (PDF or Word document, max 10 MB — compress larger PDFs).
                  </p>
                </div>
              </div>
              <span className="flex items-center gap-1.5 bg-amber-50 text-amber-700 border border-amber-200 px-3 py-1 rounded-xl text-xs font-bold">
                Open for Submission
              </span>
            </div>

            <form onSubmit={handleSaveAndLock} className="space-y-6">

              {/* Upload Dropzone */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Select Report Document <span className="text-rose-500">*</span>
                </label>

                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileChange}
                  accept=".pdf,.doc,.docx"
                  className="hidden"
                />

                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-indigo-50/30 rounded-2xl p-8 text-center cursor-pointer transition-all hover:bg-indigo-50/50"
                >
                  <div className="w-12 h-12 rounded-2xl bg-indigo-100 text-indigo-600 flex items-center justify-center mx-auto mb-3">
                    <Upload className="w-6 h-6" />
                  </div>

                  {selectedFile ? (
                    <div className="space-y-1">
                      <p className="text-sm font-extrabold text-indigo-900">{selectedFile.name}</p>
                      <p className="text-xs font-semibold text-emerald-700">
                        {formatFileSize(selectedFile.size)} • Click to choose a different file
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <p className="text-sm font-bold text-slate-800">
                        Click to browse or drag and drop your report
                      </p>
                      <p className="text-xs text-slate-500">
                        Supported formats: PDF (.pdf), Microsoft Word (.doc, .docx) — Max 10 MB. A bigger PDF can be compressed with any online PDF compressor before choosing it here.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Remarks / Notes */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Submission Notes / Remarks (Optional)
                </label>
                <textarea
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="Any brief notes for your guide (e.g., prototype testing highlights, methodology references)..."
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-800 focus:ring-2 focus:ring-indigo-500 min-h-[90px] resize-none"
                />
              </div>

              {/* Shared Locking Notice */}
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div className="text-xs text-amber-900 leading-relaxed">
                  <p className="font-bold">Important Notice regarding Team Submission:</p>
                  <p className="text-amber-800 mt-0.5">
                    Only <strong>one member</strong> from Group {team?.teamNumber} needs to submit. Once you click <strong>Save & Lock Submission</strong>, it locks the submission for all teammates and makes it available for faculty guide grading.
                  </p>
                </div>
              </div>

              {/* Save & Lock Button */}
              <div className="pt-2">
                <button
                  type="submit"
                  disabled={!selectedFile || isSubmitting}
                  className={`w-full py-4 px-6 rounded-xl text-sm font-extrabold text-white shadow-lg transition-all flex items-center justify-center space-x-2 ${
                    !selectedFile || isSubmitting
                      ? 'bg-slate-300 cursor-not-allowed text-slate-500 shadow-none'
                      : 'bg-indigo-600 hover:bg-indigo-500 shadow-indigo-600/30'
                  }`}
                >
                  <Lock className="w-4 h-4" />
                  <span>
                    {isSubmitting ? 'Submitting & Locking...' : `Save & Lock ${activeDeadline?.title || 'Submission'}`}
                  </span>
                </button>
              </div>

            </form>
          </div>
        )}

      </div>
    </DashboardLayout>
  );
}