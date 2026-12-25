/**
 * Official DSATM 5th Semester PBL evaluation sheet — BCS506 PBL,
 * "Phase 1 and Phase 2 Evaluation sheet".
 *
 * This is the single source of truth for the sheet layout: the phase columns,
 * their exact labels and their maximum marks. Marks are stored per student per
 * component, and every download reproduces this grid unchanged — no mark is
 * recalculated, rounded or renamed on the way out.
 */

export type SheetCriterionKey =
  | 'review1'
  | 'review2'
  | 'demo3'
  | 'researchPaper'
  | 'phase2Technical'
  | 'phase2Creativity'
  | 'phase2Presentation'
  | 'phase2Report';

export interface SheetCriterion {
  key: SheetCriterionKey;
  /** Exact column label printed on the department sheet. */
  label: string;
  maxMarks: number;
  phase: 1 | 2;
}

export const SHEET = {
  department: 'Department of Computer Science and Engineering',
  subject: 'Mobile Application Development BCS506 (PBL)',
  title: 'Phase 1 and Phase 2 Evaluation sheet',
  semesterSectionLabel: (section: string) => `5th Semester — Section ${section}`,
  phase1Label: 'Phase I — P1 Total 50',
  phase2Label: 'Phase II — P2 Total 50',
  groupNoLabel: 'Group No',
  usnLabel: 'USN',
  studentNameLabel: 'Student Name',
  projectTitleLabel: 'Project Title',
  phase1TotalLabel: 'P1 Total (50)',
  phase2TotalLabel: 'P2 Total (50)',
  grandTotalLabel: 'Total P1+P2 (100)',
  phase1TotalMarks: 50,
  phase2TotalMarks: 50,
  grandTotalMarks: 100,
  coordinatorSignature: 'Coordinator Signature',
  hodSignature: 'HOD Signature',
};

export const PHASE1_CRITERIA: SheetCriterion[] = [
  { key: 'review1', label: 'Review1 (05)', maxMarks: 5, phase: 1 },
  { key: 'review2', label: 'Review 2 (10)', maxMarks: 10, phase: 1 },
  { key: 'demo3', label: 'Demo Review 3 (15)', maxMarks: 15, phase: 1 },
  { key: 'researchPaper', label: 'Research Paper (20)', maxMarks: 20, phase: 1 },
];

export const PHASE2_CRITERIA: SheetCriterion[] = [
  { key: 'phase2Technical', label: 'Technical approach + Implementation (20)', maxMarks: 20, phase: 2 },
  { key: 'phase2Creativity', label: 'Demo + Creativity + viva (10)', maxMarks: 10, phase: 2 },
  { key: 'phase2Presentation', label: 'PPT + verbal communication and presentation (10)', maxMarks: 10, phase: 2 },
  { key: 'phase2Report', label: 'Report + paper publication (10)', maxMarks: 10, phase: 2 },
];

export const SHEET_CRITERIA: SheetCriterion[] = [...PHASE1_CRITERIA, ...PHASE2_CRITERIA];

/** Milestone that stores the Phase 2 marks entered by industry experts. */
export const PHASE2_INDUSTRY_DEADLINE_ID = 'dl-phase2-industry';
export const PHASE2_INDUSTRY_DEADLINE_TITLE = 'Phase 2 Evaluation (Industry Expert)';

export type SheetMarkMap = Partial<Record<SheetCriterionKey, number | null>>;

const SECOND_REVIEW_PATTERN = /2nd\s*review|second\s*review|review\s*[-#]?\s*2\b/i;
const FIRST_REVIEW_PATTERN = /1st\s*review|first\s*review|review\s*[-#]?\s*1\b/i;

/**
 * Keyword matchers for every column that is not one of the two graded reviews.
 * Order matters: the most specific label wins.
 */
const KEYWORD_MATCHERS: Array<[SheetCriterionKey, RegExp]> = [
  ['demo3', /demo\s*review\s*[-#]?\s*3|review\s*[-#]?\s*3|\bdemo\b/i],
  ['researchPaper', /research\s*paper|paper\s*publication/i],
  ['phase2Technical', /technical|implementation/i],
  ['phase2Creativity', /creativ|\bviva\b/i],
  ['phase2Presentation', /\bppt\b|presentation|verbal/i],
  ['phase2Report', /\breport\b|publication/i],
];

export function criterionByKey(key: SheetCriterionKey): SheetCriterion {
  return SHEET_CRITERIA.find((criterion) => criterion.key === key)!;
}

/** Resolves any stored label (deadline title or rubric criterion) to a sheet column. */
export function criterionForText(text: string | undefined | null): SheetCriterion | null {
  const value = (text || '').trim();
  if (!value) return null;
  // Exact department-sheet labels and keys win, so "Report + paper
  // publication (10)" stays in Phase 2 instead of matching the Phase 1
  // "Research Paper (20)" keyword.
  const lower = value.toLowerCase();
  const exact = SHEET_CRITERIA.find(
    (criterion) => criterion.label.toLowerCase() === lower || criterion.key.toLowerCase() === lower
  );
  if (exact) return exact;
  if (SECOND_REVIEW_PATTERN.test(value)) return criterionByKey('review2');
  if (FIRST_REVIEW_PATTERN.test(value)) return criterionByKey('review1');
  const hit = KEYWORD_MATCHERS.find(([, pattern]) => pattern.test(value));
  return hit ? criterionByKey(hit[0]) : null;
}

/** Resolves a review milestone to its sheet column. */
export function criterionForDeadline(
  deadline?: { id?: string; title?: string } | null
): SheetCriterion | null {
  if (!deadline) return null;
  if (deadline.id === 'dl-review-2') return criterionByKey('review2');
  if (deadline.id === 'dl-review-1') return criterionByKey('review1');
  // The portal's 5-mark project statement milestone is the Phase I first slot
  // on the department sheet, so its marks must not be dropped from the report.
  if (deadline.id === 'dl-project-stmt') return criterionByKey('review1');
  return criterionForText(deadline.title);
}

/**
 * Label a guide's marks are stored under, so the database rows carry the same
 * wording as the department sheet. Falls back to the first review column.
 */
export function criterionLabelForDeadline(deadline?: { id?: string; title?: string } | null): string {
  return (criterionForDeadline(deadline) || criterionByKey('review1')).label;
}

export function maxMarksForDeadline(deadline?: { id?: string; title?: string } | null): number {
  return (criterionForDeadline(deadline) || criterionByKey('review1')).maxMarks;
}

/** Sums only the marks actually submitted; a fully blank phase stays blank. */
export function sumMarks(marks: SheetMarkMap, criteria: SheetCriterion[]): number | null {
  let total = 0;
  let found = false;
  criteria.forEach((criterion) => {
    const value = marks[criterion.key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      total += value;
      found = true;
    }
  });
  return found ? Math.round(total * 100) / 100 : null;
}

export function phase1Total(marks: SheetMarkMap): number | null {
  return sumMarks(marks, PHASE1_CRITERIA);
}

export function phase2Total(marks: SheetMarkMap): number | null {
  return sumMarks(marks, PHASE2_CRITERIA);
}

export function grandTotal(marks: SheetMarkMap): number | null {
  const phase1 = phase1Total(marks);
  const phase2 = phase2Total(marks);
  if (phase1 === null && phase2 === null) return null;
  return Math.round(((phase1 || 0) + (phase2 || 0)) * 100) / 100;
}

export function hasAnyMark(marks: SheetMarkMap): boolean {
  return SHEET_CRITERIA.some((criterion) => typeof marks[criterion.key] === 'number');
}
