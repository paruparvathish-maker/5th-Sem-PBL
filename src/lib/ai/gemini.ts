// Server-only Google Gemini client for the AI Project Copilot.
// The API key is read from GEMINI_API_KEY (Vercel environment variable locally
// mirrored in .env.local) and is never sent to the browser.

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
// Google retires models for new keys and occasionally reports a model as
// oversubscribed, so the client walks this list when the primary is unusable.
const FALLBACK_MODELS = ['gemini-3.6-flash', 'gemini-flash-lite-latest'];
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

export interface GeminiContent {
  role: 'user' | 'model';
  text: string;
}

export class GeminiError extends Error {
  status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.name = 'GeminiError';
    this.status = status;
  }
}

export function geminiModel(): string {
  return (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim();
}

export function isGeminiConfigured(): boolean {
  return Boolean((process.env.GEMINI_API_KEY || '').trim());
}

function modelChain(): string[] {
  return Array.from(new Set([geminiModel(), ...FALLBACK_MODELS].filter(Boolean)));
}

/**
 * Sends a single turn (plus optional history) to the Gemini generateContent API
 * and returns the plain-text answer. Falls back to another Gemini model when the
 * preferred one is retired or temporarily oversubscribed.
 */
export async function generateWithGemini(options: {
  systemInstruction?: string;
  contents: GeminiContent[];
  temperature?: number;
  maxOutputTokens?: number;
}): Promise<string> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new GeminiError(
      'The AI Project Copilot is not configured on this deployment (GEMINI_API_KEY is missing).',
      503
    );
  }

  let lastError: GeminiError | null = null;

  for (const model of modelChain()) {
    // Google answers 503 "this model is currently experiencing high demand" for a
    // single model while the others keep serving, so each model gets a short
    // retry before the client moves down the chain.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await requestModel(model, apiKey, options);
      } catch (error) {
        const geminiError = error instanceof GeminiError ? error : new GeminiError('Could not reach Google Gemini.');
        lastError = geminiError;
        // Only a retired model or a temporary capacity problem justifies a retry;
        // auth errors, timeouts and blocking do not.
        if (![404, 429, 500, 503].includes(geminiError.status)) throw geminiError;
        if (geminiError.status === 404 || attempt === 1) break;
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
    }
  }

  throw lastError || new GeminiError('The AI service is temporarily unavailable. Please try again.');
}

async function requestModel(
  model: string,
  apiKey: string,
  options: {
    systemInstruction?: string;
    contents: GeminiContent[];
    temperature?: number;
    maxOutputTokens?: number;
  }
): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);

  try {
    const response = await fetch(`${ENDPOINT}/${model}:generateContent`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        ...(options.systemInstruction
          ? { systemInstruction: { parts: [{ text: options.systemInstruction }] } }
          : {}),
        contents: options.contents.map((item) => ({
          role: item.role,
          parts: [{ text: item.text }]
        })),
        generationConfig: {
          temperature: options.temperature ?? 0.6,
          maxOutputTokens: options.maxOutputTokens ?? 4096
        }
      }),
      signal: controller.signal,
      cache: 'no-store'
    });

    const payload: any = await response.json().catch(() => null);

    if (!response.ok) {
      const message: string =
        payload?.error?.message || `Gemini request failed (HTTP ${response.status}).`;
      throw new GeminiError(friendlyErrorMessage(response.status, message), response.status);
    }

    const text: string = (payload?.candidates?.[0]?.content?.parts || [])
      .map((part: { text?: string }) => part.text || '')
      .join('')
      .trim();

    if (!text) {
      const blocked: string | undefined = payload?.promptFeedback?.blockReason;
      throw new GeminiError(
        blocked
          ? `The AI service blocked this request (${blocked}). Please rephrase your material.`
          : 'The AI service returned an empty response. Please try again.',
        502
      );
    }

    return text;
  } catch (error) {
    if (error instanceof GeminiError) throw error;
    if ((error as Error)?.name === 'AbortError') {
      throw new GeminiError('The AI request timed out. Please try again.', 504);
    }
    throw new GeminiError('Could not reach Google Gemini. Please try again.', 502);
  } finally {
    clearTimeout(timeout);
  }
}

function friendlyErrorMessage(status: number, message: string): string {
  if (status === 400 && /api key/i.test(message)) {
    return 'The configured Gemini API key is not valid. Please contact the administrator.';
  }
  if (status === 401 || status === 403) {
    return 'The Gemini API key was rejected by Google. Please contact the administrator.';
  }
  if (status === 404) {
    return 'The configured Gemini model is not available for this key. Please contact the administrator.';
  }
  if (status === 429 || status === 503) {
    return 'The AI service is busy right now. Please try again in a minute.';
  }
  return message;
}
