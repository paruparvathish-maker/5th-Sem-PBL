import { NextResponse } from 'next/server';
import {
  fetchCloudCredentials,
  fetchCloudDynamicStore,
  saveCloudDynamicStore,
  saveCloudCredentials,
  fetchCloudSubmissions,
  saveCloudSubmissionsBatch,
  mergeTeamRecords,
  fetchSubmissionReset,
  isSubmissionCleared,
  stripInlineSubmissionFile,
  stripInlineTeamProof
} from '@/lib/data/cloud-sync';
import { store } from '@/lib/data/store';
import { normalizeEvaluationLock } from '@/lib/data/eval-lock';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { gunzipSync, gzipSync } from 'zlib';

/**
 * Short-lived per-instance snapshot cache.
 *
 * Building the snapshot (reading the seed file, reading the shared database,
 * merging, JSON.stringify, hashing and gzip) costs a large amount of Active CPU
 * on every page load. The finished bytes are kept for a few seconds so repeated
 * loads on the same instance reuse them. Any write on this instance clears it.
 */
interface SnapshotCacheEntry {
  body: string;
  etag: string;
  gzip: Uint8Array | null;
  expiresAt: number;
}

const SNAPSHOT_TTL_MS = 10_000;
const snapshotGlobal = globalThis as unknown as { __pblSnapshotCache?: SnapshotCacheEntry | null };

function readSnapshotCache(): SnapshotCacheEntry | null {
  const entry = snapshotGlobal.__pblSnapshotCache;
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    snapshotGlobal.__pblSnapshotCache = null;
    return null;
  }
  return entry;
}

function clearSnapshotCache() {
  snapshotGlobal.__pblSnapshotCache = null;
}

/** Sends a prepared snapshot, with 304 support and a cached gzip body. */
function sendSnapshot(request: Request, entry: SnapshotCacheEntry) {
  const headers: Record<string, string> = {
    ETag: entry.etag,
    'Cache-Control': 'private, no-cache',
    'Content-Type': 'application/json',
    Vary: 'Accept-Encoding',
    'X-Robots-Tag': 'noindex',
  };
  const ifNoneMatch = request.headers.get('if-none-match') || '';
  if (ifNoneMatch.split(',').map((t) => t.trim()).includes(entry.etag)) {
    return new Response(null, { status: 304, headers });
  }

  // The snapshot is ~0.5 MB of JSON; compressing it in the function cuts the
  // bytes Vercel has to deliver on every page load by roughly 90%. Level 1 is
  // several times cheaper in CPU than the default level and is cached after
  // the first request.
  if ((request.headers.get('accept-encoding') || '').includes('gzip')) {
    if (!entry.gzip) {
      entry.gzip = gzipSync(Buffer.from(entry.body, 'utf8'), { level: 1 });
    }
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = String(entry.gzip.length);
    return new Response(entry.gzip as unknown as BodyInit, { status: 200, headers });
  }

  return new Response(entry.body, { status: 200, headers });
}

/**
 * Sends the snapshot with an ETag. Browsers revalidate with If-None-Match, and an
 * unchanged snapshot is answered with an empty 304 instead of the full body, so
 * repeated page loads cost almost no Fast Origin Transfer.
 */
function snapshotResponse(request: Request, data: any) {
  const body = JSON.stringify(data);
  const etag = `W/"${createHash('sha1').update(body).digest('base64url')}"`;
  const entry: SnapshotCacheEntry = {
    body,
    etag,
    gzip: null,
    expiresAt: Date.now() + SNAPSHOT_TTL_MS,
  };
  snapshotGlobal.__pblSnapshotCache = entry;
  return sendSnapshot(request, entry);
}

/** Audit logs have their own endpoint, so the page snapshot never carries them. */
function withoutAuditLogs(data: any) {
  if (data && typeof data === 'object') delete data.auditLogs;
  return data;
}

