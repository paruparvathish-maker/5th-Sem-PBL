/**
 * Submission reminders for every Phase I milestone that is still pending.
 *
 * Unlike `notifyReviewSubmission` (which is about one graded review and also
 * nudges guides), this campaign writes one professional email per student that
 * lists exactly which submissions their group still owes — the Final Project
 * Demo (15 marks) and the Final Research Paper (20 marks) included — with the
 * deadline and the individual marks at stake.
 */

import { store } from '@/lib/data/store';
import { fetchCloudSubmissions } from '@/lib/data/cloud-sync';
import { Deadline, Submission, Team } from '@/lib/types/pbl';
import { maxMarksForDeadline } from '@/lib/data/evaluation-sheet';
import { sendPblNotificationEmail } from '@/lib/utils/mailer';
import {
  formatDueDate,
  isRegisteredStudent,
  loadRegisteredAccounts,
  runInBatches,
  teamHasSubmission,
} from './review-reminders';

export interface PendingMilestone {
  id: string;
  title: string;
  dueLabel: string;
  dueFullLabel: string;
  maxMarks: number;
  passed: boolean;
}

/** Long form with the weekday, e.g. "Sunday, 20 December 2026 at 11:59 pm". */
function formatFullDueLabel(dueDate: string): string {
  const due = new Date(dueDate);
  if (Number.isNaN(due.getTime())) return 'as per the portal schedule';
  return due.toLocaleString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });
}

/** Every submission milestone (optionally a subset) with its marks and status. */
export function pendingSubmissionMilestones(deadlineIds?: string[]): PendingMilestone[] {
  const now = Date.now();
  const picked: Deadline[] = store
    .getAllDeadlines()
    .filter((deadline) => deadline.submissionRequired)
    .filter((deadline) => !deadlineIds?.length || deadlineIds.includes(deadline.id));

  return picked.map((deadline) => ({
    id: deadline.id,
    title: deadline.title,
    dueLabel: formatDueDate(deadline),
    dueFullLabel: formatFullDueLabel(deadline.dueDate),
    maxMarks: maxMarksForDeadline(deadline),
    passed: new Date(deadline.dueDate).getTime() < now,
  }));
}

export interface SubmissionReminderResult {
  milestones: { id: string; title: string; dueLabel: string; maxMarks: number }[];
  pendingTeams: number;
  studentsNotified: number;
  studentsSkippedNoAccount: number;
  failures: number;
  dryRun: boolean;
}

function hasMilestoneSubmission(team: Team, milestone: PendingMilestone, submissions: Submission[]): boolean {
  const forThisMilestone = submissions.filter(
    (submission) =>
      submission &&
      (submission.deadlineId === milestone.id ||
        (submission.deadlineTitle || '').trim().toLowerCase() === milestone.title.trim().toLowerCase())
  );
  return teamHasSubmission(team, forThisMilestone);
}

