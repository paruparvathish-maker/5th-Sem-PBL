import * as XLSX from 'xlsx';
import type { Evaluation, Team } from '@/lib/types/pbl';
import {
  PHASE1_CRITERIA,
  PHASE2_CRITERIA,
  SHEET,
  SHEET_CRITERIA,
  SheetCriterion,
  SheetCriterionKey,
  SheetMarkMap,
  criterionForText,
  criterionForDeadline,
  grandTotal,
  hasAnyMark,
  phase1Total,
  phase2Total,
} from '@/lib/data/evaluation-sheet';

/**
 * Section-wise marks in the department's official BCS506 evaluation-sheet format.
 *
 * Marks are stored one evaluation per student per review, so every sheet column
 * is resolved from what the faculty guides actually submitted. A student with no
 * submitted mark keeps a blank cell — a missing mark is never printed as a zero
 * and a stored mark is never changed, rounded or recalculated.
 */

export const REVIEW1_MAX_MARKS = 5;
export const REVIEW2_MAX_MARKS = 10;

export type ReviewNumber = 1 | 2;

export interface MarksStudentRow {
  usn: string;
  name: string;
  marks: SheetMarkMap;
  phase1Total: number | null;
  phase2Total: number | null;
  grandTotal: number | null;
}

export interface MarksTeamGroup {
  teamNumber: string;
  projectTitle: string;
  guideName: string;
  students: MarksStudentRow[];
}

export interface MarksSectionGroup {
  section: string;
  teams: MarksTeamGroup[];
}

