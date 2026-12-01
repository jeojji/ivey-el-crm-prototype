// Reading uploaded documents (PDF, Word .docx) in the browser. Nothing is uploaded anywhere:
// the PDF and Word readers are bundled with the app and run on this computer.
// The text read here is stored once (DocumentRecord.extractedText) and never edited.
import type { DocumentRecord } from '../types';
import type { BriefSource } from '../ai/brief';
import { DOCUMENT_SUMMARY_MAX_PARTS, MAX_SOURCE_CHARS } from '../ai/brief';
import { formatDate } from './dates';

export const ACCEPTED_FILES = '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const TEXT_STATUS_LABELS: Record<string, string> = {
  ok: 'Text read',
  'no-text': 'No text found',
  failed: 'Text couldn’t be read',
};

export interface ReadResult {
  fileKind: 'pdf' | 'docx';
  mimeType: string;
  text: string;
  pageCount: number | null;
  textStatus: 'ok' | 'no-text' | 'failed';
  fileHash: string;
  /** Plain-language notes shown before saving. */
  notes: string[];
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** Which kind of file this is, or a plain-language reason it can't be used. */
export function checkFile(file: File): { ok: true; kind: 'pdf' | 'docx' } | { ok: false; message: string } {
  const name = file.name.toLowerCase();
  if (file.size === 0) return { ok: false, message: 'This file is empty.' };
  if (file.size > MAX_FILE_BYTES) return { ok: false, message: `This file is ${formatBytes(file.size)}. The prototype accepts files up to ${formatBytes(MAX_FILE_BYTES)}.` };
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return { ok: true, kind: 'pdf' };
  if (name.endsWith('.docx') || file.type === DOCX_MIME) return { ok: true, kind: 'docx' };
  if (name.endsWith('.doc')) return { ok: false, message: 'This is an older Word file (.doc). Open it in Word, choose File → Save As → Word Document (.docx), then add the .docx file.' };
  return { ok: false, message: 'Only PDF (.pdf) and Word (.docx) files can be added.' };
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Not a secure page (e.g. opened by network address): a simpler fingerprint is enough to spot duplicates.
  const view = new Uint8Array(bytes);
  let h = 5381;
  for (let i = 0; i < view.length; i++) h = ((h << 5) + h + view[i]) | 0;
  return `djb2-${(h >>> 0).toString(16)}-${view.length}`;
}

/** Tidies extracted text without changing its words: line endings, trailing spaces, long runs of blank lines. */
function tidy(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function pdfText(data: ArrayBuffer): Promise<{ text: string; pageCount: number }> {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  // Scripts and fonts in the PDF are never run or loaded; only the text is read.
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false, disableFontFace: true, enableXfa: false }).promise;
  const pages: string[] = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let out = '';
      for (const item of content.items) {
        if (!('str' in item)) continue;
        out += item.str;
        if (item.hasEOL) out += '\n';
        else if (item.str && !out.endsWith(' ')) out += ' ';
      }
      pages.push(doc.numPages > 1 ? `[Page ${n}]\n${tidy(out.replace(/ +/g, ' '))}` : tidy(out.replace(/ +/g, ' ')));
    }
    return { text: pages.join('\n\n'), pageCount: doc.numPages };
  } finally {
    void doc.destroy();
  }
}

async function docxText(data: ArrayBuffer): Promise<string> {
  const mammoth = (await import('mammoth/mammoth.browser.js')).default;
  const result = await mammoth.extractRawText({ arrayBuffer: data });
  return result.value;
}

