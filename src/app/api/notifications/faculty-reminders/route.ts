import { NextResponse } from 'next/server';
import { store } from '@/lib/data/store';
import { getAppOrigin } from '@/lib/utils/mailer';
import { notifyFacultyClosingWeek } from '@/lib/notifications/faculty-reminders';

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
    const faculty = store
      .getAllProfiles()
      .filter((profile) => profile.role === 'faculty' && (profile.email || '').includes('@'));
    return NextResponse.json({ total: faculty.length });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'Could not read the faculty list.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    if (!isPrivileged(body.userId, body.role)) {
      return NextResponse.json({ error: 'Not authorised to send faculty reminders.' }, { status: 403 });
    }

    const dryRun = body.dryRun === true;
    const offset = Math.max(0, Number(body.offset) || 0);
    const limit = Math.max(1, Math.min(25, Number(body.limit) || 20));

    if (!dryRun) {
      const key = `faculty|${offset}`;
      const last = LAST_SEND.get(key) || 0;
      if (Date.now() - last < COOLDOWN_MS) {
        return NextResponse.json(
          { error: 'Faculty reminders were sent moments ago. Please wait a couple of minutes before sending again.' },
          { status: 429 }
        );
      }
      LAST_SEND.set(key, Date.now());
    }

    const requestedOrigin = typeof body.origin === 'string' ? body.origin.replace(/\/$/, '') : '';
    const origin = /^https:\/\/[^\s]+$/i.test(requestedOrigin) ? requestedOrigin : getAppOrigin(request);

    const result = await notifyFacultyClosingWeek(origin, { offset, limit, dryRun });
    return NextResponse.json({ success: true, ...result });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'Failed to send faculty reminders.' }, { status: 500 });
  }
}
