// Start an application from a document (PDF or Word), or attach a document to an existing application.
// The file is read on this computer. Local AI may suggest details, but Lauren chooses every link and
// confirms before anything is saved. The file and all new records are saved together, or not at all.
import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useData } from '../state/DataContext';
import { useToast } from '../state/ToastContext';
import { createId } from '../lib/id';
import { formatDate } from '../lib/dates';
import { fullName } from '../lib/selectors';
import { isValidEmail, isValidIsoDate } from '../lib/validation';
import { splitName, suggestCompanies, suggestContacts } from '../lib/email';
import { termLabel, termOptions } from '../lib/applications';
import { checkFile, readDocument, type ReadResult } from '../lib/documents';
import { APPLICATION_PROJECT_TYPES, APPLICATION_STAGES, DO_NOT_CONTACT, PROGRAMS, STAGE_MEANINGS, TERM_SEASONS } from '../lib/options';
import { emptyCompany, emptyContact, normalizeName } from '../import/plan';
import type { DocumentRecord } from '../types';
import type { BulkWrite } from '../data/repository';
import { Badge, Button, Card, PageHeader, SelectField, TextAreaField, TextField, picklist } from '../components/ui';
import { Icon } from '../components/Icon';
import { ConfirmDialog } from '../components/Modal';
import { AiAssist, type AiApply } from '../components/AiAssist';
import { Choice, StepError } from '../components/intake';
import { FilePicker, documentMeta } from '../components/documents';
import { CompanyFlags } from '../components/feedback';

type Step = 1 | 2 | 3;
const STEPS = ['Document', 'Contact & company', 'Application & save'];
const LAUNCH_REASON = 'The record you started from';

/**
 * Remounting (new key) clears everything for a fresh document: after "Discard", and whenever the
 * address changes (e.g. from attaching to one application to starting a new one), so a file chosen
 * for one never carries over to another.
 */
export function DocumentIntakePage() {
  const [run, setRun] = useState(0);
  const { pathname, search } = useLocation();
  return <DocumentIntake key={`${pathname}${search}#${run}`} onReset={() => setRun((n) => n + 1)} />;
}

