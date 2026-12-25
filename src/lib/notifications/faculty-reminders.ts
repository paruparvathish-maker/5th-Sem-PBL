/**
 * Closing-week reminder for faculty guides.
 *
 * One email per faculty member, stating what the department expects from them
 * this week and what is still outstanding on their own account:
 *
 *   • the Final Project Demo is mandatory on or before 12 Dec 2026, 5:00 PM,
 *     graded individually out of 15 marks per student
 *   • the Final Research Paper closes on 16 Dec 2026, 5:00 PM, 20 marks each
 *   • every group has a guide meeting in the 8–11 Dec window that must be held
 *   • Review 1 and Review 2 marks that are still missing must be entered today
 */

import { store } from '@/lib/data/store';
import { fetchCloudDynamicStore } from '@/lib/data/cloud-sync';
import { Evaluation, GuideMeeting, Team, UserProfile } from '@/lib/types/pbl';
import { sendPblNotificationEmail } from '@/lib/utils/mailer';
import { formatDueDate, runInBatches } from './review-reminders';
import {
  FINAL_DEMO_DEADLINE,
  FINAL_RESEARCH_PAPER_DEADLINE,
  GUIDE_MEETING_TITLE,
} from '@/lib/data/milestones';

const REVIEW_1_MATCH = /1st\s*review|first\s*review|review\s*[-#]?\s*1\b/i;
const REVIEW_2_MATCH = /2nd\s*review|second\s*review|review\s*[-#]?\s*2\b/i;

export interface FacultyObligations {
  facultyId: string;
  name: string;
  email: string;
  teams: { teamNumber: string; section: string }[];
  pendingReview1: number;
  pendingReview2: number;
  review1Students: number;
  review2Students: number;
  meetings: { teamNumber: string; date: string; status: string }[];
  meetingsPending: number;
}

function isGraded(evaluation: Evaluation | undefined): boolean {
  if (!evaluation) return false;
  return typeof evaluation.totalMarks === 'number' && Number.isFinite(evaluation.totalMarks);
}

function matchesReview(evaluation: Evaluation, which: 1 | 2): boolean {
  const id = evaluation.deadlineId || '';
  const title = evaluation.deadlineTitle || '';
  if (which === 1) return id === 'dl-review-1' || REVIEW_1_MATCH.test(title);
  return id === 'dl-review-2' || REVIEW_2_MATCH.test(title);
}

function mergeRecords<T extends { id?: string }>(base: T[], incoming: T[]): T[] {
  const map = new Map<string, T>();
  [...base, ...incoming].forEach((record) => {
    if (!record || !record.id) return;
    map.set(record.id, { ...(map.get(record.id) || {}), ...record });
  });
  return Array.from(map.values());
}

/** The durable snapshot wins over the seed copy the server started from. */
async function loadLiveCollections(): Promise<{ evaluations: Evaluation[]; meetings: GuideMeeting[] }> {
  const cloud = await fetchCloudDynamicStore().catch(() => null);
  return {
    evaluations: mergeRecords<Evaluation>(store.getAllEvaluations(), Array.isArray(cloud?.evaluations) ? cloud.evaluations : [])
      .filter((evaluation) => !evaluation.isAdminOnly),
    meetings: mergeRecords<GuideMeeting>(store.getAllMeetings(), Array.isArray(cloud?.guideMeetings) ? cloud.guideMeetings : []),
  };
}

function facultyOfTeam(team: Team): string {
  return (team.guideId || team.guideEmail || team.guideName || '').trim();
}

/** Every faculty member with an email address, in a stable order. */
async function buildFacultyObligations(): Promise<{ all: FacultyObligations[] }> {
  const { evaluations, meetings } = await loadLiveCollections();
  const teams = store.getAllTeams().filter((team) => (team.semester || 5) === 5);
  const faculty = store
    .getAllProfiles()
    .filter((profile: UserProfile) => profile.role === 'faculty' && (profile.email || '').includes('@'))
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''));

  const all = faculty.map((profile) => {
    const ownTeams = teams.filter((team) => {
      const key = facultyOfTeam(team);
      return (
        key === profile.id ||
        (profile.email && key.toLowerCase() === profile.email.toLowerCase()) ||
        (profile.name && (team.guideName || '').toLowerCase() === profile.name.toLowerCase())
      );
    });

    let pendingReview1 = 0;
    let pendingReview2 = 0;
    let review1Students = 0;
    let review2Students = 0;

    ownTeams.forEach((team) => {
      (team.members || []).forEach((member) => {
        const forStudent = evaluations.filter((evaluation) => evaluation.teamId === team.id && evaluation.studentId === member.id);
        review1Students += 1;
        review2Students += 1;
        if (!forStudent.some((evaluation) => matchesReview(evaluation, 1) && isGraded(evaluation))) pendingReview1 += 1;
        if (!forStudent.some((evaluation) => matchesReview(evaluation, 2) && isGraded(evaluation))) pendingReview2 += 1;
      });
    });

    const ownMeetings = meetings
      .filter((meeting) => ownTeams.some((team) => team.id === meeting.teamId))
      .filter((meeting) => (meeting.title || '').includes(GUIDE_MEETING_TITLE) || Boolean(meeting.teamId))
      .map((meeting) => ({
        teamNumber: meeting.teamNumber || '',
        date: meeting.meetingDate,
        status: meeting.status,
      }));

    return {
      facultyId: profile.id,
      name: profile.name,
      email: (profile.email || '').toLowerCase(),
      teams: ownTeams.map((team) => ({ teamNumber: team.teamNumber, section: team.section })),
      pendingReview1,
      pendingReview2,
      review1Students,
      review2Students,
      meetings: ownMeetings,
      meetingsPending: ownMeetings.filter((meeting) => meeting.status !== 'completed').length,
    };
  });

  return { all };
}

