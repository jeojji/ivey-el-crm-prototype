// One saved document: the original file (viewable and downloadable), the text read from it,
// Lauren's notes, and an optional local-AI summary whose facts quote the document word for word.
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useData } from '../state/DataContext';
import { useToast } from '../state/ToastContext';
import { checkLocalAi, summarizeDocument, type AiAvailability } from '../ai/client';
import { docxToSafeHtml, summarySources, TEXT_STATUS_LABELS } from '../lib/documents';
import { formatDateTime } from '../lib/dates';
import { Button, Card, EmptyState, PageHeader, Tabs, TabPanel, TextAreaField } from '../components/ui';
import { Icon } from '../components/Icon';
import { ConfirmDialog } from '../components/Modal';
import { MoreActions } from '../components/Menu';
import { DocumentSummaryView, documentMeta, fileKindLabel } from '../components/documents';
import type { DocumentRecord } from '../types';

type View = 'original' | 'text';

/** The original file: PDFs in the browser's own viewer, Word files as plain formatted text. */
function Viewer({ doc }: { doc: DocumentRecord }) {
  const { getDocumentFile } = useData();
  const [state, setState] = useState<{ status: 'loading' } | { status: 'missing' } | { status: 'error' } | { status: 'pdf'; url: string } | { status: 'docx'; html: string; url: string }>({ status: 'loading' });

  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    (async () => {
      const blob = await getDocumentFile(doc.id);
      if (cancelled) return;
      if (!blob) return setState({ status: 'missing' });
      url = URL.createObjectURL(new Blob([blob], { type: doc.mimeType }));
      if (doc.fileKind === 'pdf') return setState({ status: 'pdf', url });
      const html = await docxToSafeHtml(blob);
      if (!cancelled) setState({ status: 'docx', html, url });
    })().catch(() => !cancelled && setState({ status: 'error' }));
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [doc.id, doc.fileKind, doc.mimeType, getDocumentFile]);

  if (state.status === 'loading') return <p role="status" className="py-10 text-center text-sm text-neutral-600">Opening the file…</p>;
  if (state.status === 'missing')
    return <EmptyState compact icon="file" title="The original file isn’t in this browser" message="Its text is still kept (see “Text the AI reads”). Files are stored per browser; restoring a backup that includes the file brings it back." />;
  if (state.status === 'error') return <EmptyState compact icon="alert" title="The file couldn’t be shown" message="Download it to open it in Word or a PDF reader." />;
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <a href={state.url} download={doc.fileName} className="inline-flex items-center gap-2 rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-800 shadow-xs hover:bg-neutral-50">
          <Icon name="download" className="h-4 w-4" />Download original
        </a>
        {state.status === 'pdf' && (
          <a href={state.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium text-ivey-700 hover:underline">Open in a new tab</a>
        )}
      </div>
      {state.status === 'pdf' ? (
        <iframe title={`${doc.fileName} (PDF)`} src={state.url} className="h-[75vh] w-full rounded-md border border-neutral-200 bg-neutral-100" />
      ) : (
        <>
          <p className="mb-2 text-xs text-neutral-500">Shown as plain formatted text. Layout, headers and some styling may differ from Word. Download it to see it exactly.</p>
          <div
            className="docx-view max-h-[75vh] overflow-auto rounded-md border border-neutral-200 bg-white px-6 py-5 text-sm leading-relaxed text-neutral-900"
            // Sanitized in docxToSafeHtml: no scripts, styles, frames, event handlers or non-web links.
            dangerouslySetInnerHTML={{ __html: state.html }}
          />
        </>
      )}
    </div>
  );
}

