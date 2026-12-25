'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/lib/auth/auth-context';
import { DashboardLayout } from '@/components/layout/dashboard-layout';
import { store } from '@/lib/data/store';
import { 
  FileSpreadsheet, Upload, AlertCircle, CheckCircle2, 
  FileText, ArrowRight, ShieldAlert, Sparkles, Download, Check,
  RefreshCw, Award, Loader2
} from 'lucide-react';
import * as XLSX from 'xlsx';
import Link from 'next/link';
import { getGuideEmail, getGuidePhone } from '@/lib/data/seed-dataset';
import { isExecutiveViewer } from '@/lib/auth/roles';
import { Lock } from 'lucide-react';
import {
  buildMarksSections,
  countMarksTotals,
  downloadMarksExcel,
  downloadMarksPdf,
  downloadMarksListExcel,
  downloadMarksListPdf,
  MarksSectionGroup,
} from '@/lib/utils/marks-report';
import { hasAnyMark } from '@/lib/data/evaluation-sheet';

interface ParsedRecord {
  rowNum: number;
  usn: string;
  studentName: string;
  section: string;
  teamNumber: string;
  guideName: string;
  guideEmail: string;
  projectTitle: string;
  errors: string[];
}

type DownloadKind = 'sheet-xlsx' | 'sheet-pdf' | 'list-xlsx' | 'list-pdf';

/**
 * Section-wise 5th Semester marks download.
 *
 * Reads the same cloud snapshot the faculty guides write to, so marks published
 * after this page was opened show up on the next focus / refresh / download
 * without any manual data entry from the administrator.
 */
