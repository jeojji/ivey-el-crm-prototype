// Microsoft 365 Copilot connector for the local backend (server/localAi.ts).
//
// Opt-in only. It does nothing until Ivey IT's app registration is configured (COPILOT_TENANT_ID,
// COPILOT_CLIENT_ID in .env.local) AND Lauren signs in with her own Microsoft account. When it is
// used, the text of the email/document/records is sent to Microsoft 365 Copilot (Ivey's tenant).
//
// - Uses Microsoft's Copilot Chat API (preview, Graph beta). Docs:
//   https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/ai-services/chat/overview
// - Sign-in: OAuth device code flow for a public client (no secret is stored anywhere).
// - Tokens are kept in this process's memory only: never written to disk or sent to the browser.
//   Restarting the app signs Lauren out.
// - Only these two Microsoft hosts are ever contacted; they are fixed here, not configurable.
// - Web search grounding is turned off on every message.
// - Copilot returns text only, so the JSON answer is extracted and then checked by the same
//   validators as the local model (validateExtraction, validateBrief, validateDocumentSummary).

const LOGIN_HOST = 'https://login.microsoftonline.com';
const GRAPH_COPILOT = 'https://graph.microsoft.com/beta/copilot';

/** All seven are required by the Chat API (Microsoft docs). Read-only; the app itself never calls them directly. */
export const COPILOT_SCOPES = [
  'https://graph.microsoft.com/Sites.Read.All',
  'https://graph.microsoft.com/Mail.Read',
  'https://graph.microsoft.com/People.Read.All',
  'https://graph.microsoft.com/OnlineMeetingTranscript.Read.All',
  'https://graph.microsoft.com/Chat.Read',
  'https://graph.microsoft.com/ChannelMessage.Read.All',
  'https://graph.microsoft.com/ExternalItem.Read.All',
  'openid',
  'profile',
  'offline_access',
];

export const COPILOT_MODEL_NAME = 'Microsoft 365 Copilot';

export interface CopilotConfig {
  tenantId: string;
  clientId: string;
  timeZone: string;
}

export interface CopilotStatus {
  configured: boolean;
  signedIn: boolean;
  account: string;
  /** While signing in: the code Lauren types at Microsoft's page. */
  pending: { userCode: string; verificationUri: string; expiresAt: number } | null;
  /** Last sign-in problem, in plain language. */
  error: string | null;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reads IT's settings. Anything malformed counts as "not configured". */
export function copilotConfig(env: Record<string, string | undefined>): CopilotConfig | null {
  const tenantId = (env.COPILOT_TENANT_ID ?? '').trim();
  const clientId = (env.COPILOT_CLIENT_ID ?? '').trim();
  if (!GUID.test(clientId)) return null;
  if (!GUID.test(tenantId) && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(tenantId)) return null; // GUID or a domain like uwo.ca
  return { tenantId, clientId, timeZone: (env.COPILOT_TIME_ZONE ?? 'America/Toronto').trim() || 'America/Toronto' };
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  account: string;
}

type FetchFn = typeof fetch;

function accountFromIdToken(idToken: unknown): string {
  if (typeof idToken !== 'string') return '';
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8')) as Record<string, unknown>;
    return String(payload.preferred_username ?? payload.name ?? '');
  } catch {
    return '';
  }
}

const SIGN_IN_ERRORS: Record<string, string> = {
  authorization_declined: 'Sign-in was cancelled.',
  expired_token: 'The sign-in code expired. Start again.',
  bad_verification_code: 'The sign-in code wasn’t accepted. Start again.',
  invalid_client: 'Ivey IT’s app settings weren’t accepted by Microsoft (check COPILOT_CLIENT_ID and that public client flows are allowed).',
  unauthorized_client: 'This app registration isn’t allowed to use device sign-in. Ask Ivey IT to turn on “Allow public client flows”.',
  consent_required: 'Ivey IT needs to grant admin consent for this app’s Copilot permissions.',
  interaction_required: 'Microsoft needs you to sign in again.',
};

function signInMessage(data: Record<string, unknown>): string {
  const code = String(data.error ?? '');
  if (SIGN_IN_ERRORS[code]) return SIGN_IN_ERRORS[code];
  const desc = String(data.error_description ?? '');
  if (/AADSTS65001|consent/i.test(desc)) return SIGN_IN_ERRORS.consent_required;
  if (/AADSTS7000218|AADSTS700016/i.test(desc)) return SIGN_IN_ERRORS.unauthorized_client;
  return `Microsoft sign-in failed (${code || 'unknown error'}).`;
}

