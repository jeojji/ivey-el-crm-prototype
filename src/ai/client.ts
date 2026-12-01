// Browser side of the AI features. Talks only to this app's own local backend (/local-ai/*), never to
// any other server. The backend uses the provider Lauren chose: the local model, or Microsoft 365
// Copilot once set up and signed in. In the GitHub Pages demo (VITE_DEMO_MODE=true) no request is ever made.
import { MalformedResponseError, asDocumentResult, validateExtraction, type EmailInput, type ExtractResponse, type StatusResponse } from './extraction';
import { validateBrief, validateDocumentSummary, type BriefRequest, type BriefResponse, type DocumentSummaryRequest, type DocumentSummaryResponse } from './brief';

export const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';
const CLIENT_TIMEOUT_MS = 150_000;

export type AiAvailability =
  | { state: 'checking' }
  | { state: 'demo' }
  | { state: 'available'; model: string; provider: 'local' | 'copilot' }
  | { state: 'unavailable'; reason: string };

export async function checkLocalAi(): Promise<AiAvailability> {
  if (DEMO_MODE) return { state: 'demo' };
  try {
    const res = await fetch('/local-ai/status', { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) {
      return { state: 'unavailable', reason: 'The local AI backend isn’t running here. Start the app with “npm run dev” on the computer that has Ollama.' };
    }
    const s = (await res.json()) as StatusResponse;
    return s.available ? { state: 'available', model: s.model, provider: s.provider ?? 'local' } : { state: 'unavailable', reason: s.reason ?? 'AI is unavailable.' };
  } catch {
    return { state: 'unavailable', reason: 'The local AI backend isn’t reachable.' };
  }
}

export async function extractEmail(input: EmailInput, cancel: AbortSignal): Promise<ExtractResponse> {
  if (DEMO_MODE) return { ok: false, code: 'unavailable', message: 'Local AI isn’t available in the online demo.' };
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]);
  let res: Response;
  try {
    res = await fetch('/local-ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(input),
      signal,
    });
  } catch (err) {
    if (cancel.aborted) return { ok: false, code: 'error', message: 'Cancelled.' };
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return { ok: false, code: 'timeout', message: 'No answer from the local model in time. Fill in the details by hand, or try again.' };
    }
    return { ok: false, code: 'unavailable', message: 'The local AI backend isn’t reachable.' };
  }
  let data: ExtractResponse;
  try {
    data = (await res.json()) as ExtractResponse;
  } catch {
    return { ok: false, code: 'malformed', message: 'The local AI backend sent an unreadable answer.' };
  }
  if (!data.ok) return data;
  // Defence in depth: check the answer again against the email in the browser.
  try {
    const checked = validateExtraction(data.extraction, input.originalText);
    const again = input.sourceKind === 'document' ? asDocumentResult(checked) : checked;
    return { ...data, extraction: again.extraction, warnings: [...new Set([...data.warnings, ...again.warnings])] };
  } catch (err) {
    return { ok: false, code: 'malformed', message: err instanceof MalformedResponseError ? err.message : 'The answer couldn’t be checked.' };
  }
}

const BRIEF_CLIENT_TIMEOUT_MS = 270_000;

