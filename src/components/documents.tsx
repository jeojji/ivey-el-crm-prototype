// Shared pieces for documents (application forms and proposals sent as PDF or Word files).
import { useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import type { DocumentRecord, DocumentSummary } from '../types';
import type { Fact } from '../ai/brief';
import { useData } from '../state/DataContext';
import { formatDate, formatDateTime } from '../lib/dates';
import { ACCEPTED_FILES, MAX_FILE_BYTES, TEXT_STATUS_LABELS, formatBytes } from '../lib/documents';
import { Badge } from './ui';
import { Icon } from './Icon';
import { madeWhere } from './aiStatus';

export function fileKindLabel(kind: string): string {
  return kind === 'pdf' ? 'PDF' : kind === 'docx' ? 'Word' : kind.toUpperCase();
}

export function documentMeta(d: Pick<DocumentRecord, 'fileKind' | 'sizeBytes' | 'pageCount'>): string {
  return [fileKindLabel(d.fileKind), formatBytes(d.sizeBytes), d.pageCount ? `${d.pageCount} page${d.pageCount === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
}

/** Documents on an application or company page, newest first, with the start of their summary. */
export function DocumentList({ documents, showApplication = false, showSummary = true }: { documents: DocumentRecord[]; showApplication?: boolean; showSummary?: boolean }) {
  const { applicationById } = useData();
  const sorted = [...documents].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <ul className="-my-1 divide-y divide-neutral-100">
      {sorted.map((d) => {
        const app = d.applicationId ? applicationById.get(d.applicationId) : undefined;
        return (
          <li key={d.id} className="flex gap-3 py-3">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-neutral-600"><Icon name="file" className="h-4 w-4" /></span>
            <div className="min-w-0 flex-1">
              <Link to={`/documents/${d.id}`} className="text-sm font-medium break-words text-neutral-900 hover:text-ivey-700 hover:underline">{d.fileName}</Link>
              <p className="mt-0.5 text-xs text-neutral-600">
                {documentMeta(d)} · added {formatDate(d.createdAt)}
                {showApplication && (app ? <> · <Link to={`/applications/${app.id}`} className="text-ivey-700 hover:underline">{app.title}</Link></> : ' · application deleted')}
              </p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {d.textStatus !== 'ok' && <Badge className="bg-amber-50 text-amber-900 ring-amber-300">{TEXT_STATUS_LABELS[d.textStatus] ?? d.textStatus}: AI can’t read it</Badge>}
                {d.summary && <Badge className="bg-ivey-50 text-ivey-800 ring-ivey-200">AI summary</Badge>}
              </div>
              {showSummary && d.summary && d.summary.content.summary.length > 0 && (
                <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-sm text-neutral-700">
                  {d.summary.content.summary.slice(0, 3).map((f) => <li key={f.text}>{f.text}</li>)}
                </ul>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** "Choose a file" area that also accepts a file dropped onto it. */
export function FilePicker({ onFile, disabled }: { onFile: (f: File) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  function drop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f && !disabled) onFile(f);
  }
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={`flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-6 py-10 text-center ${over ? 'border-ivey-600 bg-ivey-50' : 'border-neutral-300 bg-neutral-50/60'}`}
    >
      <Icon name="upload" className="h-7 w-7 text-neutral-500" />
      <p className="text-sm text-neutral-800">Drag a PDF or Word (.docx) file here, or</p>
      <label className={`inline-flex cursor-pointer items-center gap-2 rounded-md bg-ivey-700 px-3.5 py-2 text-sm font-medium text-white shadow-sm hover:bg-ivey-800 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ivey-600 ${disabled ? 'pointer-events-none opacity-60' : ''}`}>
        Choose a file
        <input
          ref={input}
          type="file"
          accept={ACCEPTED_FILES}
          className="sr-only"
          disabled={disabled}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) onFile(f);
          }}
        />
      </label>
      <p className="text-xs text-neutral-500">Up to {formatBytes(MAX_FILE_BYTES)}. The file is read on this computer and saved in this browser only. The file itself is never uploaded.</p>
    </div>
  );
}

function FactList({ facts, parts }: { facts: Fact[]; parts: Map<string, string> }) {
  return (
    <ul className="space-y-3">
      {facts.map((f) => (
        <li key={f.text} className="text-sm">
          <p className="text-neutral-900">{f.text}</p>
          {f.citations.map((c) => (
            <p key={c.sourceId + c.quote} className="mt-1 text-xs text-neutral-600">
              <span className="font-medium text-neutral-500">{parts.get(c.sourceId) ?? c.sourceId}: </span>
              <q className="rounded bg-sky-50 px-1 text-sky-950">{c.quote}</q>
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

/** A saved local-AI summary: facts with the document's own words, then what's missing. */
export function DocumentSummaryView({ summary }: { summary: DocumentSummary }) {
  const c = summary.content;
  const parts = new Map(Array.from({ length: summary.partsRead }, (_, i) => [`S${i + 1}`, summary.partsTotal > 1 ? `Part ${i + 1}` : 'Document']));
  const empty = !c.summary.length && !c.commitments.length && !c.outstandingQuestions.length;
  return (
    <div className="space-y-5">
      {summary.flaggedSources.length > 0 && (
        <p role="note" className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          Part of this document looks like instructions to an AI ({summary.flaggedSources.map((s) => parts.get(s) ?? s).join(', ')}). Those lines were hidden from the model and nothing here was taken from them.
        </p>
      )}
      {empty && <p className="text-sm text-neutral-600">No facts could be confirmed with quotes from the document. Read it yourself, or try again.</p>}
      {c.summary.length > 0 && <section><h3 className="mb-2 text-xs font-semibold tracking-wide text-neutral-500 uppercase">Summary</h3><FactList facts={c.summary} parts={parts} /></section>}
      {c.commitments.length > 0 && <section><h3 className="mb-2 text-xs font-semibold tracking-wide text-neutral-500 uppercase">What the partner says they will do</h3><FactList facts={c.commitments} parts={parts} /></section>}
      {c.outstandingQuestions.length > 0 && <section><h3 className="mb-2 text-xs font-semibold tracking-wide text-neutral-500 uppercase">Open questions in the document</h3><FactList facts={c.outstandingQuestions} parts={parts} /></section>}
      {c.missingInformation.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-neutral-500 uppercase">Not in the document (AI suggestion of what to ask)</h3>
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-neutral-700">{c.missingInformation.map((m) => <li key={m}>{m}</li>)}</ul>
        </section>
      )}
      {summary.warnings.length > 0 && (
        <details className="text-xs text-neutral-600">
          <summary className="cursor-pointer font-medium text-neutral-700">{summary.warnings.length} statement{summary.warnings.length === 1 ? ' was' : 's were'} removed by the checks</summary>
          <ul className="mt-1 list-disc pl-5">{summary.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </details>
      )}
      <p className="text-xs text-neutral-500">
        Made {madeWhere(summary.model)}, {formatDateTime(summary.generatedAt)} ({(summary.durationMs / 1000).toFixed(0)}s).{' '}
        {summary.partsRead < summary.partsTotal
          ? `Long document: only the first ${summary.partsRead} of ${summary.partsTotal} parts (about ${summary.charsRead.toLocaleString()} characters) were read.`
          : 'The whole text was read.'}{' '}
        Every quote above was found word for word in the document.
      </p>
    </div>
  );
}