/** Documents and proofs are fetched on demand; the snapshot carries references only. */
function slimSnapshot(data: any) {
  if (Array.isArray(data?.submissions)) {
    data.submissions = data.submissions.map((s: any) => stripInlineSubmissionFile(s));
  }
  if (Array.isArray(data?.teams)) {
    data.teams = data.teams.map((t: any) => stripInlineTeamProof(t));
  }
  return data;
}

export const dynamic = 'force-dynamic';

const FASTAPI_URL = (process.env.FASTAPI_ENABLED === 'true' && process.env.NEXT_PUBLIC_FASTAPI_URL && !process.env.NEXT_PUBLIC_FASTAPI_URL.includes('backend-beta-kohl-9pcedk6q96.vercel.app'))
  ? process.env.NEXT_PUBLIC_FASTAPI_URL
  : '';
const BACKEND_DATA_PATH = path.join(process.cwd(), 'backend', 'data.json');
const TMP_DATA_PATH = '/tmp/pbl_backend_data.json';

export async function GET(request: Request) {
  try {
    // 0. A snapshot built a moment ago on this instance is reused as-is.
    // `?fresh=1` (sent after a write or a manual refresh) always rebuilds it.
    const bypassCache = new URL(request.url).searchParams.get('fresh') === '1';
    const cached = bypassCache ? null : readSnapshotCache();
    if (cached) return sendSnapshot(request, cached);

    // 1. Optional Prisma-backed read (only when the schema has been deployed there)
    if (process.env.PBL_USE_PRISMA === 'true' && (process.env.TURSO_DATABASE_URL || process.env.DATABASE_URL)) {
      try {
        const { prisma } = await import('@/lib/prisma/client');
        const { seedPrismaDatabase } = await import('@/lib/prisma/seed');
        await seedPrismaDatabase().catch(() => {});

        const [profiles, teams, deadlines, submissions, evaluations, guideMeetings, notifications, auditLogs] = await Promise.all([
          prisma.userProfile.findMany(),
          prisma.team.findMany({
            include: {
              members: {
                include: {
                  user: true,
                },
              },
            },
          }),
          prisma.deadline.findMany(),
          prisma.submission.findMany(),
          prisma.evaluation.findMany(),
          prisma.guideMeeting.findMany(),
          prisma.notification.findMany(),
          prisma.auditLog.findMany(),
        ]);

        const formattedTeams = teams.map((t) => ({
          ...t,
          members: t.members.map((m) => m.user),
        }));

        return snapshotResponse(request, slimSnapshot({
          profiles,
          teams: formattedTeams,
          deadlines,
          submissions,
          evaluations,
          guideMeetings,
          notifications,
        }));
      } catch (prismaErr) {
        console.warn('Prisma query failed, falling back to JSON data:', prismaErr);
      }
    }

    // 2. Try fetching from FastAPI backend if available
    if (FASTAPI_URL) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 1500);
        const fastRes = await fetch(`${FASTAPI_URL}/api/db`, { cache: 'no-store', signal: controller.signal });
        clearTimeout(timeoutId);
        if (fastRes.ok) {
          const data = await fastRes.json();
          return snapshotResponse(request, withoutAuditLogs(slimSnapshot(data)));
        }
      } catch {
        // FastAPI offline
      }
    }

    // 3. Read base data from local backend/data.json; fallback to /tmp or in-memory store
    let baseData: any = null;
    if (fs.existsSync(BACKEND_DATA_PATH)) {
      try {
        const raw = fs.readFileSync(BACKEND_DATA_PATH, 'utf8');
        baseData = JSON.parse(raw);
      } catch {}
    }
    if ((!baseData || !baseData.profiles?.length) && fs.existsSync(TMP_DATA_PATH)) {
      try {
        const raw = fs.readFileSync(TMP_DATA_PATH, 'utf8');
        const tmpData = JSON.parse(raw);
        if (!baseData) baseData = tmpData;
        else if (Array.isArray(tmpData.profiles)) {
          const profMap = new Map((baseData.profiles || []).map((p: any) => [p.id, p]));
          tmpData.profiles.forEach((p: any) => profMap.set(p.id, { ...(profMap.get(p.id) || {}), ...p }));
          baseData.profiles = Array.from(profMap.values());
        }
      } catch {}
    }

    // Always fallback to in-memory store so serverless lambdas on Vercel NEVER return 404
    if (!baseData) {
      baseData = {
        profiles: store.getAllProfiles(),
        teams: store.getAllTeams(),
        deadlines: store.getAllDeadlines(),
        submissions: [],
        evaluations: [],
        guideMeetings: [],
        notifications: [],
        auditLogs: []
      };
    }

    // 4. Merge serverless cloud KV credentials, submissions & dynamic records (ensures all devices see the latest state)
    try {
      const [cloudCreds, cloudDynamic, cloudSubmissions] = await Promise.all([
        fetchCloudCredentials(),
        fetchCloudDynamicStore(),
        fetchCloudSubmissions()
      ]);

      // 4a. Passwords & Login state
      if (cloudCreds && typeof cloudCreds === 'object' && Array.isArray(baseData.profiles)) {
        baseData.profiles.forEach((p: any) => {
          const uLower = (p.id || '').toLowerCase();
          const usnLower = (p.usn || '').toLowerCase();
          const emailLower = (p.email || '').toLowerCase();
          const phoneClean = p.phone || '';

          const record = cloudCreds[p.id] ||
            cloudCreds[uLower] ||
            (usnLower && cloudCreds[usnLower]) ||
            (emailLower && cloudCreds[emailLower]) ||
            (phoneClean && cloudCreds[phoneClean]);

          const roleConflict = Boolean(record?.role && p.role && record.role !== p.role);
          if (record && record.password && !roleConflict) {
            p.password = record.password;
            p.isFirstLogin = record.isFirstLogin ?? false;
            p.passwordUpdatedAt = record.passwordUpdatedAt || record.updatedAt || p.passwordUpdatedAt;
          }
        });
      }

      // 4b. Submissions (ensures mobile phones immediately reflect submissions created on laptops)
      if (Array.isArray(cloudSubmissions) && cloudSubmissions.length > 0) {
        const subMap = new Map<string, any>((baseData.submissions || []).map((s: any) => [s.id, s]));
        cloudSubmissions.forEach((s: any) => {
          if (s && s.id) {
            const existing = subMap.get(s.id) || {};
            subMap.set(s.id, { ...existing, ...s });
          }
        });
        baseData.submissions = Array.from(subMap.values());
      }

      // 4c. Dynamic Store (Evaluations & Guide Meetings)
      if (cloudDynamic && typeof cloudDynamic === 'object') {
        if (Array.isArray(cloudDynamic.evaluations) && cloudDynamic.evaluations.length > 0) {
          const evalMap = new Map<string, any>(
            (baseData.evaluations || []).map((e: any) => [e.id, normalizeEvaluationLock(e)])
          );
          cloudDynamic.evaluations.forEach((raw: any) => {
            if (!raw || !raw.id) return;
            const e = normalizeEvaluationLock(raw);
            const existing = evalMap.get(e.id) || {};
            // Locked marks are final: a stale copy must never overwrite them.
            // Only an unlock recorded after that lock (administrator action)
            // replaces the locked copy, and a stale locked copy from a browser
            // cannot re-lock marks that were unlocked later.
            const existingLockedAt = existing.lockedAt ? Date.parse(existing.lockedAt) : 0;
            const incomingUnlockedAt = e.unlockedAt ? Date.parse(e.unlockedAt) : 0;
            if (existing.isLocked && !(incomingUnlockedAt > existingLockedAt)) return;
            const existingUnlockedAt = existing.unlockedAt ? Date.parse(existing.unlockedAt) : 0;
            if (e.isLocked && existingUnlockedAt > 0 && existingUnlockedAt >= (e.lockedAt ? Date.parse(e.lockedAt) : 0)) return;
            evalMap.set(e.id, { ...existing, ...e });
          });
          baseData.evaluations = Array.from(evalMap.values());
        }
        if (Array.isArray(cloudDynamic.guideMeetings) && cloudDynamic.guideMeetings.length > 0) {
          const meetMap = new Map<string, any>((baseData.guideMeetings || []).map((m: any) => [m.id, m]));
          cloudDynamic.guideMeetings.forEach((m: any) => meetMap.set(m.id, { ...(meetMap.get(m.id) || {}), ...m }));
          baseData.guideMeetings = Array.from(meetMap.values());
        }
        if (Array.isArray(cloudDynamic.teams) && cloudDynamic.teams.length > 0) {
          const tMap = new Map<string, any>((baseData.teams || []).map((t: any) => [t.id, t]));
          cloudDynamic.teams.forEach((t: any) => {
            if (t && t.id) {
              // Timestamp-aware merge so a stale cloud copy can never erase a newer
              // paper status, proof document or project edit from another device.
              tMap.set(t.id, mergeTeamRecords(tMap.get(t.id), t));
            }
          });
          baseData.teams = Array.from(tMap.values());
        }

        if (Array.isArray(cloudDynamic.auditLogs) && cloudDynamic.auditLogs.length > 0) {
          const aMap = new Map<string, any>((baseData.auditLogs || []).map((a: any) => [a.id, a]));
          cloudDynamic.auditLogs.forEach((a: any) => {
            if (a && a.id) {
              aMap.set(a.id, { ...(aMap.get(a.id) || {}), ...a });
            }
          });
          baseData.auditLogs = Array.from(aMap.values()).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        }
      }
    } catch (kvErr) {
      console.warn('Cloud KV merge warning:', kvErr);
    }

    // 5. A deliberate wipe of a deadline's documents wins over any cached copy.
    const submissionReset = await fetchSubmissionReset().catch(() => null);
    if (submissionReset) {
      baseData.submissions = (baseData.submissions || []).filter(
        (s: any) => !isSubmissionCleared(s, submissionReset)
      );
      baseData.submissionsResetAt = submissionReset.clearedAt;
      baseData.submissionsResetDeadlineId = submissionReset.deadlineId;
    }

    return snapshotResponse(request, withoutAuditLogs(slimSnapshot(baseData)));
  } catch (err: any) {
    console.error('Database query error:', err);
    return NextResponse.json({ error: 'Database query failed', message: err?.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    // The browser gzips the snapshot when it can (CompressionStream); a plain
    // JSON body from an older client is accepted too.
    const raw = Buffer.from(await request.arrayBuffer());
    const encoding = request.headers.get('content-encoding') || '';
    const text = encoding.includes('gzip') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
    const payload = JSON.parse(text);

    // 1. Forward to FastAPI backend if available and configured
    if (FASTAPI_URL) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 1500);
        await fetch(`${FASTAPI_URL}/api/db`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        clearTimeout(timeoutId);
      } catch {
        // FastAPI offline
      }
    }

    // 2. Persist to local backend/data.json or /tmp fallback with intelligent non-destructive merge
    let currentData: any = {};
    if (fs.existsSync(BACKEND_DATA_PATH)) {
      try { currentData = JSON.parse(fs.readFileSync(BACKEND_DATA_PATH, 'utf8')); } catch {}
    }
    if ((!currentData.profiles || currentData.profiles.length === 0) && fs.existsSync(TMP_DATA_PATH)) {
      try { currentData = JSON.parse(fs.readFileSync(TMP_DATA_PATH, 'utf8')); } catch {}
    }

    // Non-destructive ID-based merging to safely handle 500+ concurrent users

    // 1. Submissions: Merge by ID, preserving existing submissions from all teams
    //    (except the ones a deliberate reset already deleted)
    const submissionReset = await fetchSubmissionReset().catch(() => null);
    const subMap = new Map<string, any>(
      (currentData.submissions || [])
        .filter((s: any) => !isSubmissionCleared(s, submissionReset))
        .map((s: any) => [s.id, s])
    );
    if (payload.submissions && Array.isArray(payload.submissions)) {
      payload.submissions.forEach((s: any) => {
        if (s && s.id && !isSubmissionCleared(s, submissionReset)) {
          const existing = subMap.get(s.id);
          subMap.set(s.id, { ...existing, ...s });
        }
      });
    }

    // 2. Evaluations: Merge by ID
    const evalMap = new Map<string, any>(
      (currentData.evaluations || []).map((e: any) => [e.id, normalizeEvaluationLock(e)])
    );
    if (payload.evaluations && Array.isArray(payload.evaluations)) {
      payload.evaluations.forEach((raw: any) => {
        if (!raw || !raw.id) return;
        const e = normalizeEvaluationLock(raw);
        const existing = evalMap.get(e.id);
        // Locked marks are final: ignore any later change, except an unlock
        // recorded after the lock (administrator action). A stale browser copy
        // that still says "locked" cannot re-lock marks unlocked later.
        const existingLockedAt = existing?.lockedAt ? Date.parse(existing.lockedAt) : 0;
        const incomingUnlockedAt = e.unlockedAt ? Date.parse(e.unlockedAt) : 0;
        if (existing?.isLocked && !(incomingUnlockedAt > existingLockedAt)) return;
        const existingUnlockedAt = existing?.unlockedAt ? Date.parse(existing.unlockedAt) : 0;
        if (e.isLocked && existingUnlockedAt > 0 && existingUnlockedAt >= (e.lockedAt ? Date.parse(e.lockedAt) : 0)) return;
        evalMap.set(e.id, { ...existing, ...e });
      });
    }

    // 3. Guide Meetings: Merge by ID
    const meetingMap = new Map<string, any>((currentData.guideMeetings || []).map((m: any) => [m.id, m]));
    if (payload.guideMeetings && Array.isArray(payload.guideMeetings)) {
      payload.guideMeetings.forEach((m: any) => {
        if (m && m.id) {
          const existing = meetingMap.get(m.id);
          meetingMap.set(m.id, { ...existing, ...m });
        }
      });
    }

    // 4. Profiles: Merge by ID, protecting custom passwords from stale overwrite
    const profMap = new Map<string, any>((currentData.profiles || []).map((p: any) => [p.id, p]));
    if (payload.profiles && Array.isArray(payload.profiles)) {
      payload.profiles.forEach((p: any) => {
        if (p && p.id) {
          // Strict institutional guard: Mrs. Megha D email is megha-cse@dsatm.edu.in
          if (p.id === 'fac-18' || p.email === 'shreyajayanth27@gmail.com' || (p.name && p.name.toLowerCase().includes('megha d'))) {
            p.email = 'megha-cse@dsatm.edu.in';
          }

          // Strict guard: the main administrator is one identity, reachable only by
          // paruparvathish@gmail.com. Faculty records that share the same person must
          // keep their own profile id instead of overwriting the admin account.
          if (p.id === '180881' && p.role !== 'admin' && (p.email || '').toLowerCase() !== 'paruparvathish@gmail.com') {
            const samePerson = (currentData.profiles || []).find(
              (x: any) => x.id !== '180881' && (x.email || '').toLowerCase() === (p.email || '').toLowerCase()
            );
            if (!samePerson) return;
            p.id = samePerson.id;
          }
          if (p.id === '180881') {
            p.role = 'admin';
            p.email = 'paruparvathish@gmail.com';
            p.isActivated = true;
            p.isFirstLogin = false;
          }

          // Strict institutional guard: Vice Principal & HOD Dr. C Nandini email is hodcse@dsatm.edu.in with admin role
          if (p.id === 'admin-hod' || p.email === 'hod.cse@dsatm.edu.in' || p.email === 'hodcse@dsatm.edu.in' || (p.role === 'admin' && p.email === 'vp@dsatm.edu.in')) {
            p.id = 'admin-hod';
            p.role = 'admin';
            p.email = 'hodcse@dsatm.edu.in';
            p.name = 'Dr. C Nandini (Vice Principal & HOD)';
            p.isActivated = true;
            p.isFirstLogin = false;
            if (!p.password) p.password = 'HOD@CSE#2026';
          }

          const existing = profMap.get(p.id);
          if (!existing) {
            profMap.set(p.id, p);
          } else {
            const hasCustomPass = !existing.isFirstLogin && !!existing.password;
            const incomingHasCustomPass = !p.isFirstLogin && !!p.password;
            const finalPass = incomingHasCustomPass ? p.password : (hasCustomPass ? existing.password : (p.password || existing.password));
            const finalIsFirstLogin = (hasCustomPass || incomingHasCustomPass) ? false : (p.isFirstLogin !== undefined ? p.isFirstLogin : existing.isFirstLogin);
            profMap.set(p.id, {
              ...existing,
              ...p,
              name: (p.id === 'admin-hod' || p.email === 'vp@dsatm.edu.in') ? 'Dr. C Nandini (Vice Principal & HOD)' : (p.name || existing.name),
              email: (p.id === 'fac-18' || (p.name && p.name.toLowerCase().includes('megha d')))
                ? 'megha-cse@dsatm.edu.in'
                : (p.id === 'admin-hod' || p.email === 'hod.cse@dsatm.edu.in' || p.email === 'hodcse@dsatm.edu.in' || p.email === 'vp@dsatm.edu.in')
                ? 'hodcse@dsatm.edu.in'
                : (p.email || existing.email),
              password: finalPass,
              isFirstLogin: finalIsFirstLogin,
              phone: p.phone || existing.phone,
              passwordUpdatedAt: p.passwordUpdatedAt || existing.passwordUpdatedAt,
            });

            // If a profile had its custom password updated, sync to serverless cloud KV
            if (incomingHasCustomPass) {
              const aliases = [p.id, p.usn, p.email, p.phone].filter(Boolean);
              saveCloudCredentials(p.id, { password: p.password, isFirstLogin: false, passwordUpdatedAt: p.passwordUpdatedAt }, aliases).catch(() => {});
            }
          }
        }
      });
    }

    // 5. Teams: Merge by ID, protecting research paper proofs
    const teamMap = new Map<string, any>((currentData.teams || []).map((t: any) => [t.id, t]));
    if (payload.teams && Array.isArray(payload.teams)) {
      payload.teams.forEach((t: any) => {
        if (t && t.id) {
          // Strict institutional guard: Mrs. Megha D guide email is megha-cse@dsatm.edu.in
          if (t.guideEmail === 'shreyajayanth27@gmail.com' || (t.guideName && t.guideName.toLowerCase().includes('megha d'))) {
            t.guideEmail = 'megha-cse@dsatm.edu.in';
          }

          // Strict institutional guard: Dr. C Nandini guide email is hodcse@dsatm.edu.in
          if (['vp@dsatm.edu.in', 'hod.cse@dsatm.edu.in', 'hodcse@dsatm.edu.in'].includes((t.guideEmail || '').toLowerCase()) || (t.guideName && t.guideName.toLowerCase().includes('nandini'))) {
            t.guideEmail = 'hodcse@dsatm.edu.in';
            t.guideId = 'admin-hod';
          }

          const existing = teamMap.get(t.id);
          if (!existing) {
            teamMap.set(t.id, t);
          } else {
            // Timestamp-aware merge: a status-only update (no new file) still wins
            // when it is newer, and an older record can never erase a proof.
            teamMap.set(t.id, mergeTeamRecords(existing, t));
          }
        }
      });
    }

    // 6. Deadlines
    const deadlineMap = new Map<string, any>((currentData.deadlines || []).map((d: any) => [d.id, d]));
    if (payload.deadlines && Array.isArray(payload.deadlines)) {
      payload.deadlines.forEach((d: any) => {
        if (d && d.id) {
          const existing = deadlineMap.get(d.id);
          deadlineMap.set(d.id, { ...existing, ...d });
        }
      });
    }

    // 7. Notifications
    const notifMap = new Map<string, any>((currentData.notifications || []).map((n: any) => [n.id, n]));
    if (payload.notifications && Array.isArray(payload.notifications)) {
      payload.notifications.forEach((n: any) => {
        if (n && n.id) {
          const existing = notifMap.get(n.id);
          notifMap.set(n.id, { ...existing, ...n });
        }
      });
    }

    // 8. Audit Logs
    const auditMap = new Map<string, any>((currentData.auditLogs || []).map((a: any) => [a.id, a]));
    if (payload.auditLogs && Array.isArray(payload.auditLogs)) {
      payload.auditLogs.forEach((a: any) => {
        if (a && a.id) {
          const existing = auditMap.get(a.id);
          auditMap.set(a.id, { ...existing, ...a });
        }
      });
    }

    const merged = {
      profiles: Array.from(profMap.values()),
      teams: Array.from(teamMap.values()),
      deadlines: Array.from(deadlineMap.values()),
      submissions: Array.from(subMap.values()),
      evaluations: Array.from(evalMap.values()),
      guideMeetings: Array.from(meetingMap.values()),
      notifications: Array.from(notifMap.values()),
      auditLogs: Array.from(auditMap.values()),
    };

    // Local disk persistence only makes sense outside Vercel. On Vercel the
    // project folder is read-only and /tmp is per-instance, so writing the whole
    // dataset there only wastes CPU; the shared database is the source of truth.
    if (!process.env.VERCEL) {
      try {
        fs.writeFileSync(BACKEND_DATA_PATH, JSON.stringify(merged, null, 2), 'utf8');
      } catch {
        try {
          fs.writeFileSync(TMP_DATA_PATH, JSON.stringify(merged, null, 2), 'utf8');
        } catch {}
      }
    }

    // Persist only what this request changed to the shared store. Rewriting every
    // submission and the whole dynamic store on each save cost a lot of CPU and
    // is unnecessary: the shared store already holds the unchanged records and
    // merges by id.
    const cloudSaves: Promise<any>[] = [];

    const changedSubmissions = Array.isArray(payload.submissions)
      ? payload.submissions.filter((s: any) => s && s.id && !isSubmissionCleared(s, submissionReset))
      : [];
    if (changedSubmissions.length > 0) {
      cloudSaves.push(saveCloudSubmissionsBatch(changedSubmissions));
    }

    const dynamicChanges: any = {};
    if (Array.isArray(payload.teams)) {
      const changedTeams = payload.teams
        .filter((t: any) => t && t.id)
        .map((t: any) => {
          if (t.researchPaperProofPath && t.researchPaperProofPath.length > 5000) {
            const { researchPaperProofPath, ...rest } = t;
            return rest;
          }
          return t;
        });
      if (changedTeams.length > 0) dynamicChanges.teams = changedTeams.slice(0, 500);
    }
    if (Array.isArray(payload.evaluations) && payload.evaluations.length > 0) {
      dynamicChanges.evaluations = payload.evaluations.slice(0, 500);
    }
    if (Array.isArray(payload.guideMeetings) && payload.guideMeetings.length > 0) {
      dynamicChanges.guideMeetings = payload.guideMeetings.slice(0, 500);
    }
    if (Array.isArray(payload.auditLogs) && payload.auditLogs.length > 0) {
      dynamicChanges.auditLogs = payload.auditLogs.slice(0, 300);
    }
    if (Object.keys(dynamicChanges).length > 0) {
      cloudSaves.push(saveCloudDynamicStore(dynamicChanges));
    }

    await Promise.all(cloudSaves).catch((kvErr) => {
      console.warn('Cloud KV persist non-blocking warning:', kvErr);
    });

    clearSnapshotCache();

    return NextResponse.json({ success: true, message: 'Backend database synced successfully' });
  } catch (err: any) {
    return NextResponse.json({ error: 'Failed to sync database', message: err?.message }, { status: 500 });
  }
}