/** Asks the local backend for a brief, then re-checks every citation in the browser. */
export async function generateBrief(req: BriefRequest, cancel: AbortSignal): Promise<BriefResponse> {
  if (DEMO_MODE) return { ok: false, code: 'unavailable', message: 'Local AI isn’t available in the online demo.' };
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(BRIEF_CLIENT_TIMEOUT_MS)]);
  let res: Response;
  try {
    res = await fetch('/local-ai/brief', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(req), signal });
  } catch (err) {
    if (cancel.aborted) return { ok: false, code: 'error', message: 'Cancelled.' };
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) return { ok: false, code: 'timeout', message: 'No answer from the local model in time. Try again with fewer records.' };
    return { ok: false, code: 'unavailable', message: 'The local AI backend isn’t reachable.' };
  }
  let data: BriefResponse;
  try {
    data = (await res.json()) as BriefResponse;
  } catch {
    return { ok: false, code: 'malformed', message: 'The local AI backend sent an unreadable answer.' };
  }
  if (!data.ok) return data;
  try {
    const again = validateBrief(data.content, req.sources);
    const checks = [...new Set([...(data.content.suggestionChecks ?? []), ...(again.content.suggestionChecks ?? [])])];
    return { ...data, content: { ...again.content, suggestionChecks: checks }, warnings: [...new Set([...data.warnings, ...again.warnings])], flaggedSources: again.flaggedSources };
  } catch (err) {
    return { ok: false, code: 'malformed', message: err instanceof MalformedResponseError ? err.message : 'The answer couldn’t be checked.' };
  }
}

/** Asks the local backend to summarize a document's text, then re-checks every quote in the browser. */
export async function summarizeDocument(req: DocumentSummaryRequest, cancel: AbortSignal): Promise<DocumentSummaryResponse> {
  if (DEMO_MODE) return { ok: false, code: 'unavailable', message: 'Local AI isn’t available in the online demo.' };
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(BRIEF_CLIENT_TIMEOUT_MS)]);
  let res: Response;
  try {
    res = await fetch('/local-ai/document-summary', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(req), signal });
  } catch (err) {
    if (cancel.aborted) return { ok: false, code: 'error', message: 'Cancelled.' };
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) return { ok: false, code: 'timeout', message: 'No answer from the local model in time. Try again.' };
    return { ok: false, code: 'unavailable', message: 'The local AI backend isn’t reachable.' };
  }
  let data: DocumentSummaryResponse;
  try {
    data = (await res.json()) as DocumentSummaryResponse;
  } catch {
    return { ok: false, code: 'malformed', message: 'The local AI backend sent an unreadable answer.' };
  }
  if (!data.ok) return data;
  try {
    const again = validateDocumentSummary(data.content, req.sources);
    const { summary, commitments, outstandingQuestions, missingInformation } = again.content;
    return { ...data, content: { summary, commitments, outstandingQuestions, missingInformation }, warnings: [...new Set([...data.warnings, ...again.warnings])], flaggedSources: again.flaggedSources };
  } catch (err) {
    return { ok: false, code: 'malformed', message: err instanceof MalformedResponseError ? err.message : 'The answer couldn’t be checked.' };
  }
}

// ------------------------------------------------------------------ AI settings (provider, Copilot sign-in)

export interface CopilotState {
  configured: boolean;
  signedIn: boolean;
  account: string;
  pending: { userCode: string; verificationUri: string; expiresAt: number } | null;
  error: string | null;
}
export interface AiSettings {
  provider: 'local' | 'copilot';
  local: StatusResponse;
  copilot: CopilotState;
}

async function settingsCall(path: string, body?: unknown): Promise<AiSettings> {
  if (DEMO_MODE) throw new Error('AI settings aren’t available in the online demo.');
  let res: Response;
  try {
    res = await fetch(path, body === undefined
      ? { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error('The app’s local AI backend isn’t reachable. Start the app with “npm run dev”.');
  }
  if (!res.headers.get('content-type')?.includes('application/json')) throw new Error('The app’s local AI backend isn’t running here. Start the app with “npm run dev”.');
  const data = (await res.json()) as AiSettings & { ok?: false; message?: string };
  if (!res.ok || data.ok === false) throw new Error(data.message ?? 'The request failed.');
  return data;
}

export const getAiSettings = () => settingsCall('/local-ai/settings');
export const setAiProvider = (provider: 'local' | 'copilot') => settingsCall('/local-ai/settings', { provider });
export const startCopilotSignIn = () => settingsCall('/local-ai/copilot/sign-in', {});
export const cancelCopilotSignIn = () => settingsCall('/local-ai/copilot/cancel', {});
export const signOutCopilot = () => settingsCall('/local-ai/copilot/sign-out', {});
