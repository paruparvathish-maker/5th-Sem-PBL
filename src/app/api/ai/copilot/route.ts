import { NextRequest, NextResponse } from 'next/server';
import { COPILOT_SYSTEM_INSTRUCTION, buildCopilotPrompt, findCopilotMode } from '@/lib/ai/copilot';
import { GeminiError, geminiModel, generateWithGemini, isGeminiConfigured } from '@/lib/ai/gemini';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// A full report review can take 12-20 seconds on the Gemini side, so the
// function needs more than the default budget.
export const maxDuration = 60;

// The Gemini key is a paid shared resource, so the route is throttled per client.
// The budget is generous because a whole class often shares one campus IP.
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 40;
const requestLog = new Map<string, number[]>();

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const recent = (requestLog.get(key) || []).filter((time) => now - time < RATE_LIMIT_WINDOW_MS);

  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    requestLog.set(key, recent);
    return true;
  }

  recent.push(now);
  requestLog.set(key, recent);

  if (requestLog.size > 500) {
    const staleKeys: string[] = [];
    requestLog.forEach((times: number[], key: string) => {
      if (times.every((time: number) => now - time >= RATE_LIMIT_WINDOW_MS)) staleKeys.push(key);
    });
    staleKeys.forEach((key) => requestLog.delete(key));
  }

  return false;
}

function clientKey(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for') || '';
  return forwarded.split(',')[0].trim() || req.headers.get('x-real-ip') || 'unknown';
}

export async function GET() {
  return NextResponse.json({
    configured: isGeminiConfigured(),
    model: geminiModel()
  });
}

export async function POST(req: NextRequest) {
  if (!isGeminiConfigured()) {
    return NextResponse.json(
      { error: 'The AI Project Copilot is not configured on this deployment (GEMINI_API_KEY is missing).' },
      { status: 503 }
    );
  }

  if (isRateLimited(clientKey(req))) {
    return NextResponse.json(
      {
        error:
          'Too many AI requests from this connection. Please wait a few minutes and try again.'
      },
      { status: 429, headers: { 'retry-after': '300' } }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  const mode = findCopilotMode(String(body?.mode || 'chat'));
  if (!mode) {
    return NextResponse.json({ error: 'Unknown copilot task.' }, { status: 400 });
  }

  const content = String(body?.content || '').trim();
  if (content.length < mode.minChars) {
    return NextResponse.json(
      { error: `Please provide at least ${mode.minChars} characters of material for this task.` },
      { status: 400 }
    );
  }
  if (content.length > 20_000) {
    return NextResponse.json(
      { error: 'The pasted material is too long. Please keep it under 20,000 characters (one section at a time works best).' },
      { status: 413 }
    );
  }

  const audience = body?.audience === 'faculty' ? 'faculty' : 'student';

  // Short conversational memory for the open chat task only.
  const history: Array<{ role: 'user' | 'model'; text: string }> = Array.isArray(body?.history)
    ? body.history
        .slice(-8)
        .map((item: any) => ({
          role: item?.role === 'model' ? ('model' as const) : ('user' as const),
          text: String(item?.text || '').slice(0, 4000)
        }))
        .filter((item: { text: string }) => item.text.length > 0)
    : [];

  const prompt = buildCopilotPrompt({
    mode,
    audience,
    content,
    teamLabel: body?.teamLabel ? String(body.teamLabel).slice(0, 120) : undefined,
    projectTitle: body?.projectTitle ? String(body.projectTitle).slice(0, 300) : undefined,
    guideName: body?.guideName ? String(body.guideName).slice(0, 120) : undefined,
    milestone: body?.milestone ? String(body.milestone).slice(0, 160) : undefined
  });

  try {
    const answer = await generateWithGemini({
      systemInstruction: COPILOT_SYSTEM_INSTRUCTION,
      contents: [...history, { role: 'user', text: prompt }],
      temperature: mode.id === 'paper-language' || mode.id === 'dev-code' ? 0.35 : 0.65,
      maxOutputTokens: 4096
    });

    return NextResponse.json(
      { answer, mode: mode.id, model: geminiModel(), generatedBy: 'Google Gemini' },
      { headers: { 'cache-control': 'no-store' } }
    );
  } catch (error) {
    const status = error instanceof GeminiError ? error.status : 502;
    const message =
      error instanceof GeminiError
        ? error.message
        : 'The AI Project Copilot could not complete this request. Please try again.';
    return NextResponse.json({ error: message }, { status });
  }
}