export interface FacultyReminderResult {
  total: number;
  processed: number;
  remaining: number;
  facultyNotified: number;
  facultyWithPendingMarks: number;
  facultyWithoutGroups: number;
  failures: number;
  dryRun: boolean;
}

function meetingLine(meeting: { teamNumber: string; date: string; status: string }): string {
  const when = new Date(meeting.date);
  const label = Number.isNaN(when.getTime())
    ? meeting.date
    : when.toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Kolkata',
      });
  return `Group ${meeting.teamNumber}: ${label}${meeting.status === 'completed' ? ' (completed)' : ' (scheduled)'}`;
}

export async function notifyFacultyClosingWeek(
  origin: string,
  options: { offset?: number; limit?: number; dryRun?: boolean } = {}
): Promise<FacultyReminderResult> {
  const dryRun = options.dryRun === true;
  const offset = Math.max(0, options.offset || 0);
  const limit = Math.max(1, Math.min(25, options.limit || 20));

  const { all } = await buildFacultyObligations();
  const slice = all.slice(offset, offset + limit);
  const remaining = Math.max(0, all.length - (offset + slice.length));

  const demoDue = formatDueDate(FINAL_DEMO_DEADLINE);
  const paperDue = formatDueDate(FINAL_RESEARCH_PAPER_DEADLINE);
  const evaluationsUrl = `${origin}/faculty/evaluations`;
  const meetingsUrl = `${origin}/faculty/meetings`;

  let facultyWithPendingMarks = 0;
  let facultyWithoutGroups = 0;
  const tasks: (() => Promise<{ success: boolean }>)[] = [];

  slice.forEach((faculty) => {
    const hasPendingMarks = faculty.pendingReview1 > 0 || faculty.pendingReview2 > 0;
    if (hasPendingMarks) facultyWithPendingMarks += 1;
    if (faculty.teams.length === 0) facultyWithoutGroups += 1;

    const groupList = faculty.teams.length
      ? faculty.teams.map((team) => `Section ${team.section} — Group ${team.teamNumber}`).join(', ')
      : 'No 5th semester group is currently mapped to your account';

    const paragraphs: string[] = [
      `<strong>Final Project Demo (mandatory, on or before ${demoDue}).</strong> The demo of every project group must be conducted before <strong>12 December 2026, 5:00 PM</strong>. Every student is awarded <strong>15 marks individually</strong> against the Demo Review 3 column of the BCS506 evaluation sheet, so marks are to be recorded student-wise, not group-wise.`,
      `<strong>Final Research Paper (${paperDue}, 20 marks per student).</strong> The final paper carries <strong>20 marks per student</strong> against the Research Paper column of the same sheet and must be evaluated after the paper is submitted.`,
      `<strong>Guide meetings (8–11 December 2026).</strong> A guide meeting has been assigned to every project group with its own faculty guide within this window. Every group must complete its meeting before the demo, and the meeting must be marked completed on the portal after it is held.`,
    ];

    paragraphs.push(
      hasPendingMarks
        ? `<strong>Review 1 and Review 2 marks — due today, ${new Date().toLocaleDateString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            timeZone: 'Asia/Kolkata',
          })}, before 5:00 PM.</strong> Our records show Review 1 marks pending for <strong>${faculty.pendingReview1}</strong> student(s) and Review 2 marks pending for <strong>${faculty.pendingReview2}</strong> student(s) across the groups assigned to you. Kindly enter those individual marks today, as the Phase I sheet cannot be consolidated until every guide's column is complete.`
        : 'Your Review 1 and Review 2 marks are complete on the portal. Kindly verify them once and keep the remaining entries up to date as the demo and paper evaluations are finished.'
    );

    if (faculty.meetings.length > 0) {
      paragraphs.push(
        `Your scheduled guide meeting(s):<br>${faculty.meetings.map((meeting) => `&bull; ${meetingLine(meeting)}`).join('<br>')}`
      );
    }

    if (dryRun) return;

    tasks.push(() =>
      sendPblNotificationEmail({
        to: faculty.email,
        greetingName: faculty.name,
        subject: 'Action required: PBL review marks, Final Project Demo (12 Dec) and Research Paper (16 Dec)',
        heading: 'Closing-week actions for the project groups assigned to you',
        intro:
          'This is a formal communication from the Department of Computer Science and Engineering regarding the closing week of the 5th Semester Industrial PBL (BCS506). Kindly complete the following academic actions for the groups assigned to you.',
        details: [
          { label: 'Faculty', value: faculty.name },
          { label: 'Assigned groups', value: String(faculty.teams.length) },
          ...(faculty.teams.length ? [{ label: 'Groups', value: groupList }] : []),
          { label: 'Review 1 marks pending', value: `${faculty.pendingReview1} of ${faculty.review1Students} student(s)` },
          { label: 'Review 2 marks pending', value: `${faculty.pendingReview2} of ${faculty.review2Students} student(s)` },
          { label: 'Final Project Demo', value: `${demoDue} — 15 marks per student (individual)` },
          { label: 'Final Research Paper', value: `${paperDue} — 20 marks per student (individual)` },
          {
            label: 'Guide meetings',
            value: faculty.meetings.length
              ? `${faculty.meetings.length} group(s), 08–11 Dec 2026`
              : 'No group scheduled on your account',
          },
        ],
        paragraphs,
        ctaLabel: 'Open Evaluations',
        ctaUrl: evaluationsUrl,
        closing: `Kindly complete the pending marks and the guide meetings today. For the meeting schedule and attendance, use ${meetingsUrl}.`,
        footnote:
          'This is an automated academic notification from the DSATM Industrial PBL Portal. For clarifications, contact the PBL coordinator.',
      })
    );
  });

  let facultyNotified = 0;
  let failures = 0;
  if (!dryRun && tasks.length > 0) {
    const results = await runInBatches(tasks, 5);
    results.forEach((result) => {
      if (result.success) facultyNotified += 1;
      else failures += 1;
    });
  }

  return {
    total: all.length,
    processed: slice.length,
    remaining,
    facultyNotified: dryRun ? slice.length : facultyNotified,
    facultyWithPendingMarks,
    facultyWithoutGroups,
    failures,
    dryRun,
  };
}