function SectionMarksDownloadPanel() {
  const [sections, setSections] = useState<MarksSectionGroup[]>(() =>
    buildMarksSections(store.getAllTeams(), store.getAllEvaluations())
  );
  const [isSyncing, setIsSyncing] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [exporting, setExporting] = useState<DownloadKind | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const refreshFromCloud = useCallback(async () => {
    setIsSyncing(true);
    try {
      await store.syncFromSupabase(true);
    } catch {
      // Keep whatever is already loaded; a download still uses the latest local copy.
    } finally {
      setSections(buildMarksSections(store.getAllTeams(), store.getAllEvaluations()));
      setLastSyncedAt(new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }));
      setIsSyncing(false);
    }
  }, []);

  useEffect(() => {
    void refreshFromCloud();
  }, [refreshFromCloud]);

  // A guide may publish marks while this page stays open, so pull the cloud
  // snapshot again whenever the administrator returns to the tab.
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === 'visible') void refreshFromCloud();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [refreshFromCloud]);

  const totals = useMemo(() => countMarksTotals(sections), [sections]);

  const handleDownload = async (kind: DownloadKind) => {
    setExporting(kind);
    setMessage(null);

    try {
      await store.syncFromSupabase(true).catch(() => {});
      const latest = buildMarksSections(store.getAllTeams(), store.getAllEvaluations());
      setSections(latest);

      if (latest.length === 0) {
        setMessage({ type: 'error', text: 'No 5th semester student records are available to export yet.' });
        return;
      }

      const stamp = new Date().toISOString().slice(0, 10);
      const isSheet = kind.startsWith('sheet');
      const isExcel = kind.endsWith('xlsx');
      const suffix = isSheet ? 'Official_Sheet' : 'Simple_List';
      const baseName = `DSATM_5th_Sem_PBL_Marks_${suffix}_${stamp}`;

      if (kind === 'sheet-xlsx') downloadMarksExcel(latest, `${baseName}.xlsx`);
      else if (kind === 'sheet-pdf') await downloadMarksPdf(latest, `${baseName}.pdf`);
      else if (kind === 'list-xlsx') downloadMarksListExcel(latest, `${baseName}.xlsx`);
      else await downloadMarksListPdf(latest, `${baseName}.pdf`);

      const fresh = countMarksTotals(latest);
      setMessage({
        type: 'success',
        text: `${isSheet ? 'Official sheet' : 'Simple list'} ${isExcel ? 'Excel' : 'PDF'} downloaded — ${fresh.sections} sections, ${fresh.teams} teams, ${fresh.students} students (Review 1 awarded: ${fresh.review1Awarded}, Review 2 awarded: ${fresh.review2Awarded}).`,
      });
    } catch (error) {
      setMessage({ type: 'error', text: 'Could not prepare the download. Please try again.' });
    } finally {
      setExporting(null);
    }
  };

  const exportDisabled = isSyncing || exporting !== null;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="bg-gradient-to-r from-indigo-950 via-indigo-900 to-violet-900 p-6 text-white flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Award className="h-5 w-5 text-amber-300" />
            <h2 className="text-lg font-extrabold">Section-wise Student Marks — 5th Semester</h2>
          </div>
          <p className="text-xs text-indigo-200 leading-relaxed max-w-2xl">
            Every section, team, student, faculty guide, project title and every mark submitted by the guides, in
            the department&apos;s BCS506 Phase 1 and Phase 2 evaluation sheet format — Review1 (05), Review 2 (10),
            Demo Review 3 (15), Research Paper (20), P1 Total (50), Technical approach + Implementation (20),
            Demo + Creativity + viva (10), PPT + verbal communication and presentation (10), Report + paper
            publication (10), P2 Total (50) and Total P1+P2 (100). Marks that have not been submitted stay blank,
            and marks already submitted are never changed. New marks published by any faculty guide sync here
            automatically. Phase 2 marks entered and locked by the industry experts also appear here for the Main
            Administrator only.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] font-semibold text-indigo-200">
            <span className="inline-flex items-center gap-1.5">
              <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin text-emerald-300' : 'text-emerald-300'}`} />
              {isSyncing ? 'Syncing with faculty submissions...' : `Live data${lastSyncedAt ? ` • updated ${lastSyncedAt}` : ''}`}
            </span>
            <span>•</span>
            <span>{totals.teams} teams</span>
            <span>•</span>
            <span>{totals.students} students</span>
            <span>•</span>
            <span>{totals.review1Awarded} Review 1 awarded</span>
            <span>•</span>
            <span>{totals.review2Awarded} Review 2 awarded</span>
          </div>
        </div>

        <div className="space-y-3 shrink-0">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-indigo-300 mb-1.5">
              Official department sheet
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleDownload('sheet-xlsx')}
                disabled={exportDisabled}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white font-extrabold text-[11px] shadow-lg shadow-emerald-900/40 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {exporting === 'sheet-xlsx' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
                <span>{exporting === 'sheet-xlsx' ? 'Preparing...' : 'Excel'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleDownload('sheet-pdf')}
                disabled={exportDisabled}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-extrabold text-[11px] shadow-lg shadow-rose-900/40 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {exporting === 'sheet-pdf' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                <span>{exporting === 'sheet-pdf' ? 'Preparing...' : 'PDF'}</span>
              </button>
            </div>
          </div>

          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-indigo-300 mb-1.5">
              Simple list (earlier format)
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleDownload('list-xlsx')}
                disabled={exportDisabled}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/25 text-white font-bold text-[11px] transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {exporting === 'list-xlsx' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
                <span>{exporting === 'list-xlsx' ? 'Preparing...' : 'Excel'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleDownload('list-pdf')}
                disabled={exportDisabled}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/25 text-white font-bold text-[11px] transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {exporting === 'list-pdf' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                <span>{exporting === 'list-pdf' ? 'Preparing...' : 'PDF'}</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void refreshFromCloud()}
            disabled={isSyncing || exporting !== null}
            title="Pull the latest marks submitted by faculty guides"
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/20 text-white font-bold text-[11px] transition disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <div className="p-6 space-y-4">
        {message && (
          <div
            className={`flex items-start gap-2 rounded-xl px-4 py-3 text-xs font-bold border ${
              message.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 text-rose-800 border-rose-200'
            }`}
          >
            {message.type === 'success'
              ? <CheckCircle2 className="h-4 w-4 shrink-0" />
              : <AlertCircle className="h-4 w-4 shrink-0" />}
            <span>{message.text}</span>
          </div>
        )}

        {sections.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
            <p className="text-xs font-bold text-slate-600">No 5th semester teams loaded yet.</p>
            <p className="text-[11px] text-slate-500 mt-1">
              Once guides begin submitting marks, the section-wise report can be downloaded here.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {sections.map((section) => {
              const studentCount = section.teams.reduce((count, team) => count + team.students.length, 0);
              const awarded = section.teams.reduce(
                (count, team) => count + team.students.filter((s) => hasAnyMark(s.marks)).length,
                0
              );
              return (
                <div key={section.section} className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-indigo-600">Section {section.section}</p>
                  <p className="text-xl font-black text-slate-900 leading-tight">{section.teams.length}</p>
                  <p className="text-[10px] font-semibold text-slate-500">teams · {studentCount} students</p>
                  <p className="text-[10px] font-bold text-emerald-700 mt-1">{awarded} with marks</p>
                </div>
              );
            })}
          </div>
        )}

        <div className="space-y-1.5 text-[11px] text-slate-500 leading-relaxed">
          <p>
            <strong className="text-slate-700">Official department sheet:</strong> department header, semester and
            section, subject, then Group No, USN, Student Name, Project Title, the four Phase I columns with P1 Total
            (50), the four Phase II columns with P2 Total (50), Total P1+P2 (100), and the Coordinator / HOD signature
            line — exactly as the printed BCS506 sheet.
          </p>
          <p>
            <strong className="text-slate-700">Simple list:</strong> the earlier format — Team, USN, Student Name,
            Faculty Guide, Project Title, Review 1 (out of 5) and Review 2 (out of 10).
          </p>
          <p>
            Both formats cover every section, team and student. The Excel workbook keeps one worksheet per section;
            the PDF starts every section on a new page. A blank cell means that guide has not submitted a mark yet —
            no stored mark is altered, rounded or filled in on the way out.
          </p>
        </div>
      </div>
    </div>
  );
}