function DocumentIntake({ onReset }: { onReset: () => void }) {
  const data = useData();
  const { companies, contacts, companyById, contactById, applicationById } = data;
  const { notify } = useToast();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [step, setStep] = useState<Step>(1);
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // Attach mode: adding a document to an application that already exists.
  const targetApp = applicationById.get(params.get('application') ?? '');

  // Step 1: the file
  const [file, setFile] = useState<File | null>(null);
  const [read, setRead] = useState<ReadResult | null>(null);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [docNotes, setDocNotes] = useState('');
  const [ackDuplicate, setAckDuplicate] = useState(false);
  const [aiMeta, setAiMeta] = useState<AiApply['meta'] | null>(null);

  // Step 2: who it's from
  const [partnerName, setPartnerName] = useState('');
  const [partnerEmail, setPartnerEmail] = useState('');
  const [contactChoice, setContactChoice] = useState('');
  const [otherContactId, setOtherContactId] = useState('');
  const [newContact, setNewContact] = useState({ firstName: '', lastName: '', email: '', jobTitle: '' });
  const [companyHint, setCompanyHint] = useState('');
  const [companyChoice, setCompanyChoice] = useState('');
  const [otherCompanyId, setOtherCompanyId] = useState('');
  const [newCompanyName, setNewCompanyName] = useState('');
  const [step2Seeded, setStep2Seeded] = useState(false);

  // Step 3: the application
  const [app, setApp] = useState({ title: '', scope: '', projectType: '', program: '', termSeason: '', termYear: '', confirmationDeadline: '', stage: 'Application submitted', notes: '' });
  const setAppField = (k: keyof typeof app) => (v: string) => setApp((a) => ({ ...a, [k]: v }));

  const launchContact = contactById.get(params.get('contact') ?? '');
  const launchCompany = companyById.get(params.get('company') ?? '') ?? (launchContact?.companyId ? companyById.get(launchContact.companyId) : undefined);
  const launchLabel = [launchCompany?.name, launchContact && fullName(launchContact)].filter(Boolean).join(' · ');

  const partner = useMemo(() => ({ name: partnerName.trim(), email: partnerEmail.trim().toLowerCase() }), [partnerName, partnerEmail]);
  const contactSuggestions = useMemo(() => {
    const found = suggestContacts(data.database, partner);
    return launchContact && !found.some((f) => f.contact.id === launchContact.id) ? [...found, { contact: launchContact, reason: LAUNCH_REASON }] : found;
  }, [data.database, partner, launchContact]);
  const contactId = contactChoice.startsWith('existing:') ? contactChoice.slice(9) : contactChoice === 'other' ? otherContactId : null;
  const chosenContact = contactId ? contactById.get(contactId) : undefined;
  const companySuggestions = useMemo(() => {
    const found = suggestCompanies(data.database, { companyName: companyHint, email: partner.email, contact: chosenContact });
    return launchCompany && !found.some((f) => f.company.id === launchCompany.id) ? [...found, { company: launchCompany, reason: LAUNCH_REASON }] : found;
  }, [data.database, companyHint, partner.email, chosenContact, launchCompany]);
  const companyId = companyChoice.startsWith('existing:') ? companyChoice.slice(9) : companyChoice === 'other' ? otherCompanyId : null;
  const chosenCompany = companyId ? companyById.get(companyId) : undefined;

  const duplicates = read ? data.documents.filter((d) => d.fileHash === read.fileHash) : [];

  // ------------------------------------------------------------ file

  async function chooseFile(f: File) {
    setFileError(null);
    setRead(null);
    setFile(null);
    setAckDuplicate(false);
    setAiMeta(null);
    const check = checkFile(f);
    if (!check.ok) return setFileError(check.message);
    setReading(true);
    try {
      const result = await readDocument(f, check.kind);
      setFile(f);
      setRead(result);
      setErrors([]);
    } catch {
      setFileError('This file couldn’t be opened. Check that it isn’t damaged, then try again.');
    } finally {
      setReading(false);
    }
  }

  /** Copies the suggestions Lauren selected into the form. Every field stays editable. */
  function applyAi(a: AiApply) {
    if (a.contactName !== undefined) setPartnerName(a.contactName);
    if (a.contactEmail !== undefined) setPartnerEmail(a.contactEmail);
    if (a.companyName !== undefined) setCompanyHint(a.companyName);
    if (a.contactJobTitle !== undefined) setNewContact((n) => ({ ...n, jobTitle: a.contactJobTitle! }));
    setApp((x) => ({
      ...x,
      ...(a.projectTitle !== undefined ? { title: a.projectTitle } : {}),
      ...(a.projectNeed !== undefined ? { scope: a.projectNeed } : {}),
      ...(a.projectType !== undefined ? { projectType: a.projectType } : {}),
      ...(a.termSeason !== undefined ? { termSeason: a.termSeason } : {}),
      ...(a.termYear !== undefined ? { termYear: a.termYear } : {}),
      ...(a.missingInformation?.length ? { notes: [x.notes.trim(), 'Missing information to ask about:', ...a.missingInformation.map((m) => `- ${m}`)].filter(Boolean).join('\n') } : {}),
    }));
    setAiMeta(a.meta);
    // Links are re-offered with the new details on the next step.
    setStep2Seeded(false);
  }

  // ------------------------------------------------------------ validation

  function validate(s: Step): string[] {
    const e: string[] = [];
    if (s === 1) {
      if (!file || !read) e.push('Choose the PDF or Word file first.');
    }
    if (s === 2) {
      if (partnerEmail.trim() && !isValidEmail(partnerEmail)) e.push('The contact’s email address doesn’t look right.');
      if (!contactChoice) e.push('Choose a contact, create a new one, or choose “Don’t link a contact”.');
      if (contactChoice === 'other' && !otherContactId) e.push('Pick the existing contact from the list.');
      if (contactChoice === 'new') {
        if (!newContact.firstName.trim() && !newContact.lastName.trim()) e.push('Enter at least a first or last name for the new contact.');
        if (newContact.email.trim() && !isValidEmail(newContact.email)) e.push('The new contact’s email address doesn’t look right.');
        const dup = newContact.email.trim() && contacts.find((c) => c.email.toLowerCase() === newContact.email.trim().toLowerCase());
        if (dup) e.push(`${fullName(dup)} already uses ${dup.email}. Choose them instead of creating a duplicate.`);
      }
      if (!companyChoice) e.push('Choose the company the application is from, or create it. An application needs a company.');
      if (companyChoice === 'other' && !otherCompanyId) e.push('Pick the existing company from the list.');
      if (companyChoice === 'new') {
        if (!newCompanyName.trim()) e.push('Enter the new company’s name.');
        const dup = companies.find((c) => normalizeName(c.name) === normalizeName(newCompanyName));
        if (newCompanyName.trim() && dup) e.push(`“${dup.name}” already exists. Choose it instead of creating a duplicate.`);
      }
    }
    if (s === 3) {
      if (!app.title.trim()) e.push('Give the application a short title.');
      if (Boolean(app.termSeason) !== Boolean(app.termYear)) e.push('Choose both the term and the year, or neither.');
      if (!isValidIsoDate(app.confirmationDeadline)) e.push('The participation confirmation deadline isn’t a valid date.');
    }
    if ((s === 3 || targetApp) && duplicates.length && !ackDuplicate) e.push('This exact file is already saved. Check it, and tick “Save anyway” if you still want a second copy.');
    return e;
  }

  function goTo(next: Step) {
    if (next > step) {
      const e = validate(step);
      setErrors(e);
      if (e.length) return;
    } else setErrors([]);
    if (next === 2 && !step2Seeded) {
      // Pre-select only certain matches: one contact with exactly this email address, and their company.
      const exact = contactSuggestions.filter((s) => s.reason === 'Same email address');
      if (exact.length === 1) {
        setContactChoice(`existing:${exact[0].contact.id}`);
        if (exact[0].contact.companyId) setCompanyChoice(`existing:${exact[0].contact.companyId}`);
      } else if (launchContact || launchCompany) {
        if (launchContact && !contactChoice) setContactChoice(`existing:${launchContact.id}`);
        if (launchCompany && !companyChoice) setCompanyChoice(`existing:${launchCompany.id}`);
      }
      setStep2Seeded(true);
    }
    setStep(next);
    window.scrollTo({ top: 0 });
  }

  function chooseContact(v: string) {
    setContactChoice(v);
    if (v === 'new' && !newContact.firstName && !newContact.lastName && !newContact.email) {
      setNewContact((n) => ({ ...splitName(partner.name), email: partner.email, jobTitle: n.jobTitle }));
    }
    const person = v.startsWith('existing:') ? contactById.get(v.slice(9)) : undefined;
    if (person?.companyId && !companyChoice) setCompanyChoice(`existing:${person.companyId}`);
  }

  function chooseCompany(v: string) {
    setCompanyChoice(v);
    if (v === 'new' && !newCompanyName) setNewCompanyName(companyHint.trim());
  }

  // ------------------------------------------------------------ save

  function documentInput(applicationId: string, docCompanyId: string): Omit<DocumentRecord, 'id' | 'createdAt' | 'updatedAt'> {
    return {
      applicationId,
      companyId: docCompanyId,
      fileName: file!.name,
      mimeType: read!.mimeType,
      fileKind: read!.fileKind,
      sizeBytes: file!.size,
      fileHash: read!.fileHash,
      pageCount: read!.pageCount,
      extractedText: read!.text,
      textStatus: read!.textStatus,
      notes: docNotes.trim(),
      ...(aiMeta ? { aiAssist: aiMeta } : {}),
      summary: null,
    };
  }

  async function saveToExisting() {
    const e = validate(1);
    if (!e.length && duplicates.length && !ackDuplicate) e.push('This exact file is already saved. Check it, and tick “Save anyway” if you still want a second copy.');
    setErrors(e);
    if (e.length || !targetApp) return;
    setSaving(true);
    const docId = createId();
    try {
      await data.saveBatchWithFile({ creates: { documents: [{ id: docId, input: documentInput(targetApp.id, targetApp.companyId) }] }, updates: {} }, docId, file!);
      notify(`“${file!.name}” added to ${targetApp.title}.`);
      navigate(`/documents/${docId}`);
    } catch (err) {
      notify(err instanceof Error ? `${err.message} Nothing was saved.` : 'Saving failed. Nothing was saved.', 'error');
      setSaving(false);
    }
  }

  async function saveNew() {
    const e = [...validate(2), ...validate(3)];
    setErrors(e);
    if (e.length) return;
    setSaving(true);
    const now = new Date().toISOString();
    const ids = { company: createId(), contact: createId(), app: createId(), doc: createId() };
    const finalCompanyId = companyChoice === 'new' ? ids.company : companyId!;
    const finalContactId = contactChoice === 'new' ? ids.contact : contactId;
    const batch: BulkWrite = {
      creates: {
        companies: companyChoice === 'new' ? [{ id: ids.company, input: { ...emptyCompany(), name: newCompanyName.trim() } }] : [],
        contacts:
          contactChoice === 'new'
            ? [{ id: ids.contact, input: { ...emptyContact(), firstName: newContact.firstName.trim(), lastName: newContact.lastName.trim(), email: newContact.email.trim().toLowerCase(), jobTitle: newContact.jobTitle.trim(), companyId: finalCompanyId } }]
            : [],
        applications: [{
          id: ids.app,
          input: {
            title: app.title.trim(),
            companyId: finalCompanyId,
            primaryContactId: finalContactId,
            projectType: app.projectType,
            program: app.program,
            termSeason: app.termSeason,
            termYear: app.termYear ? Number(app.termYear) : null,
            scope: app.scope.trim(),
            confirmationDeadline: app.confirmationDeadline,
            stage: app.stage,
            notes: app.notes.trim(),
            stageHistory: [{ stage: app.stage, changedAt: now }],
          },
        }],
        documents: [{ id: ids.doc, input: documentInput(ids.app, finalCompanyId) }],
      },
      updates: {},
    };
    try {
      await data.saveBatchWithFile(batch, ids.doc, file!);
      notify(`Application “${app.title.trim()}” created with ${file!.name}.`);
      navigate(`/applications/${ids.app}`);
    } catch (err) {
      notify(err instanceof Error ? `${err.message} Nothing was saved.` : 'Saving failed. Nothing was saved.', 'error');
      setSaving(false);
    }
  }

  // ------------------------------------------------------------ render

  const years = termOptions();
  if (app.termYear && !years.includes(Number(app.termYear))) years.push(Number(app.termYear));
  const contactLabel = chosenContact ? fullName(chosenContact) : contactChoice === 'new' ? `${newContact.firstName} ${newContact.lastName}`.trim() : null;
  const companyLabel = chosenCompany ? chosenCompany.name : companyChoice === 'new' ? newCompanyName.trim() : null;

  const fileCard = file && read && (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-neutral-200 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-neutral-600"><Icon name="file" className="h-5 w-5" /></span>
          <div className="min-w-0">
            <p className="text-sm font-medium break-words text-neutral-950">{file.name}</p>
            <p className="text-xs text-neutral-600">{documentMeta({ fileKind: read.fileKind, sizeBytes: file.size, pageCount: read.pageCount })}{read.textStatus === 'ok' && ` · ${read.text.length.toLocaleString()} characters of text`}</p>
          </div>
        </div>
        <Button size="sm" variant="secondary" onClick={() => { setFile(null); setRead(null); setAiMeta(null); }}>Choose a different file</Button>
      </div>
      {read.notes.map((n) => (
        <p key={n} role="note" className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />{n}</p>
      ))}
      {duplicates.length > 0 && (
        <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          <p className="font-medium">This exact file is already saved:</p>
          <ul className="mt-1 list-disc pl-5">
            {duplicates.map((d) => (
              <li key={d.id}>
                <Link to={`/documents/${d.id}`} className="font-medium text-ivey-800 underline">{d.fileName}</Link>, added {formatDate(d.createdAt)}
                {d.applicationId && applicationById.get(d.applicationId) ? ` to ${applicationById.get(d.applicationId)!.title}` : ''}
              </li>
            ))}
          </ul>
          <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={ackDuplicate} onChange={(e) => setAckDuplicate(e.target.checked)} className="h-4 w-4 accent-ivey-700" />Save anyway (keep a second copy)</label>
        </div>
      )}
      {read.textStatus === 'ok' && (
        <details className="rounded-lg border border-neutral-200">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium text-neutral-900">Text read from the file</summary>
          <pre className="max-h-96 overflow-auto border-t border-neutral-100 px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-neutral-800">{read.text}</pre>
        </details>
      )}
      <TextAreaField label="Your notes about the document (optional)" value={docNotes} onChange={setDocNotes} rows={2} placeholder="e.g. Received by email from the partner on Oct 3" />
    </div>
  );

  // ----- attach to an existing application
  if (params.get('application')) {
    if (!targetApp) {
      return (
        <Card>
          <p className="text-sm text-neutral-700">That application no longer exists. <Link to="/applications" className="font-medium text-ivey-700 hover:underline">Back to applications</Link></p>
        </Card>
      );
    }
    return (
      <>
        <PageHeader
          back={{ to: `/applications/${targetApp.id}`, label: targetApp.title }}
          title="Add document"
          description={`Attach a PDF or Word file to “${targetApp.title}”${companyById.get(targetApp.companyId) ? ` (${companyById.get(targetApp.companyId)!.name})` : ''}. It's kept with the application for reference, and the local AI can summarize it for briefs.`}
        />
        <StepError messages={errors} />
        <Card className="max-w-3xl">
          {reading ? <p role="status" className="py-10 text-center text-sm text-neutral-700">Reading the file on this computer…</p> : fileCard || <FilePicker onFile={chooseFile} />}
          {fileError && <p role="alert" className="mt-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{fileError}</p>}
          <div className="mt-5 flex justify-end gap-2 border-t border-neutral-100 pt-4">
            <Link to={`/applications/${targetApp.id}`} className="inline-flex items-center rounded-md border border-neutral-300 bg-white px-3.5 py-2 text-sm font-medium text-neutral-800 shadow-xs hover:bg-neutral-50">Cancel</Link>
            <Button onClick={saveToExisting} disabled={!read || saving}>{saving ? 'Saving…' : 'Save document'}</Button>
          </div>
        </Card>
      </>
    );
  }

  // ----- new application from a document
  return (
    <>
      <PageHeader
        back={{ to: '/applications', label: 'Applications' }}
        title="New application from a document"
        description="Add the application form or proposal a partner sent (PDF or Word). Check who it's from and fill in the application. The document is saved with the application for reference. Nothing is saved until you confirm."
        actions={(step > 1 || file) && <Button variant="secondary" icon="x" onClick={() => setConfirmDiscard(true)}>Discard and start over</Button>}
      />
      <ConfirmDialog
        open={confirmDiscard}
        title="Discard this document?"
        message="Everything entered on this page is cleared. Nothing has been saved yet."
        confirmLabel="Discard"
        onConfirm={() => { setConfirmDiscard(false); onReset(); window.scrollTo({ top: 0 }); }}
        onCancel={() => setConfirmDiscard(false)}
      />

      <ol className="mb-6 flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((label, i) => {
          const n = (i + 1) as Step;
          return (
            <li key={label} aria-current={n === step ? 'step' : undefined}
              className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium ring-1 ring-inset ${n === step ? 'bg-ivey-700 text-white ring-ivey-700' : n < step ? 'bg-ivey-50 text-ivey-800 ring-ivey-200' : 'bg-white text-neutral-500 ring-neutral-200'}`}>
              <span className="tabular-nums">{n}</span>{label}
            </li>
          );
        })}
      </ol>

      {launchLabel && step < 3 && (
        <p className="mb-4 flex items-center gap-2 text-sm text-neutral-700">
          <Icon name="info" className="h-4 w-4 shrink-0 text-ivey-700" />
          Started from <strong className="font-semibold">{launchLabel}</strong>. It's pre-selected in the next step, where you confirm or change it.
        </p>
      )}
      <StepError messages={errors} />

      {step === 1 && (
        <div className="max-w-4xl space-y-6">
          <Card>
            {reading ? <p role="status" className="py-10 text-center text-sm text-neutral-700">Reading the file on this computer…</p> : fileCard || <FilePicker onFile={chooseFile} />}
            {fileError && <p role="alert" className="mt-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{fileError}</p>}
          </Card>
          {read?.textStatus === 'ok' && file && (
            <AiAssist
              input={{ originalText: read.text, subject: '', fromName: '', fromEmail: '', to: '', date: '', forwardedTicked: false, direction: 'received', sourceKind: 'document', fileName: file.name }}
              onApply={applyAi}
            />
          )}
          <div className="flex justify-end">
            <Button onClick={() => goTo(2)} disabled={!read}>Continue</Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <Card title="Partner contact">
            <p className="mb-3 text-sm text-neutral-700">Who at the partner sent or is named in the document? Leave blank if unknown.</p>
            <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TextField label="Name in the document" value={partnerName} onChange={setPartnerName} placeholder="Type it to look for matches" />
              <TextField label="Email in the document" type="email" value={partnerEmail} onChange={setPartnerEmail} />
            </div>
            <div className="space-y-2" role="radiogroup" aria-label="Contact">
              {contactSuggestions.map(({ contact: c, reason }) => (
                <Choice key={c.id} name="contact" value={`existing:${c.id}`} checked={contactChoice === `existing:${c.id}`} onSelect={chooseContact}
                  title={<span className="flex flex-wrap items-center gap-2">{fullName(c)} <Badge className={reason === 'Same email address' || reason === LAUNCH_REASON ? 'bg-ivey-50 text-ivey-800 ring-ivey-200' : 'bg-amber-50 text-amber-900 ring-amber-300'}>{reason}</Badge>{c.priority === DO_NOT_CONTACT && <Badge className="bg-red-50 text-red-800 ring-red-300">Do Not Contact</Badge>}</span>}
                  detail={[c.email, c.companyId ? companyById.get(c.companyId)?.name : 'No company'].filter(Boolean).join(' · ')} />
              ))}
              <Choice name="contact" value="other" checked={contactChoice === 'other'} onSelect={chooseContact} title="Choose another existing contact">
                <SelectField label="Contact" value={otherContactId} onChange={(v) => { setOtherContactId(v); const p = contactById.get(v); if (p?.companyId && !companyChoice) setCompanyChoice(`existing:${p.companyId}`); }}
                  options={[{ value: '', label: 'Choose…' }, ...[...contacts].sort((a, b) => fullName(a).localeCompare(fullName(b))).map((c) => ({ value: c.id, label: `${fullName(c)}${c.email ? ` · ${c.email}` : ''}` }))]} />
              </Choice>
              <Choice name="contact" value="new" checked={contactChoice === 'new'} onSelect={chooseContact} title="Create a new contact" detail="Filled from the details above. Check them, and leave anything unknown blank.">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <TextField label="First name" value={newContact.firstName} onChange={(v) => setNewContact((n) => ({ ...n, firstName: v }))} />
                  <TextField label="Last name" value={newContact.lastName} onChange={(v) => setNewContact((n) => ({ ...n, lastName: v }))} />
                  <TextField label="Email" type="email" value={newContact.email} onChange={(v) => setNewContact((n) => ({ ...n, email: v }))} />
                  <TextField label="Job title" value={newContact.jobTitle} onChange={(v) => setNewContact((n) => ({ ...n, jobTitle: v }))} />
                </div>
                <p className="mt-3 text-xs text-neutral-500">They'll be linked to the company you choose on the right.</p>
              </Choice>
              <Choice name="contact" value="none" checked={contactChoice === 'none'} onSelect={chooseContact} title="Don't link a contact" detail="The application will have no primary contact for now." />
            </div>
          </Card>

          <Card title="Company">
            <TextField label="Organization named in the document" value={companyHint} onChange={setCompanyHint} placeholder="Type it to look for matches" />
            <div className="mt-4 space-y-2" role="radiogroup" aria-label="Company">
              {companySuggestions.map(({ company: c, reason }) => (
                <Choice key={c.id} name="company" value={`existing:${c.id}`} checked={companyChoice === `existing:${c.id}`} onSelect={chooseCompany}
                  title={<span className="flex flex-wrap items-center gap-2">{c.name} <Badge className={reason === 'Same name' || reason.startsWith('The contact') || reason === LAUNCH_REASON ? 'bg-ivey-50 text-ivey-800 ring-ivey-200' : 'bg-amber-50 text-amber-900 ring-amber-300'}>{reason}</Badge></span>}
                  detail={[c.industry, c.address.city].filter(Boolean).join(' · ') || undefined} />
              ))}
              <Choice name="company" value="other" checked={companyChoice === 'other'} onSelect={chooseCompany} title="Choose another existing company">
                <SelectField label="Company" value={otherCompanyId} onChange={setOtherCompanyId}
                  options={[{ value: '', label: 'Choose…' }, ...[...companies].sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({ value: c.id, label: c.name }))]} />
              </Choice>
              <Choice name="company" value="new" checked={companyChoice === 'new'} onSelect={chooseCompany} title="Create a new company" detail="Only the name is saved. Add other details later on the company profile.">
                <TextField label="Company name" value={newCompanyName} onChange={setNewCompanyName} />
              </Choice>
            </div>
            {chosenContact && companyId && chosenContact.companyId && chosenContact.companyId !== companyId && (
              <p className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-950">
                {fullName(chosenContact)} is at {companyById.get(chosenContact.companyId)?.name}. The application will be with {chosenCompany?.name}, and the contact's own company won't change.
              </p>
            )}
            {companyId && <div className="mt-4"><CompanyFlags companyId={companyId} context="new-application" /></div>}
          </Card>

          <div className="flex justify-between xl:col-span-2">
            <Button variant="secondary" onClick={() => goTo(1)}>Back</Button>
            <Button onClick={() => goTo(3)}>Continue</Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="max-w-4xl space-y-6">
          <Card title="Application">
            <p className="mb-4 text-sm text-neutral-700">
              For <strong className="font-semibold">{companyLabel}</strong>{contactLabel ? <>, with <strong className="font-semibold">{contactLabel}</strong> as primary contact</> : ''}. Leave anything the document doesn't say blank.
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TextField className="sm:col-span-2" label="Title" required value={app.title} onChange={setAppField('title')} placeholder="e.g. Customer churn prediction" />
              <TextAreaField className="sm:col-span-2" label="Scope / description" value={app.scope} onChange={setAppField('scope')} rows={4} placeholder="What the partner wants the students to work on" />
              <SelectField label="Project type" value={app.projectType} onChange={setAppField('projectType')} options={picklist(APPLICATION_PROJECT_TYPES)} />
              <SelectField label="Program" value={app.program} onChange={setAppField('program')} options={picklist(PROGRAMS)} />
              <div className="grid grid-cols-2 gap-2">
                <SelectField label="Term" value={app.termSeason} onChange={setAppField('termSeason')} options={picklist(TERM_SEASONS, 'Not set')} />
                <SelectField label="Year" value={app.termYear} onChange={setAppField('termYear')} options={[{ value: '', label: 'Not set' }, ...years.sort().map((y) => ({ value: String(y), label: String(y) }))]} />
              </div>
              <TextField label="Participation confirmation deadline" type="date" value={app.confirmationDeadline} onChange={setAppField('confirmationDeadline')} />
              <SelectField className="sm:col-span-2" label="Stage" value={app.stage} onChange={setAppField('stage')}
                options={APPLICATION_STAGES.map((s) => ({ value: s, label: `${s}: ${STAGE_MEANINGS[s]}` }))}
                hint="A partner's application form usually means “Application submitted”. Change it if not." />
              <TextAreaField className="sm:col-span-2" label="Notes" value={app.notes} onChange={setAppField('notes')} rows={3} />
            </div>
          </Card>

          <Card title="Review">
            <ul className="space-y-1.5 text-sm text-neutral-800">
              <li><span className="text-neutral-500">Document:</span> {file?.name} ({read && documentMeta({ fileKind: read.fileKind, sizeBytes: file!.size, pageCount: read.pageCount })}), saved with the application</li>
              <li><span className="text-neutral-500">Company:</span> {companyLabel}{companyChoice === 'new' && <Badge className="ml-2 bg-ivey-50 text-ivey-800 ring-ivey-200">new</Badge>}</li>
              <li><span className="text-neutral-500">Primary contact:</span> {contactLabel || 'None'}{contactChoice === 'new' && <Badge className="ml-2 bg-ivey-50 text-ivey-800 ring-ivey-200">new</Badge>}</li>
              <li><span className="text-neutral-500">Application:</span> {app.title.trim() || '(no title yet)'} · {app.stage}{termLabel({ termSeason: app.termSeason, termYear: app.termYear ? Number(app.termYear) : null }) && ` · ${termLabel({ termSeason: app.termSeason, termYear: app.termYear ? Number(app.termYear) : null })}`}</li>
              {aiMeta && <li className="text-xs text-neutral-600">Some details were suggested by local AI ({aiMeta.model}) and checked by you.</li>}
            </ul>
            {duplicates.length > 0 && (
              <label className="mt-3 flex items-center gap-2 text-sm text-amber-950"><input type="checkbox" checked={ackDuplicate} onChange={(e) => setAckDuplicate(e.target.checked)} className="h-4 w-4 accent-ivey-700" />This exact file is already saved. Save anyway.</label>
            )}
            <p className="mt-3 text-xs text-neutral-500">Everything is saved together, or nothing is. Stored in this browser only (prototype storage, not shared).</p>
          </Card>

          <div className="flex justify-between">
            <Button variant="secondary" onClick={() => goTo(2)}>Back</Button>
            <Button onClick={saveNew} disabled={saving}>{saving ? 'Saving…' : 'Create application'}</Button>
          </div>
        </div>
      )}
    </>
  );
}
