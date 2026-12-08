import { NextResponse } from 'next/server';
import { store } from '@/lib/data/store';
import { getAppOrigin } from '@/lib/utils/mailer';
import { notifyPendingSubmissions, pendingSubmissionMilestones } from '@/lib/notifications/submission-reminders';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const LAST_SEND = new Map<string, number>();
const COOLDOWN_MS = 90 * 1000;

function isPrivileged(userId?: string, role?: string): boolean {
  if (!userId || !role) return false;
  if (role !== 'admin' && role !== 'faculty') return false;
  const profile = store.getAllProfiles().find((p) => p.id === userId);
  return Boolean(profile && profile.role === role);
}

export async function GET() {
  try {
    const milestones = pendingSubmissionMilestones();
    return NextResponse.json({
      milestones: milestones.map((milestone) => ({
        id: milestone.id,
        title: milestone.title,
        dueLabel: milestone.dueLabel,
        maxMarks: milestone.maxMarks,
        passed: milestone.passed,
      })),
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'Could not build the reminder preview.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    if (!isPrivileged(body.userId, body.role)) {
      return NextResponse.json({ error: 'Not authorised to send submission reminders.' }, { status: 403 });
    }

    const dryRun = body.dryRun === true;
    const deadlineIds = Array.isArray(body.deadlineIds)
      ? body.deadlineIds.filter((id: unknown): id is string => typeof id === 'string')
      : [];
    // One section per call keeps a full cohort inside the function's time limit.
    const section = typeof body.section === 'string' ? body.section.trim().toUpperCase() : '';

    if (!dryRun) {
      const key = `${section || 'ALL'}|${deadlineIds.length ? deadlineIds.join(',') : 'all-submissions'}`;
      const last = LAST_SEND.get(key) || 0;
      if (Date.now() - last < COOLDOWN_MS) {
        return NextResponse.json(
          {
            error:
              'Submission reminders were sent moments ago. Please wait a couple of minutes before sending again.',
          },
          { status: 429 }
        );
      }
      LAST_SEND.set(key, Date.now());
    }

    // Links must always point at the public portal, even when the campaign is
    // triggered from a local preview server.
    const requestedOrigin = typeof body.origin === 'string' ? body.origin.replace(/\/$/, '') : '';
    const origin = /^https:\/\/[^\s]+$/i.test(requestedOrigin) ? requestedOrigin : getAppOrigin(request);

    const result = await notifyPendingSubmissions(origin, { deadlineIds, section, dryRun });
    return NextResponse.json({ success: true, ...result });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'Failed to send submission reminders.' }, { status: 500 });
  }
}