export default function AdminImportPage() {
  const { user } = useAuth();
  if (!user) return null;

  if (isExecutiveViewer(user)) {
    return (
      <DashboardLayout>
        <div className="bg-white p-12 rounded-2xl border border-slate-200 text-center max-w-lg mx-auto space-y-4 my-12 shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7" />
          </div>
          <h2 className="text-xl font-extrabold text-slate-900">Access Restricted</h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            Excel batch data importing and dataset management are strictly restricted to the Main Administrator.
            Executive leadership accounts have access to supervise 4th Sem Research Papers and 5th Sem PBL Projects.
          </p>
          <Link
            href="/admin/teams"
            className="inline-flex items-center px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-md transition"
          >
            Go to 4th &amp; 5th Sem Projects
          </Link>
        </div>
      </DashboardLayout>
    );
  }

  const [fileName, setFileName] = useState<string | null>(null);
  const [parsedRecords, setParsedRecords] = useState<ParsedRecord[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [commitMessage, setCommitMessage] = useState<string | null>(null);

  const existingStudents = store.getStudents();
  const existingUsns = new Set(existingStudents.map(s => s.usn?.toUpperCase()));

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setFileName(file.name);
    setIsProcessing(true);
    setCommitMessage(null);

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const wsName = wb.SheetNames[0];
        const ws = wb.Sheets[wsName];
        const data = XLSX.utils.sheet_to_json<any>(ws, { header: 1 });

        // Skip header if present, parse rows
        const records: ParsedRecord[] = [];
        const seenUsnsInFile = new Set<string>();

        // Row iteration starting after header (row 1+)
        const rows = data.slice(1);

        rows.forEach((row: any, idx: number) => {
          if (!row || row.length === 0) return;

          const rowNum = idx + 2;
          const usn = String(row[0] || '').trim().toUpperCase();
          const studentName = String(row[1] || '').trim();
          const section = String(row[2] || '').trim().toUpperCase();
          const teamNumber = String(row[3] || '').trim().toUpperCase();
          const guideName = String(row[4] || '').trim();
          const guideEmail = String(row[5] || getGuideEmail(guideName)).trim().toLowerCase();
          const projectTitle = String(row[6] || 'Untitled Project').trim();

          const errors: string[] = [];

          // Validation Rule 1: Missing Required Fields
          if (!usn) errors.push('Missing USN');
          if (!studentName) errors.push('Missing Student Name');
          if (!section) errors.push('Missing Section');
          if (!teamNumber) errors.push('Missing Team Number');
          if (!guideName) errors.push('Missing Faculty Guide');

          // Validation Rule 2: Invalid Section Code
          if (section && !['A', 'B', 'C', 'D', 'E', 'F'].includes(section)) {
            errors.push(`Invalid Section "${section}" (Must be A, B, C, D, E, F)`);
          }

          // Validation Rule 3: Duplicate USN within File
          if (usn) {
            if (seenUsnsInFile.has(usn)) {
              errors.push(`Duplicate USN "${usn}" found within file`);
            } else {
              seenUsnsInFile.add(usn);
            }

            // Validation Rule 4: Duplicate USN in Database
            if (existingUsns.has(usn)) {
              errors.push(`USN "${usn}" already registered in database`);
            }
          }

          records.push({
            rowNum,
            usn,
            studentName,
            section,
            teamNumber,
            guideName,
            guideEmail,
            projectTitle,
            errors
          });
        });

        setParsedRecords(records);
      } catch (err: any) {
        alert('Failed to parse Excel file. Ensure file format is valid .xlsx or .csv');
      } finally {
        setIsProcessing(false);
      }
    };

    reader.readAsBinaryString(file);
  };

  // Download Sample Template Helper
  const downloadSampleTemplate = () => {
    const sampleData = [
      ['USN', 'Student Name', 'Section', 'Team Number', 'Faculty Guide', 'Faculty Email', 'Project Title'],
      ['1DT24CS999', 'Sample Student One', 'A', 'A18', 'Dr. Guruprasad B J', 'guruprasad-cse@dsatm.edu.in', 'AI Powered Traffic Signal Controller'],
      ['1DT24CS998', 'Sample Student Two', 'A', 'A18', 'Dr. Guruprasad B J', 'guruprasad-cse@dsatm.edu.in', 'AI Powered Traffic Signal Controller']
    ];
    const ws = XLSX.utils.aoa_to_sheet(sampleData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'PBL_Import_Template');
    XLSX.writeFile(wb, 'PBL_Student_Guide_Import_Template.xlsx');
  };

  const validRecords = parsedRecords.filter(r => r.errors.length === 0);
  const invalidRecords = parsedRecords.filter(r => r.errors.length > 0);

  const handleCommitImport = () => {
    if (validRecords.length === 0) {
      alert('No valid records to commit.');
      return;
    }

    setIsProcessing(true);

    const facultyMap = new Map<string, string>(); // guideEmail -> guideId

    validRecords.forEach(r => {
      // 1. Provision Guide Profile if missing
      let guideId = '';
      const existingFac = store.getFaculty().find(f => f.email.toLowerCase() === r.guideEmail.toLowerCase());
      if (existingFac) {
        guideId = existingFac.id;
      } else {
        const newFac = store.createProfile({
          name: r.guideName,
          email: r.guideEmail,
          phone: getGuidePhone(r.guideName),
          role: 'faculty',
          isFirstLogin: true
        });
        guideId = newFac.id;
      }

      // 2. Provision Student Profile
      const studentProf = store.createProfile({
        name: r.studentName,
        usn: r.usn,
        email: `${r.usn.toLowerCase()}@dsatm.edu.in`,
        role: 'student',
        section: r.section as any,
        isFirstLogin: true
      });

      // 3. Find or Create Team
      let teamObj = store.getAllTeams().find(t => t.teamNumber === r.teamNumber && t.section === r.section);
      if (!teamObj) {
        teamObj = store.createTeam({
          teamNumber: r.teamNumber,
          section: r.section as any,
          projectTitle: r.projectTitle,
          projectDescription: 'Imported via Excel dataset.',
          guideId: guideId,
          guideName: r.guideName,
          guideEmail: r.guideEmail,
          members: [studentProf]
        });
      } else {
        const updatedMembers = [...(teamObj.members || []), studentProf];
        store.updateTeam(teamObj.id, { members: updatedMembers });
      }
    });

    store.addAuditLog(user.id, user.name, user.role, 'Batch Excel Dataset Imported', 'System', 'ImportModule', {
      importedRecordsCount: validRecords.length,
      rejectedRecordsCount: invalidRecords.length
    });

    setIsProcessing(false);
    setCommitMessage(`Successfully committed ${validRecords.length} valid student records and team allocations to system database!`);
    setParsedRecords([]);
    setFileName(null);
  };

  return (
    <DashboardLayout>
      <div className="space-y-6">
        
        {/* Header */}
        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900">Excel / Word Data Import & Validation Engine</h1>
            <p className="text-sm text-slate-600 mt-1">
              Upload structured spreadsheets containing USN, Student Name, Section, Team #, and Guide allocations with instant validation preview.
            </p>
          </div>
          <button
            onClick={downloadSampleTemplate}
            className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs shadow-md flex items-center space-x-2 w-fit"
          >
            <Download className="h-4 w-4" />
            <span>Download Excel Template</span>
          </button>
        </div>

        {commitMessage && (
          <div className="p-4 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-bold flex items-center space-x-2">
            <CheckCircle2 className="h-4 w-4" />
            <span>{commitMessage}</span>
          </div>
        )}

        {/* Section-wise Marks Download (5th Semester) */}
        <SectionMarksDownloadPanel />

        {/* Upload Box */}
        <div className="bg-white p-8 rounded-2xl border-2 border-dashed border-rose-200 text-center space-y-4 shadow-sm">
          <div className="h-12 w-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
            <FileSpreadsheet className="h-6 w-6" />
          </div>

          <div>
            <h3 className="font-extrabold text-slate-900 text-base">
              {fileName ? `Loaded: ${fileName}` : 'Upload Excel (.xlsx / .xls) Document'}
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Expected Fields: USN, Student Name, Section (A-F), Team Number, Faculty Guide, Faculty Email, Project Title
            </p>
          </div>

          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={handleFileUpload}
            className="hidden"
            id="excel-import-input"
          />
          <label
            htmlFor="excel-import-input"
            className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-lg shadow-rose-600/30 cursor-pointer transition"
          >
            <Upload className="h-4 w-4" />
            <span>Select Excel File</span>
          </label>
        </div>

        {/* Interactive Validation Summary & Preview Table */}
        {parsedRecords.length > 0 && (
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-6">
            
            {/* Validation Banner */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
              <div className="flex items-center space-x-4">
                <div className="text-center px-3 py-1 bg-emerald-100 text-emerald-800 rounded-lg">
                  <span className="text-lg font-black block">{validRecords.length}</span>
                  <span className="text-[10px] font-bold uppercase">Valid Records</span>
                </div>

                <div className="text-center px-3 py-1 bg-rose-100 text-rose-800 rounded-lg">
                  <span className="text-lg font-black block">{invalidRecords.length}</span>
                  <span className="text-[10px] font-bold uppercase">Corrupt Rows</span>
                </div>
              </div>

              <button
                onClick={handleCommitImport}
                disabled={validRecords.length === 0 || isProcessing}
                className="px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs shadow-lg shadow-emerald-600/30 flex items-center space-x-2 transition disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                <span>{isProcessing ? 'Committing...' : `Commit ${validRecords.length} Valid Records to Database`}</span>
              </button>
            </div>

            {/* Preview Data Table with Error Highlighting */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 font-semibold bg-slate-50">
                    <th className="py-3 px-4">Row #</th>
                    <th className="py-3 px-4">USN</th>
                    <th className="py-3 px-4">Student Name</th>
                    <th className="py-3 px-4">Section</th>
                    <th className="py-3 px-4">Group #</th>
                    <th className="py-3 px-4">Faculty Guide</th>
                    <th className="py-3 px-4">Validation Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {parsedRecords.map((r, idx) => (
                    <tr key={idx} className={r.errors.length > 0 ? 'bg-rose-50/60' : 'hover:bg-slate-50/50'}>
                      <td className="py-3 px-4 font-mono font-bold text-slate-500">#{r.rowNum}</td>
                      <td className="py-3 px-4 font-mono font-bold text-slate-800">{r.usn || '—'}</td>
                      <td className="py-3 px-4 font-bold text-slate-800">{r.studentName || '—'}</td>
                      <td className="py-3 px-4 font-bold">{r.section || '—'}</td>
                      <td className="py-3 px-4 font-bold text-indigo-600">{r.teamNumber || '—'}</td>
                      <td className="py-3 px-4 text-slate-700">{r.guideName || '—'}</td>
                      <td className="py-3 px-4">
                        {r.errors.length === 0 ? (
                          <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px] flex items-center space-x-1 w-fit">
                            <Check className="h-3 w-3" />
                            <span>Valid</span>
                          </span>
                        ) : (
                          <div className="space-y-1">
                            {r.errors.map((err, errIdx) => (
                              <span key={errIdx} className="block px-2 py-0.5 rounded bg-rose-200 text-rose-900 font-bold text-[10px]">
                                ❌ {err}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

          </div>
        )}

      </div>
    </DashboardLayout>
  );
}