const SECOND_REVIEW_PATTERN = /2nd\s*review|second\s*review|review\s*[-#]?\s*2\b/i;

/** Review 2 is out of 10; every other review milestone is out of 5. */
export function reviewNumberOf(evaluation: Pick<Evaluation, 'deadlineId' | 'deadlineTitle'>): ReviewNumber {
  if (evaluation.deadlineId === 'dl-review-2') return 2;
  if (evaluation.deadlineId === 'dl-review-1') return 1;
  return SECOND_REVIEW_PATTERN.test(evaluation.deadlineTitle || '') ? 2 : 1;
}

const toMark = (value: unknown): number | null => {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return null;
  return numeric;
};

/** The mark a guide actually submitted, tolerating older rubric-only records. */
function submittedMark(evaluation: Evaluation): number | null {
  const total = toMark(evaluation.totalMarks);
  if (total !== null) return total;
  if (Array.isArray(evaluation.criteriaScores) && evaluation.criteriaScores.length === 1) {
    return toMark(evaluation.criteriaScores[0]?.marksObtained);
  }
  return null;
}

const teamOrder = (teamNumber: string): number => {
  const digits = parseInt(String(teamNumber || '').replace(/\D/g, ''), 10);
  return Number.isFinite(digits) ? digits : Number.MAX_SAFE_INTEGER;
};

/**
 * Builds the full section → team → student tree from the live store data, so the
 * sheet always matches whatever the faculty guides have submitted so far.
 */
export function buildMarksSections(teams: Team[], evaluations: Evaluation[]): MarksSectionGroup[] {
  const marksByStudent = new Map<string, SheetMarkMap>();
  // A student's own mark follows them if a team roster change moved them.
  const marksByUsn = new Map<string, SheetMarkMap>();

  const remember = (key: string, column: SheetCriterionKey, mark: number) => {
    const current = marksByStudent.get(key) || {};
    current[column] = mark;
    marksByStudent.set(key, current);
  };

  (evaluations || []).forEach((evaluation) => {
    if (!evaluation || !evaluation.teamId) return;

    const deadlineColumn = criterionForDeadline({
      id: evaluation.deadlineId,
      title: evaluation.deadlineTitle,
    });

    // A single-mark evaluation fills the column its milestone belongs to; a rubric
    // evaluation (Phase II has four components) fills one column per criterion.
    const entries: Array<{ column: SheetCriterionKey; mark: number }> = [];
    if (deadlineColumn) {
      const mark = submittedMark(evaluation);
      if (mark !== null) entries.push({ column: deadlineColumn.key, mark });
    } else {
      (evaluation.criteriaScores || []).forEach((criterion) => {
        const column = criterionForText(criterion?.criterion);
        const mark = toMark(criterion?.marksObtained);
        if (column && mark !== null) entries.push({ column: column.key, mark });
      });
    }

    if (entries.length === 0) return;

    const keys: string[] = [];
    if (evaluation.studentId) keys.push(`${evaluation.teamId}::id:${evaluation.studentId.trim().toLowerCase()}`);
    if (evaluation.studentUsn) {
      const usn = evaluation.studentUsn.trim().toLowerCase();
      keys.push(`${evaluation.teamId}::usn:${usn}`);
      keys.push(`usn:${usn}`);
    }

    keys.forEach((key) =>
      entries.forEach((entry) => {
        remember(key, entry.column, entry.mark);
        if (key.startsWith('usn:')) {
          const current = marksByUsn.get(key) || {};
          current[entry.column] = entry.mark;
          marksByUsn.set(key, current);
        }
      })
    );
  });

  const teamsBySection = new Map<string, MarksTeamGroup[]>();

  (teams || [])
    .filter((team) => (team.semester || 5) === 5)
    .forEach((team) => {
      const seen = new Set<string>();
      const students: MarksStudentRow[] = [];

      (team.members || []).forEach((member) => {
        if (!member) return;
        const identity = (member.usn || member.id || '').trim().toLowerCase();
        if (!identity || seen.has(identity)) return;
        seen.add(identity);

        const memberUsn = (member.usn || '').trim().toLowerCase();
        const marks: SheetMarkMap =
          marksByStudent.get(`${team.id}::id:${(member.id || '').trim().toLowerCase()}`) ||
          marksByStudent.get(`${team.id}::usn:${memberUsn}`) ||
          marksByUsn.get(`usn:${memberUsn}`) ||
          {};

        students.push({
          usn: member.usn || '',
          name: member.name || '',
          marks,
          phase1Total: phase1Total(marks),
          phase2Total: phase2Total(marks),
          grandTotal: grandTotal(marks),
        });
      });

      if (students.length === 0) return;

      students.sort((a, b) => a.usn.localeCompare(b.usn));

      const section = (team.section || 'A').toUpperCase();
      const group: MarksTeamGroup = {
        teamNumber: team.teamNumber,
        projectTitle: team.projectTitle || '',
        guideName: team.guideName || team.guideEmail || 'Guide not assigned',
        students,
      };

      const bucket = teamsBySection.get(section) || [];
      bucket.push(group);
      teamsBySection.set(section, bucket);
    });

  return Array.from(teamsBySection.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([section, sectionTeams]) => ({
      section,
      teams: sectionTeams.sort(
        (a, b) => teamOrder(a.teamNumber) - teamOrder(b.teamNumber) || a.teamNumber.localeCompare(b.teamNumber)
      ),
    }));
}

export interface MarksReportTotals {
  sections: number;
  teams: number;
  students: number;
  review1Awarded: number;
  review2Awarded: number;
  studentsWithMarks: number;
}

export function countMarksTotals(sections: MarksSectionGroup[]): MarksReportTotals {
  const totals: MarksReportTotals = {
    sections: sections.length,
    teams: 0,
    students: 0,
    review1Awarded: 0,
    review2Awarded: 0,
    studentsWithMarks: 0,
  };
  sections.forEach((section) => {
    totals.teams += section.teams.length;
    section.teams.forEach((team) => {
      team.students.forEach((student) => {
        totals.students += 1;
        if (typeof student.marks.review1 === 'number') totals.review1Awarded += 1;
        if (typeof student.marks.review2 === 'number') totals.review2Awarded += 1;
        if (hasAnyMark(student.marks)) totals.studentsWithMarks += 1;
      });
    });
  });
  return totals;
}

const HEADER_ROW_A = [
  SHEET.groupNoLabel,
  SHEET.usnLabel,
  SHEET.studentNameLabel,
  SHEET.projectTitleLabel,
  SHEET.phase1Label,
  '',
  '',
  '',
  '',
  SHEET.phase2Label,
  '',
  '',
  '',
  '',
  SHEET.grandTotalLabel,
];

const HEADER_ROW_B = [
  '',
  '',
  '',
  '',
  ...PHASE1_CRITERIA.map((criterion) => criterion.label),
  SHEET.phase1TotalLabel,
  ...PHASE2_CRITERIA.map((criterion) => criterion.label),
  SHEET.phase2TotalLabel,
  '',
];

const emptyCell = (mark: number | null | undefined) => (typeof mark === 'number' ? mark : '');

function sheetRow(team: MarksTeamGroup, student: MarksStudentRow): (string | number)[] {
  return [
    team.teamNumber,
    student.usn,
    student.name,
    team.projectTitle,
    ...PHASE1_CRITERIA.map((criterion) => emptyCell(student.marks[criterion.key])),
    emptyCell(student.phase1Total),
    ...PHASE2_CRITERIA.map((criterion) => emptyCell(student.marks[criterion.key])),
    emptyCell(student.phase2Total),
    emptyCell(student.grandTotal),
  ];
}

/** One worksheet per section, laid out exactly like the department's sheet. */
export function downloadMarksExcel(sections: MarksSectionGroup[], fileName: string): void {
  const workbook = XLSX.utils.book_new();
  const sheets = sections.length > 0 ? sections : [{ section: 'A', teams: [] as MarksTeamGroup[] }];
  const lastColumn = 14;

  sheets.forEach((section) => {
    const rows: (string | number)[][] = [
      [SHEET.department],
      [SHEET.semesterSectionLabel(section.section)],
      [SHEET.subject],
      [SHEET.title],
      HEADER_ROW_A,
      HEADER_ROW_B,
    ];

    section.teams.forEach((team) => {
      team.students.forEach((student) => {
        rows.push(sheetRow(team, student));
      });
    });

    // Signature block, as on the printed sheet.
    rows.push([]);
    rows.push([]);
    const signatureRow: string[] = new Array(lastColumn + 1).fill('');
    signatureRow[2] = SHEET.coordinatorSignature;
    signatureRow[9] = SHEET.hodSignature;
    rows.push(signatureRow);

    const worksheet = XLSX.utils.aoa_to_sheet(rows);

    // Two-tier header + merged title block, matching the official layout.
    worksheet['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: lastColumn } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: lastColumn } },
      { s: { r: 2, c: 0 }, e: { r: 2, c: lastColumn } },
      { s: { r: 3, c: 0 }, e: { r: 3, c: lastColumn } },
      { s: { r: 4, c: 0 }, e: { r: 5, c: 0 } },
      { s: { r: 4, c: 1 }, e: { r: 5, c: 1 } },
      { s: { r: 4, c: 2 }, e: { r: 5, c: 2 } },
      { s: { r: 4, c: 3 }, e: { r: 5, c: 3 } },
      { s: { r: 4, c: 4 }, e: { r: 4, c: 8 } },
      { s: { r: 4, c: 9 }, e: { r: 4, c: 13 } },
      { s: { r: 4, c: 14 }, e: { r: 5, c: 14 } },
    ];

    worksheet['!cols'] = [
      { wch: 8 },
      { wch: 15 },
      { wch: 30 },
      { wch: 46 },
      { wch: 12 },
      { wch: 13 },
      { wch: 18 },
      { wch: 19 },
      { wch: 12 },
      { wch: 32 },
      { wch: 24 },
      { wch: 30 },
      { wch: 26 },
      { wch: 12 },
      { wch: 18 },
    ];

    XLSX.utils.book_append_sheet(workbook, worksheet, `Section ${section.section}`);
  });

  XLSX.writeFile(workbook, fileName);
}

/** Landscape PDF: the official sheet, one section per run of pages. */
export async function downloadMarksPdf(sections: MarksSectionGroup[], fileName: string): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTableModule: any = await import('jspdf-autotable');
  const autoTable = autoTableModule.default || autoTableModule.autoTable;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const generatedOn = new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  const head = [
    [
      { content: SHEET.groupNoLabel, rowSpan: 2 },
      { content: SHEET.usnLabel, rowSpan: 2 },
      { content: SHEET.studentNameLabel, rowSpan: 2 },
      { content: SHEET.projectTitleLabel, rowSpan: 2 },
      { content: SHEET.phase1Label, colSpan: 5 },
      { content: SHEET.phase2Label, colSpan: 5 },
      { content: SHEET.grandTotalLabel, rowSpan: 2 },
    ],
    [
      ...PHASE1_CRITERIA.map((criterion: SheetCriterion) => criterion.label),
      SHEET.phase1TotalLabel,
      ...PHASE2_CRITERIA.map((criterion: SheetCriterion) => criterion.label),
      SHEET.phase2TotalLabel,
    ],
  ];

  const drawSheetHeader = (section: string) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(15, 23, 42);
    doc.text(SHEET.department, pageWidth / 2, 38, { align: 'center' });

    doc.setFontSize(10.5);
    doc.text(SHEET.semesterSectionLabel(section), pageWidth / 2, 54, { align: 'center' });

    doc.setFontSize(9.5);
    doc.text(SHEET.subject, pageWidth / 2, 68, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(SHEET.title, pageWidth / 2, 82, { align: 'center' });
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`Generated ${generatedOn}  •  Blank cell = mark not submitted by the guide`, pageWidth / 2, 94, { align: 'center' });
  };

  const drawSignatures = (y: number) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(30, 41, 59);
    doc.text(SHEET.coordinatorSignature, 120, y);
    doc.text(SHEET.hodSignature, pageWidth - 120, y, { align: 'right' });
  };

  let isFirstPage = true;

  sections.forEach((section) => {
    if (!isFirstPage) doc.addPage();
    isFirstPage = false;

    drawSheetHeader(section.section);

    const body: (string | number)[][] = [];
    section.teams.forEach((team) => {
      team.students.forEach((student) => {
        body.push(sheetRow(team, student));
      });
    });

    if (body.length === 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(148, 163, 184);
      doc.text('No student records available for this section yet.', 40, 120);
      drawSignatures(pageHeight - 46);
      return;
    }

    autoTable(doc, {
      head,
      body,
      startY: 108,
      margin: { left: 30, right: 30, top: 30, bottom: 46 },
      theme: 'grid',
      styles: { fontSize: 6, cellPadding: 2.2, textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.4 },
      headStyles: { fillColor: [30, 27, 75], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 5.6, valign: 'middle' },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: {
        0: { cellWidth: 34, fontStyle: 'bold', halign: 'center' },
        1: { cellWidth: 58 },
        2: { cellWidth: 96 },
        3: { cellWidth: 112 },
        4: { cellWidth: 40, halign: 'center' },
        5: { cellWidth: 40, halign: 'center' },
        6: { cellWidth: 42, halign: 'center' },
        7: { cellWidth: 42, halign: 'center' },
        8: { cellWidth: 42, halign: 'center', fontStyle: 'bold' },
        9: { cellWidth: 40, halign: 'center' },
        10: { cellWidth: 40, halign: 'center' },
        11: { cellWidth: 42, halign: 'center' },
        12: { cellWidth: 42, halign: 'center' },
        13: { cellWidth: 42, halign: 'center', fontStyle: 'bold' },
        14: { cellWidth: 42, halign: 'center', fontStyle: 'bold' },
      },
    });

    const finalY = (doc as any).lastAutoTable?.finalY ?? 120;
    const signatureY = finalY + 26;
    if (signatureY > pageHeight - 30) {
      doc.addPage();
      drawSheetHeader(section.section);
      drawSignatures(120);
    } else {
      drawSignatures(signatureY);
    }
  });

  if (sections.length === 0) {
    drawSheetHeader('A');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(148, 163, 184);
    doc.text('No 5th semester student records are available to export yet.', pageWidth / 2, 140, { align: 'center' });
  }

  const pageCount = doc.getNumberOfPages();
  for (let page = 1; page <= pageCount; page += 1) {
    doc.setPage(page);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(148, 163, 184);
    doc.text(`Page ${page} of ${pageCount}`, pageWidth / 2, pageHeight - 18, { align: 'center' });
  }

  doc.save(fileName);
}