/** Reads a chosen file: its text, page count and fingerprint. Never throws for unreadable text. */
export async function readDocument(file: File, kind: 'pdf' | 'docx'): Promise<ReadResult> {
  const data = await file.arrayBuffer();
  const fileHash = await sha256(data);
  const mimeType = kind === 'pdf' ? 'application/pdf' : DOCX_MIME;
  const notes: string[] = [];
  let text = '';
  let pageCount: number | null = null;
  let textStatus: ReadResult['textStatus'] = 'ok';
  try {
    if (kind === 'pdf') {
      const r = await pdfText(data.slice(0));
      text = tidy(r.text);
      pageCount = r.pageCount;
    } else {
      text = tidy(await docxText(data.slice(0)));
    }
    if (text.replace(/\[Page \d+\]/g, '').replace(/\s+/g, '').length < 20) {
      textStatus = 'no-text';
      text = '';
      notes.push(
        kind === 'pdf'
          ? 'No text could be found in this PDF. It may be a scan (pictures of pages). The file can still be saved and viewed, but the AI can’t read it. Reading scanned pages (OCR) isn’t built.'
          : 'No text could be found in this Word file. It can still be saved and viewed, but the AI can’t read it.',
      );
    }
  } catch (err) {
    textStatus = 'failed';
    text = '';
    const locked = err instanceof Error && /password/i.test(err.name + err.message);
    notes.push(
      locked
        ? 'This PDF is password-protected, so its text can’t be read. Save an unprotected copy if you want the AI to read it. The file can still be saved.'
        : 'The text of this file couldn’t be read (it may be damaged or in an unusual format). The file can still be saved, but the AI can’t read it.',
    );
  }
  return { fileKind: kind, mimeType, text, pageCount, textStatus, fileHash, notes };
}

/**
 * Word file as HTML for the viewer. Only plain formatting is kept: scripts, styles, frames and
 * event handlers are removed, links must be web or email links, and images must be embedded.
 */
export async function docxToSafeHtml(file: Blob): Promise<string> {
  const mammoth = (await import('mammoth/mammoth.browser.js')).default;
  const { value } = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
  const doc = new DOMParser().parseFromString(`<div>${value}</div>`, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,link,meta,form,input,button,svg,math').forEach((el) => el.remove());
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || name === 'style' || name === 'srcset') el.removeAttribute(attr.name);
      else if (name === 'href' && !/^(https?:|mailto:|#)/.test(val)) el.removeAttribute(attr.name);
      else if (name === 'src' && !/^data:image\/(png|jpe?g|gif|webp);/.test(val)) el.removeAttribute(attr.name);
    }
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
  });
  return doc.body.firstElementChild?.innerHTML ?? '';
}

// ------------------------------------------------------------------ text for the local AI

/** Splits the text into parts of at most `max` characters, at paragraph or line breaks where possible. */
export function splitIntoParts(text: string, max = MAX_SOURCE_CHARS - 100): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf('. ', max) + 1;
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** The document as numbered parts S1…Sn for a summary, within the model's reading budget. */
export function summarySources(doc: DocumentRecord): { sources: BriefSource[]; partsTotal: number; charsRead: number } {
  const parts = splitIntoParts(doc.extractedText);
  const used = parts.slice(0, DOCUMENT_SUMMARY_MAX_PARTS);
  return {
    sources: used.map((text, i) => ({
      id: `S${i + 1}`,
      kind: 'document',
      recordId: doc.id,
      label: `${doc.fileName} · part ${i + 1} of ${parts.length}`,
      text,
      updatedAt: doc.updatedAt,
    })),
    partsTotal: parts.length,
    charsRead: used.reduce((n, t) => n + t.length, 0),
  };
}

/**
 * The document as one brief source: the passages its verified summary quoted (the document's own
 * words), then as much of the beginning of the text as fits.
 */
export function documentBriefText(doc: DocumentRecord): string {
  const head = `Document “${doc.fileName}”, added ${formatDate(doc.createdAt)}${doc.pageCount ? `, ${doc.pageCount} page${doc.pageCount === 1 ? '' : 's'}` : ''}.`;
  if (doc.textStatus !== 'ok' || !doc.extractedText) return `${head}\nIts text couldn’t be read (no text in the file).`;
  const quotes = doc.summary
    ? [...new Set([...doc.summary.content.summary, ...doc.summary.content.commitments, ...doc.summary.content.outstandingQuestions].flatMap((f) => f.citations.map((c) => c.quote)))]
    : [];
  const budget = MAX_SOURCE_CHARS - 200;
  let out = head;
  if (quotes.length) out += `\nKey passages quoted from the document:\n${quotes.map((q) => `- “${q}”`).join('\n')}`;
  const room = budget - out.length - 40;
  if (room > 300) {
    const start = doc.extractedText.length > room ? `${doc.extractedText.slice(0, room)}\n[…the rest of the document isn’t included]` : doc.extractedText;
    out += `\nDocument text:\n${start}`;
  }
  return out;
}