export type CopilotCall =
  | { ok: true; content: string; durationMs: number; model: string }
  | { ok: false; code: 'unavailable' | 'timeout' | 'malformed' | 'error'; message: string };

/** One Copilot connection: settings, the signed-in user's tokens (memory only), and chat calls. */
export class CopilotConnector {
  private tokens: Tokens | null = null;
  private pending: CopilotStatus['pending'] = null;
  private lastError: string | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly config: CopilotConfig | null, private readonly fetchFn: FetchFn = fetch) {}

  status(): CopilotStatus {
    if (this.pending && Date.now() > this.pending.expiresAt) this.pending = null;
    return { configured: !!this.config, signedIn: !!this.tokens, account: this.tokens?.account ?? '', pending: this.pending, error: this.lastError };
  }

  private form(body: Record<string, string>): RequestInit {
    return { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() };
  }

  /** Starts Microsoft's device sign-in. Lauren opens the link and types the code; this polls until done. */
  async startSignIn(): Promise<CopilotStatus> {
    if (!this.config) throw new Error('Copilot isn’t set up on this computer yet.');
    this.cancelSignIn();
    this.lastError = null;
    const c = this.config;
    let data: Record<string, unknown>;
    try {
      const res = await this.fetchFn(`${LOGIN_HOST}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/devicecode`, this.form({ client_id: c.clientId, scope: COPILOT_SCOPES.join(' ') }));
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      this.lastError = 'Couldn’t reach Microsoft’s sign-in service. Check the internet connection.';
      return this.status();
    }
    if (typeof data.device_code !== 'string' || typeof data.user_code !== 'string') {
      this.lastError = signInMessage(data);
      return this.status();
    }
    const expiresAt = Date.now() + Number(data.expires_in ?? 900) * 1000;
    this.pending = { userCode: data.user_code, verificationUri: String(data.verification_uri ?? 'https://microsoft.com/devicelogin'), expiresAt };
    this.poll(data.device_code, Math.max(2, Number(data.interval ?? 5)), expiresAt);
    return this.status();
  }

  cancelSignIn() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.pending = null;
  }

  signOut() {
    this.cancelSignIn();
    this.tokens = null;
    this.lastError = null;
  }

  private poll(deviceCode: string, intervalSec: number, expiresAt: number) {
    const c = this.config!;
    this.pollTimer = setTimeout(async () => {
      if (Date.now() > expiresAt) {
        this.pending = null;
        this.lastError = SIGN_IN_ERRORS.expired_token;
        return;
      }
      let data: Record<string, unknown> = {};
      try {
        const res = await this.fetchFn(
          `${LOGIN_HOST}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`,
          this.form({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: c.clientId, device_code: deviceCode }),
        );
        data = (await res.json()) as Record<string, unknown>;
      } catch {
        return this.poll(deviceCode, intervalSec, expiresAt); // network blip: keep waiting
      }
      if (data.error === 'authorization_pending') return this.poll(deviceCode, intervalSec, expiresAt);
      if (data.error === 'slow_down') return this.poll(deviceCode, intervalSec + 5, expiresAt);
      this.pending = null;
      this.pollTimer = null;
      if (typeof data.access_token === 'string') this.keep(data);
      else this.lastError = signInMessage(data);
    }, intervalSec * 1000);
  }

  private keep(data: Record<string, unknown>) {
    this.tokens = {
      accessToken: String(data.access_token),
      refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : this.tokens?.refreshToken ?? '',
      expiresAt: Date.now() + (Number(data.expires_in ?? 3600) - 120) * 1000,
      account: accountFromIdToken(data.id_token) || this.tokens?.account || '',
    };
    this.lastError = null;
  }

  /** A valid access token, refreshed when needed; null if Lauren must sign in (again). */
  private async accessToken(): Promise<string | null> {
    if (!this.tokens || !this.config) return null;
    if (Date.now() < this.tokens.expiresAt) return this.tokens.accessToken;
    if (!this.tokens.refreshToken) {
      this.tokens = null;
      return null;
    }
    try {
      const res = await this.fetchFn(
        `${LOGIN_HOST}/${encodeURIComponent(this.config.tenantId)}/oauth2/v2.0/token`,
        this.form({ grant_type: 'refresh_token', client_id: this.config.clientId, refresh_token: this.tokens.refreshToken, scope: COPILOT_SCOPES.join(' ') }),
      );
      const data = (await res.json()) as Record<string, unknown>;
      if (typeof data.access_token !== 'string') {
        this.tokens = null;
        this.lastError = signInMessage(data);
        return null;
      }
      this.keep(data);
      return this.tokens!.accessToken;
    } catch {
      return null;
    }
  }

  /**
   * Sends one prompt to Copilot (new conversation, web search off) and returns the reply text,
   * reduced to the JSON object it contains. Validation happens in the caller.
   */
  async call(req: { schema: object; system: string; user: string; timeoutMs: number }): Promise<CopilotCall> {
    if (!this.config) return { ok: false, code: 'unavailable', message: 'Copilot isn’t set up on this computer.' };
    const token = await this.accessToken();
    if (!token) return { ok: false, code: 'unavailable', message: 'Sign in to Microsoft 365 Copilot on the AI settings page first.' };
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    try {
      const conv = await this.fetchFn(`${GRAPH_COPILOT}/conversations`, { method: 'POST', headers, body: '{}', signal: ctrl.signal });
      if (!conv.ok) return this.httpError(conv.status);
      const { id } = (await conv.json()) as { id?: string };
      if (!id) return { ok: false, code: 'malformed', message: 'Copilot didn’t start a conversation.' };
      const res = await this.fetchFn(`${GRAPH_COPILOT}/conversations/${encodeURIComponent(id)}/chat`, {
        method: 'POST',
        headers,
        signal: ctrl.signal,
        body: JSON.stringify({
          message: { text: buildCopilotMessage(req) },
          locationHint: { timeZone: this.config.timeZone },
          contextualResources: { webContext: { isWebEnabled: false } },
        }),
      });
      if (!res.ok) return this.httpError(res.status);
      const data = (await res.json()) as { messages?: { text?: unknown }[] };
      const reply = data.messages?.length ? data.messages[data.messages.length - 1].text : undefined;
      if (typeof reply !== 'string' || !reply.trim()) return { ok: false, code: 'malformed', message: 'Copilot returned no answer.' };
      const json = extractJson(reply);
      if (!json) return { ok: false, code: 'malformed', message: 'Copilot didn’t answer in the expected format. Try again.' };
      return { ok: true, content: json, durationMs: Date.now() - started, model: COPILOT_MODEL_NAME };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return { ok: false, code: 'timeout', message: `Copilot didn’t answer within ${Math.round(req.timeoutMs / 1000)} seconds. Try again, or continue by hand.` };
      }
      return { ok: false, code: 'unavailable', message: 'Couldn’t reach Microsoft 365 Copilot. Check the internet connection.' };
    } finally {
      clearTimeout(timer);
    }
  }

  private httpError(status: number): CopilotCall {
    if (status === 401) {
      this.tokens = null;
      return { ok: false, code: 'unavailable', message: 'Your Microsoft sign-in has ended. Sign in again on the AI settings page.' };
    }
    if (status === 403) return { ok: false, code: 'unavailable', message: 'Microsoft refused the request (403). You may need a Microsoft 365 Copilot licence, or Ivey IT may need to grant the app’s permissions.' };
    if (status === 429) return { ok: false, code: 'error', message: 'Copilot is busy (too many requests). Wait a minute and try again.' };
    if (status === 504 || status === 408) return { ok: false, code: 'timeout', message: 'Copilot took too long to answer. Try again with fewer records.' };
    return { ok: false, code: 'error', message: `Copilot returned an error (${status}).` };
  }
}

/**
 * The same system prompt and delimited data the local model gets, plus the JSON schema written out,
 * because Copilot has no structured-output mode. It is also told to use only the data in the message.
 */
export function buildCopilotMessage(req: { schema: object; system: string; user: string }): string {
  return [
    req.system,
    'Use ONLY the information in this message. Do not search or use any other emails, files, chats, meetings or web pages.',
    `Answer with a single JSON object that matches this JSON schema, and nothing else (no explanation, no markdown):\n${JSON.stringify(req.schema)}`,
    '----- INPUT -----',
    req.user,
  ].join('\n\n');
}

/** The JSON object in a text reply (Copilot may wrap it in a code block or add a sentence around it). */
export function extractJson(reply: string): string | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply);
  const text = fenced ? fenced[1] : reply;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  const candidate = text.slice(start, end + 1);
  try {
    JSON.parse(candidate);
    return candidate;
  } catch {
    return null;
  }
}