export async function notifyPendingSubmissions(
  origin: string,
  options: { deadlineIds?: string[]; section?: string; dryRun?: boolean } = {}
): Promise<SubmissionReminderResult> {
  const dryRun = options.dryRun === true;
  const sectionFilter = (options.section || '').trim().toUpperCase();
  const milestones = pendingSubmissionMilestones(options.deadlineIds);
  const milestoneSummary = milestones.map((milestone) => ({
    id: milestone.id,
    title: milestone.title,
    dueLabel: milestone.dueLabel,
    maxMarks: milestone.maxMarks,
  }));

  if (milestones.length === 0) {
    return {
      milestones: [],
      pendingTeams: 0,
      studentsNotified: 0,
      studentsSkippedNoAccount: 0,
      failures: 0,
      dryRun,
    };
  }

  const [registered, cloudSubs] = await Promise.all([
    loadRegisteredAccounts(),
    fetchCloudSubmissions().catch(() => [] as any[]),
  ]);
  const allSubs: Submission[] = [...store.getAllSubmissions(), ...(cloudSubs as Submission[])];

  const portalUrl = `${origin}/student/submissions`;
  const tasks: (() => Promise<{ success: boolean }>)[] = [];
  const plannedEmails = new Set<string>();
  let pendingTeams = 0;
  let plannedStudents = 0;
  let studentsSkippedNoAccount = 0;

  store
    .getAllTeams()
    .filter((team) => (team.semester || 5) === 5)
    .filter((team) => !sectionFilter || (team.section || '').toUpperCase() === sectionFilter)
    .forEach((team) => {
      const pending = milestones.filter((milestone) => !hasMilestoneSubmission(team, milestone, allSubs));
      if (pending.length === 0) return;
      pendingTeams += 1;

      const members = team.members || [];
      const recipients = new Map<string, { email: string; name: string }>();
      members.forEach((member) => {
        const match = isRegisteredStudent(registered, member);
        if (match) recipients.set(match.email.toLowerCase(), match);
      });
      studentsSkippedNoAccount += Math.max(0, members.length - recipients.size);

      const overdue = pending.filter((milestone) => milestone.passed);
      const pendingNames = pending.map((milestone) => milestone.title).join(' and ');

      const researchPaperOnly =
        pending.length === 1 &&
        (pending[0].id === 'dl-final-research-paper' || /research\s*paper/i.test(pending[0].title));

      recipients.forEach((student) => {
        if (plannedEmails.has(student.email)) return;
        plannedEmails.add(student.email);
        plannedStudents += 1;
        if (dryRun) return;

        const subject = researchPaperOnly
          ? `Reminder: Final Research Paper submission pending — Group ${team.teamNumber}, Section ${team.section}`
          : `Action required: ${pendingNames} pending for Group ${team.teamNumber}`;
        const heading = researchPaperOnly
          ? 'Final Research Paper submission is still pending for your group'
          : 'Completion of your pending PBL submissions';
        const intro = researchPaperOnly
          ? `This is a formal reminder from the Department of Computer Science and Engineering, DSATM. Our records show that Section ${team.section}, Group ${team.teamNumber} has not yet submitted the Final Research Paper on the DSATM Industrial PBL Portal.`
          : `This is a formal reminder from the Department of Computer Science and Engineering. Our records show that Group ${team.teamNumber} (Section ${team.section}) is yet to complete the following submission${
              pending.length === 1 ? '' : 's'
            } on the DSATM Industrial PBL Portal: ${pendingNames}.`;
        const details = researchPaperOnly
          ? [
              { label: 'Project group', value: `Section ${team.section} — Group ${team.teamNumber}` },
              { label: 'Project title', value: team.projectTitle || 'PBL Project' },
              { label: 'Milestone', value: pending[0].title },
              { label: 'Submission deadline', value: pending[0].dueFullLabel },
              { label: 'Marks', value: `${pending[0].maxMarks} marks per student (individual)` },
            ]
          : [
              { label: 'Project group', value: `Section ${team.section} — Group ${team.teamNumber}` },
              ...pending.map((milestone) => ({
                label: milestone.title,
                value: `${milestone.dueLabel} · ${milestone.maxMarks} marks per student`,
              })),
            ];
        const paragraphs = researchPaperOnly
          ? [
              `The submission window is open until <strong>${pending[0].dueFullLabel}</strong>. Kindly upload the final research paper in the department format as a single PDF before the deadline.`,
              'Only one submission is required per group; any member may upload the paper on behalf of the team. Marks are awarded to every student individually by the faculty guide after verification, so this submission is an individual academic requirement for all group members.',
              'If your group has already submitted the paper, please disregard this message. If you face any difficulty with the upload, contact your faculty guide before the deadline.',
            ]
          : [
              overdue.length > 0
                ? `Please note that the deadline for <strong>${overdue
                    .map((milestone) => milestone.title)
                    .join(' and ')}</strong> has already passed. If your group has submitted the document, kindly disregard this message; otherwise contact your faculty guide at the earliest so that a submission window can be considered.`
                : `The submission window is still open, and the portal accepts the upload until ${pending
                    .map((milestone) => milestone.dueLabel)
                    .join(' / ')}.`,
              'Only one upload per group is required; any member may submit on behalf of the team. Marks for each milestone are awarded to every student individually by the faculty guide after verification, so the submission is an individual academic requirement even though the document is shared.',
              'Kindly coordinate with your group members and faculty guide, and upload the document as a single PDF through the portal to avoid any delay in your Phase I evaluation.',
            ];

        tasks.push(() =>
          sendPblNotificationEmail({
            to: student.email,
            greetingName: student.name,
            subject,
            heading,
            intro,
            details,
            paragraphs,
            ctaLabel: researchPaperOnly ? 'Upload the research paper' : 'Open the submission portal',
            ctaUrl: portalUrl,
            closing: 'We appreciate your prompt attention to this academic requirement.',
            footnote:
              'This is an automated academic notification from the DSATM Industrial PBL Portal. Please do not reply to this message; for clarifications contact your faculty guide.',
          })
        );
      });
    });

  let studentsNotified = 0;
  let failures = 0;
  if (!dryRun && tasks.length > 0) {
    const results = await runInBatches(tasks, 5);
    results.forEach((result) => {
      if (result.success) studentsNotified += 1;
      else failures += 1;
    });
  }

  return {
    milestones: milestoneSummary,
    pendingTeams,
    studentsNotified: dryRun ? plannedStudents : studentsNotified,
    studentsSkippedNoAccount,
    failures,
    dryRun,
  };
}