export const SHEET_COLUMNS = SHEET_CRITERIA;

// ---------------------------------------------------------------------------
// Simple list format (the original download): one flat row per student with
// the guide and the two graded reviews only.
// ---------------------------------------------------------------------------

const SIMPLE_HEADERS = [
  'Team',
  'USN',
  'Student Name',
  'Faculty Guide',
  'Project Title',
  `Review 1 Marks (out of ${REVIEW1_MAX_MARKS})`,
  `Review 2 Marks (out of ${REVIEW2_MAX_MARKS})`,
];

const SIMPLE_COLUMN_WIDTHS = [10, 15, 28, 27, 52, 24, 24];

function simpleRow(team: MarksTeamGroup, student: MarksStudentRow): (string | number)[] {
  return [
    `Team ${team.teamNumber}`,
    student.usn,
    student.name,
    team.guideName,
    team.projectTitle,
    emptyCell(student.marks.review1),
    emptyCell(student.marks.review2),
  ];
}

/** One worksheet per section in the simple list format. */
export function downloadMarksListExcel(sections: MarksSectionGroup[], fileName: string): void {
  const workbook = XLSX.utils.book_new();
  const sheets = sections.length > 0 ? sections : [{ section: 'A', teams: [] as MarksTeamGroup[] }];

  sheets.forEach((section) => {
    const rows: (string | number)[][] = [SIMPLE_HEADERS];
    section.teams.forEach((team) => {
      team.students.forEach((student) => {
        rows.push(simpleRow(team, student));
      });
    });

    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    worksheet['!cols'] = SIMPLE_COLUMN_WIDTHS.map((wch) => ({ wch }));
    worksheet['!autofilter'] = { ref: `A1:G${Math.max(rows.length, 1)}` };
    XLSX.utils.book_append_sheet(workbook, worksheet, `Section ${section.section}`);
  });

  XLSX.writeFile(workbook, fileName);
}