function SummaryCard({ doc }: { doc: DocumentRecord }) {
  const data = useData();
  const { notify } = useToast();
  const [availability, setAvailability] = useState<AiAvailability>({ state: 'checking' });
  const [running, setRunning] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<AbortController | null>(null);

  useEffect(() => void checkLocalAi().then(setAvailability), []);
  useEffect(() => {
    if (running === null) return;
    const t = setInterval(() => setElapsed(Math.round((Date.now() - running) / 1000)), 500);
    return () => clearInterval(t);
  }, [running]);

  const readable = doc.textStatus === 'ok' && doc.extractedText.trim().length > 0;

  async function run() {
    setError(null);
    const ctrl = new AbortController();
    cancelRef.current = ctrl;
    setElapsed(0);
    setRunning(Date.now());
    const { sources, partsTotal, charsRead } = summarySources(doc);
    const res = await summarizeDocument({ fileName: doc.fileName, companyName: doc.companyId ? data.companyById.get(doc.companyId)?.name ?? '' : '', sources, partsTotal }, ctrl.signal);
    setRunning(null);
    if (ctrl.signal.aborted) return;
    if (!res.ok) return setError(res.message);
    try {
      await data.updateDocument(doc.id, {
        summary: { model: res.model, generatedAt: new Date().toISOString(), durationMs: res.durationMs, content: res.content, warnings: res.warnings, flaggedSources: res.flaggedSources, partsRead: sources.length, partsTotal, charsRead },
      });
      notify('Summary saved with the document.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The summary couldn’t be saved.');
    }
  }

  return (
    <Card title="AI summary">
      {doc.summary ? <DocumentSummaryView summary={doc.summary} /> : (
        <p className="text-sm text-neutral-600">
          {readable ? 'No summary yet. The local AI can list what the document says, each point with a quote from it, plus what it doesn’t say. Briefs for this application then include those passages.' : 'This document has no readable text, so the AI can’t summarize it.'}
        </p>
      )}
      {readable && (
        <div className="mt-4 border-t border-neutral-100 pt-4">
          <p className="text-xs text-neutral-600">
            {availability.state === 'checking' && 'Checking for the local model…'}
            {availability.state === 'available' && <>Runs on this computer with <strong className="font-semibold">{availability.model}</strong>. Nothing leaves this computer. Usually 20–90 seconds.</>}
            {availability.state === 'demo' && 'Local AI isn’t available in the online demo. Summaries can only be made on a computer set up with Ollama (see the setup guide).'}
            {availability.state === 'unavailable' && <>Local AI is unavailable: {availability.reason}</>}
          </p>
          {error && <p role="alert" className="mt-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {running !== null ? (
              <>
                <span role="status" className="text-sm text-neutral-700">Reading the document on this computer… {elapsed}s</span>
                <Button size="sm" variant="secondary" onClick={() => { cancelRef.current?.abort(); setRunning(null); }}>Cancel</Button>
              </>
            ) : availability.state === 'available' ? (
              <Button size="sm" variant={doc.summary ? 'secondary' : 'primary'} icon="note" onClick={run}>{doc.summary ? 'Summarize again' : 'Summarize with local AI'}</Button>
            ) : availability.state === 'unavailable' ? (
              <Button size="sm" variant="ghost" onClick={() => { setAvailability({ state: 'checking' }); checkLocalAi().then(setAvailability); }}>Check again</Button>
            ) : null}
          </div>
        </div>
      )}
    </Card>
  );
}

function NotesCard({ doc }: { doc: DocumentRecord }) {
  const { updateDocument } = useData();
  const { notify } = useToast();
  const [notes, setNotes] = useState(doc.notes);
  const [saving, setSaving] = useState(false);
  useEffect(() => setNotes(doc.notes), [doc.notes]);
  const changed = notes.trim() !== doc.notes;
  async function save() {
    setSaving(true);
    try {
      await updateDocument(doc.id, { notes: notes.trim() });
      notify('Notes saved.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not save the notes.', 'error');
    } finally {
      setSaving(false);
    }
  }
  return (
    <Card title="Your notes">
      <TextAreaField label="Notes about this document" value={notes} onChange={setNotes} rows={4} hint="Kept separate from the document itself, which never changes." />
      {changed && (
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setNotes(doc.notes)}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save notes'}</Button>
        </div>
      )}
    </Card>
  );
}

