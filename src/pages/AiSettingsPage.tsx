// Choose which AI the app uses, and sign in to Microsoft 365 Copilot.
// Copilot only appears as a choice once Ivey IT's settings are on this computer (SETUP-COPILOT.md).
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useToast } from '../state/ToastContext';
import { DEMO_MODE, cancelCopilotSignIn, getAiSettings, setAiProvider, signOutCopilot, startCopilotSignIn, type AiSettings } from '../ai/client';
import { Badge, Button, Card, PageHeader } from '../components/ui';
import { Icon } from '../components/Icon';

function Option({ checked, onSelect, title, status, children }: { checked: boolean; onSelect: () => void; title: string; status: ReactNode; children: ReactNode }) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 ${checked ? 'border-ivey-700 bg-ivey-50/50' : 'border-neutral-200 bg-white'}`}>
      <input type="radio" name="provider" checked={checked} onChange={onSelect} className="mt-1 accent-ivey-700" />
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-neutral-900">{title} {status}</span>
        <span className="mt-1 block text-sm text-neutral-700">{children}</span>
      </span>
    </label>
  );
}

const ok = (text: string) => <Badge className="bg-ivey-50 text-ivey-800 ring-ivey-200">{text}</Badge>;
const warn = (text: string) => <Badge className="bg-amber-50 text-amber-900 ring-amber-300">{text}</Badge>;

export function AiSettingsPage() {
  const { notify } = useToast();
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    getAiSettings().then((s) => { setSettings(s); setError(null); }).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => { if (!DEMO_MODE) load(); }, [load]);

  // While Lauren is signing in at Microsoft's page, check every few seconds whether it has finished.
  const pending = settings?.copilot.pending;
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => {
      getAiSettings().then((s) => {
        setSettings(s);
        if (s.copilot.signedIn) notify(`Signed in to Microsoft 365 Copilot${s.copilot.account ? ` as ${s.copilot.account}` : ''}.`);
      }).catch(() => undefined);
    }, 3000);
    return () => clearInterval(t);
  }, [pending, notify]);

  async function act(fn: () => Promise<AiSettings>, done?: (s: AiSettings) => string | null) {
    setBusy(true);
    try {
      const s = await fn();
      setSettings(s);
      const msg = done?.(s);
      if (msg) notify(msg);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'That didn’t work.', 'error');
    } finally {
      setBusy(false);
    }
  }

  if (DEMO_MODE) {
    return (
      <>
        <PageHeader title="AI settings" />
        <Card className="max-w-3xl"><p className="text-sm text-neutral-700">AI isn’t available in this online demo. On Lauren’s laptop the app can use a model on the computer or Microsoft 365 Copilot (see SETUP-COPILOT.md in the project).</p></Card>
      </>
    );
  }

  const c = settings?.copilot;
  return (
    <>
      <PageHeader title="AI settings" description="Choose which AI reads emails, documents and records when you ask for suggestions, summaries or briefs. Whatever you choose, results are checked against the original text and are only proposals: nothing is saved without your confirmation." />
      <div className="max-w-3xl space-y-6">
        {error && <p role="alert" className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
        {!settings && !error && <p role="status" className="text-sm text-neutral-600">Loading…</p>}

        {settings && c && (
          <>
            <Card title="Which AI to use">
              <div className="space-y-2" role="radiogroup" aria-label="AI to use">
                <Option
                  checked={settings.provider === 'local'}
                  onSelect={() => act(() => setAiProvider('local'), () => 'Now using the model on this computer.')}
                  title="On this computer (Ollama)"
                  status={settings.local.available ? ok(`Ready · ${settings.local.model}`) : warn('Not running')}
                >
                  Nothing leaves this computer. Slower (about 20–40 seconds per request).
                  {!settings.local.available && settings.local.reason && <span className="mt-1 block text-xs text-neutral-600">{settings.local.reason}</span>}
                </Option>
                {c.configured ? (
                  <Option
                    checked={settings.provider === 'copilot'}
                    onSelect={() => act(() => setAiProvider('copilot'), () => 'Now using Microsoft 365 Copilot.')}
                    title="Microsoft 365 Copilot (Ivey)"
                    status={c.signedIn ? ok('Signed in') : warn('Sign in below')}
                  >
                    Usually faster and better at wording. <strong className="font-semibold">The text you ask it to read is sent to Microsoft</strong>,
                    within Ivey’s Microsoft 365 account, using your own sign-in and Copilot licence. Web search is turned off.
                  </Option>
                ) : (
                  <p className="rounded-lg border border-dashed border-neutral-300 px-4 py-3 text-sm text-neutral-600">
                    <strong className="font-semibold text-neutral-800">Microsoft 365 Copilot</strong> isn’t set up on this computer yet. Ivey IT needs to register
                    the app and give you two settings to put in the file <code className="rounded bg-neutral-100 px-1">.env.local</code> (step-by-step guide: SETUP-COPILOT.md in the project folder). Then restart the app.
                  </p>
                )}
              </div>
              <p className="mt-3 text-xs text-neutral-500">The app never switches from one to the other by itself. If the chosen AI isn’t available, the AI buttons say so and you can continue by hand.</p>
            </Card>

            {c.configured && (
              <Card title="Microsoft 365 Copilot sign-in">
                {c.signedIn ? (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-sm text-neutral-800"><Icon name="check" className="mr-1 -mt-0.5 inline h-4 w-4 text-ivey-700" />Signed in{c.account ? <> as <strong className="font-semibold">{c.account}</strong></> : ''}.</p>
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => act(signOutCopilot, () => 'Signed out of Copilot.')}>Sign out</Button>
                  </div>
                ) : c.pending ? (
                  <div className="space-y-3 text-sm text-neutral-800">
                    <p>1. Open <a href={c.pending.verificationUri} target="_blank" rel="noopener noreferrer" className="font-medium text-ivey-700 underline">{c.pending.verificationUri}</a> (opens Microsoft’s sign-in page).</p>
                    <p className="flex flex-wrap items-center gap-2">2. Enter this code: <code className="rounded-md bg-neutral-100 px-3 py-1.5 font-mono text-lg font-semibold tracking-widest text-neutral-950">{c.pending.userCode}</code>
                      <Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(c.pending!.userCode).then(() => notify('Code copied.'), () => notify('Couldn’t copy. Type the code instead.', 'error'))}>Copy code</Button>
                    </p>
                    <p>3. Sign in with your Ivey/Western Microsoft account and accept. This page updates by itself.</p>
                    <p role="status" className="text-xs text-neutral-500">Waiting for you to finish signing in…</p>
                    <Button size="sm" variant="secondary" onClick={() => act(cancelCopilotSignIn)}>Cancel</Button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <p className="text-sm text-neutral-700">Sign in with your own Microsoft account. You’ll get a short code to enter on Microsoft’s page. Your sign-in is kept only while the app is running: after restarting the app, sign in again.</p>
                    {c.error && <p role="alert" className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{c.error}</p>}
                    <Button disabled={busy} onClick={() => act(startCopilotSignIn, (s) => (s.copilot.error ? s.copilot.error : null))}>Sign in with Microsoft</Button>
                  </div>
                )}
              </Card>
            )}

            <Card title="What Copilot receives">
              <ul className="list-disc space-y-1 pl-5 text-sm text-neutral-700">
                <li>Only when you click an AI button, and only while Copilot is the chosen AI.</li>
                <li>“Suggest details”: the email text you pasted, or the text read from the document (not the file itself).</li>
                <li>“Summarize”: the document’s text (about the first 20,000 characters).</li>
                <li>Briefs: the records listed on the prep page (S1, S2…), with lines that look like instructions to an AI removed.</li>
                <li>Never: your whole workspace, files, backups, or anything in the background.</li>
              </ul>
              <p className="mt-3 text-xs text-neutral-500">Uses Microsoft’s Copilot Chat API, which Microsoft labels as a preview. Microsoft may change it, so this connection may need updating.</p>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