/** Landscape PDF in the simple list format, one section after another. */
export async function downloadMarksListPdf(sections: MarksSectionGroup[], fileName: string): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTableModule: any = await import('jspdf-autotable');
  const autoTable = autoTableModule.default || autoTableModule.autoTable;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const generatedOn = new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  const totals = countMarksTotals(sections);
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  let isFirstPage = true;

  sections.forEach((section) => {
    if (!isFirstPage) doc.addPage();
    isFirstPage = false;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(15, 23, 42);
    doc.text('DSATM — 5th Semester PBL Section-wise Student Marks', 40, 42);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Generated ${generatedOn}  •  ${totals.sections} sections  •  ${totals.teams} teams  •  ${totals.students} students  •  Review 1 awarded to ${totals.review1Awarded}  •  Review 2 awarded to ${totals.review2Awarded}  •  Blank = marks not submitted yet`,
      40,
      57
    );

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(67, 56, 202);
    doc.text(`Section ${section.section}`, 40, 80);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    const sectionStudents = section.teams.reduce((count, team) => count + team.students.length, 0);
    doc.text(`${section.teams.length} teams  •  ${sectionStudents} students`, 40, 93);

    const body: (string | number)[][] = [];
    section.teams.forEach((team) => {
      team.students.forEach((student) => {
        body.push(simpleRow(team, student));
      });
    });

    if (body.length === 0) {
      doc.setFontSize(9);
      doc.setTextColor(148, 163, 184);
      doc.text('No student records available for this section yet.', 40, 112);
      return;
    }

    autoTable(doc, {
      head: [SIMPLE_HEADERS],
      body,
      startY: 102,
      margin: { left: 40, right: 40, top: 40, bottom: 40 },
      theme: 'grid',
      styles: { fontSize: 7.5, cellPadding: 3, textColor: [30, 41, 59], lineColor: [226, 232, 240], lineWidth: 0.4 },
      headStyles: { fillColor: [30, 27, 75], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 7.5 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: {
        0: { cellWidth: 44, fontStyle: 'bold' },
        1: { cellWidth: 76 },
        2: { cellWidth: 136 },
        3: { cellWidth: 118 },
        4: { cellWidth: 242 },
        5: { cellWidth: 73, halign: 'center' },
        6: { cellWidth: 73, halign: 'center' },
      },
    });
  });

  if (sections.length === 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(15, 23, 42);
    doc.text('DSATM — 5th Semester PBL Section-wise Student Marks', 40, 42);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(148, 163, 184);
    doc.text('No 5th semester student records are available to export yet.', 40, 70);
  }

  const pageCount = doc.getNumberOfPages();
  for (let page = 1; page <= pageCount; page += 1) {
    doc.setPage(page);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(148, 163, 184);
    doc.text(`Page ${page} of ${pageCount}`, pageWidth / 2, pageHeight - 18, { align: 'center' });
  }

  doc.save(fileName);
}