export function DocumentPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const data = useData();
  const { notify } = useToast();
  const [view, setView] = useState<View>('original');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const doc = data.documents.find((d) => d.id === id);
  if (!doc) {
    return (
      <Card>
        <EmptyState icon="file" title="Document not found" message="It may have been deleted."
          action={<Link to="/applications" className="text-sm font-medium text-ivey-700 hover:underline">Back to applications</Link>} />
      </Card>
    );
  }
  const app = doc.applicationId ? data.applicationById.get(doc.applicationId) : undefined;
  const company = doc.companyId ? data.companyById.get(doc.companyId) : undefined;
  const back = app ? { to: `/applications/${app.id}`, label: app.title } : company ? { to: `/companies/${company.id}?tab=applications`, label: company.name } : { to: '/applications', label: 'Applications' };
  const citedBy = data.briefs.filter((b) => b.sources.some((s) => s.kind === 'document' && s.recordId === doc.id)).length;

  async function remove() {
    setConfirmDelete(false);
    try {
      await data.deleteDocument(doc!.id);
      notify(`“${doc!.fileName}” deleted.`);
      navigate(back.to);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not delete the document.', 'error');
    }
  }

  return (
    <>
      <PageHeader
        back={back}
        title={<span className="break-words">{doc.fileName}</span>}
        description={
          <span className="flex flex-wrap gap-x-4 gap-y-1">
            {app && <Link to={`/applications/${app.id}`} className="inline-flex items-center gap-1 font-medium text-ivey-700 hover:underline"><Icon name="briefcase" className="h-3.5 w-3.5" />{app.title}</Link>}
            {company && <Link to={`/companies/${company.id}`} className="inline-flex items-center gap-1 font-medium text-ivey-700 hover:underline"><Icon name="building" className="h-3.5 w-3.5" />{company.name}</Link>}
            <span>{documentMeta(doc)}</span>
          </span>
        }
        actions={
          <>
            {app && <Link to={`/prep?application=${app.id}&company=${app.companyId}${app.primaryContactId ? `&contact=${app.primaryContactId}` : ''}&documents=${doc.id}`} className="inline-flex items-center gap-2 rounded-md border border-neutral-300 bg-white px-3.5 py-2 text-sm font-medium text-neutral-800 shadow-xs hover:bg-neutral-50">Prepare for conversation</Link>}
            <MoreActions items={[{ label: 'Delete document…', icon: 'trash', danger: true, onSelect: () => setConfirmDelete(true) }]} />
          </>
        }
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="min-w-0 xl:col-span-2">
          <Card>
            <Tabs label="Document view" value={view} onChange={setView} tabs={[{ id: 'original', label: 'Original' }, { id: 'text', label: 'Text the AI reads' }]} />
            <div className="mt-4">
              {view === 'original' && <TabPanel id="original"><Viewer doc={doc} /></TabPanel>}
              {view === 'text' && (
                <TabPanel id="text">
                  {doc.textStatus === 'ok' ? (
                    <>
                      <p className="mb-2 text-xs text-neutral-500">Read from the file when it was added ({doc.extractedText.length.toLocaleString()} characters). Never edited.</p>
                      <pre className="max-h-[75vh] overflow-auto rounded-md border border-neutral-200 bg-neutral-50 px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-neutral-800">{doc.extractedText}</pre>
                    </>
                  ) : (
                    <p className="text-sm text-neutral-600">{TEXT_STATUS_LABELS[doc.textStatus] ?? doc.textStatus}. {doc.fileKind === 'pdf' ? 'It may be a scanned PDF (pictures of pages). Reading scanned pages (OCR) isn’t built.' : ''} The AI can’t read this document.</p>
                  )}
                </TabPanel>
              )}
            </div>
          </Card>
        </div>

        <div className="space-y-6">
          <SummaryCard doc={doc} />
          <NotesCard doc={doc} />
          <Card title="Details">
            <dl className="space-y-2 text-sm">
              <div><dt className="text-xs text-neutral-500">Application</dt><dd>{app ? <Link to={`/applications/${app.id}`} className="text-ivey-700 hover:underline">{app.title}</Link> : <span className="text-neutral-600">None (the application was deleted)</span>}</dd></div>
              <div><dt className="text-xs text-neutral-500">Company</dt><dd>{company ? <Link to={`/companies/${company.id}`} className="text-ivey-700 hover:underline">{company.name}</Link> : '—'}</dd></div>
              <div><dt className="text-xs text-neutral-500">File</dt><dd>{fileKindLabel(doc.fileKind)} · {documentMeta(doc).split(' · ').slice(1).join(' · ')}</dd></div>
              <div><dt className="text-xs text-neutral-500">Text</dt><dd>{TEXT_STATUS_LABELS[doc.textStatus] ?? doc.textStatus}</dd></div>
              <div><dt className="text-xs text-neutral-500">Added</dt><dd>{formatDateTime(doc.createdAt)}</dd></div>
              {doc.aiAssist && <div><dt className="text-xs text-neutral-500">AI suggestions</dt><dd className="text-neutral-700">Local AI ({doc.aiAssist.model}) suggested {doc.aiAssist.appliedFields.length} application detail{doc.aiAssist.appliedFields.length === 1 ? '' : 's'}, which you reviewed.</dd></div>}
              {citedBy > 0 && <div><dt className="text-xs text-neutral-500">Used in</dt><dd>{citedBy} saved brief{citedBy === 1 ? '' : 's'}</dd></div>}
            </dl>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title={`Delete “${doc.fileName}”?`}
        message={`The file, its text, your notes and its AI summary are deleted from this browser.${citedBy ? ` ${citedBy} saved brief${citedBy === 1 ? '' : 's'} that used it will show as possibly outdated.` : ''} The application itself isn't changed.`}
        confirmLabel="Delete document"
        onConfirm={remove}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}
