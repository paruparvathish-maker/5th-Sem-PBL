/**
 * Phase I closing milestones for 5th Semester PBL.
 *
 * These three entries are part of the academic calendar, so they must exist for
 * every section (A–F) without an administrator configuring them by hand:
 *
 *   • one guide meeting window for every project group, 08–11 December 2026
 *   • Final Project Demo, 12 December 2026, 5:00 PM — 15 marks per student
 *   • Final Research Paper, 20 December 2026, 11:59 PM — 20 marks per student (extended from 16 Dec)
 *
 * Titles are matched to the department sheet by `criterionForText`, so
 * "Final Project Demo" grades into the "Demo Review 3 (15)" column and
 * "Final Research Paper Submission" into the "Research Paper (20)" column.
 */

import { Deadline, GuideMeeting, SectionCode, Team } from '../types/pbl';

export const ALL_SECTIONS: SectionCode[] = ['A', 'B', 'C', 'D', 'E', 'F'];

export const FINAL_DEMO_DEADLINE: Deadline = {
  id: 'dl-final-demo',
  title: 'Final Project Demo',
  description:
    'Final demonstration of your PBL project before the faculty panel. Upload the demo presentation and supporting report as a single PDF. Marks are awarded individually to every student out of 15 (Demo Review 3 column of the BCS506 evaluation sheet).',
  deadlineType: 'submission',
  dueDate: '2026-12-12T17:00:00+05:30',
  applicableSections: ALL_SECTIONS,
  submissionRequired: true,
  status: 'open',
  createdBy: '180881',
  createdAt: '2026-12-08T00:00:00+05:30',
};

export const FINAL_RESEARCH_PAPER_DEADLINE: Deadline = {
  id: 'dl-final-research-paper',
  title: 'Final Research Paper Submission',
  description:
    'Final research paper of your project, in the department format, uploaded as a single PDF. Marks are awarded individually to every student out of 20 (Research Paper column of the BCS506 evaluation sheet).',
  deadlineType: 'submission',
  dueDate: '2026-12-20T23:59:00+05:30',
  applicableSections: ALL_SECTIONS,
  submissionRequired: true,
  status: 'open',
  createdBy: '180881',
  createdAt: '2026-12-08T00:00:00+05:30',
};

export const FINAL_GUIDE_MEETING_DEADLINE: Deadline = {
  id: 'dl-guide-meeting-final',
  title: 'Guide Meeting — Final Progress Review (08–11 Dec 2026)',
  description:
    'One guide meeting for every project group, held between 8 and 11 December 2026. All faculty guides and all students of Sections A–F attend the session scheduled with their own guide to close out the demo and research paper submissions.',
  deadlineType: 'meeting',
  dueDate: '2026-12-11T17:00:00+05:30',
  applicableSections: ALL_SECTIONS,
  submissionRequired: false,
  status: 'open',
  createdBy: '180881',
  createdAt: '2026-12-08T00:00:00+05:30',
};

export const REQUIRED_MILESTONES: Deadline[] = [
  FINAL_GUIDE_MEETING_DEADLINE,
  FINAL_DEMO_DEADLINE,
  FINAL_RESEARCH_PAPER_DEADLINE,
];

const normalizeTitle = (value?: string) => (value || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Appends any of the fixed milestones that the store does not carry yet. */
export function withRequiredMilestones(deadlines: Deadline[]): Deadline[] {
  const result = [...deadlines];
  REQUIRED_MILESTONES.forEach((milestone) => {
    const exists = result.some(
      (d) => d.id === milestone.id || normalizeTitle(d.title) === normalizeTitle(milestone.title)
    );
    if (!exists) result.push({ ...milestone, applicableSections: [...ALL_SECTIONS] });
  });
  return result;
}

export const GUIDE_MEETING_TITLE = 'Final Guide Meeting — Demo & Paper Readiness';
export const GUIDE_MEETING_CREATED_AT = '2026-12-08T00:00:00+05:30';
const GUIDE_MEETING_WINDOW_START_DAY = 8;
const GUIDE_MEETING_DAYS = 4; // 8, 9, 10, 11 December 2026
const GUIDE_MEETING_LOCATION = "CSE Department — Respective Guide's Cabin";
export const GUIDE_MEETING_AGENDA =
  'Final review of the project demo, the research paper draft and submission readiness ahead of the Final Project Demo (12 Dec, 5:00 PM) and Final Research Paper (16 Dec, 5:00 PM) deadlines.';

export function finalGuideMeetingId(teamId: string): string {
  return `gm-final-guide-${teamId}`;
}

/** One meeting per project group, spread over the 8–11 December window. */
export function buildFinalGuideMeeting(team: Team, index: number): GuideMeeting {
  const day = GUIDE_MEETING_WINDOW_START_DAY + (index % GUIDE_MEETING_DAYS);
  return {
    id: finalGuideMeetingId(team.id),
    title: GUIDE_MEETING_TITLE,
    facultyId: team.guideId,
    facultyName: team.guideName,
    teamId: team.id,
    teamNumber: team.teamNumber,
    projectTitle: team.projectTitle,
    meetingDate: `2026-12-${String(day).padStart(2, '0')}T10:00:00+05:30`,
    location: GUIDE_MEETING_LOCATION,
    agenda: GUIDE_MEETING_AGENDA,
    status: 'scheduled',
    createdAt: GUIDE_MEETING_CREATED_AT,
  };
}
