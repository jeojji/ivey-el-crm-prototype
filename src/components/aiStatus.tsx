// One place for how the app describes the AI in use, so every AI feature says honestly where text goes:
// the local model (nothing leaves the computer) or Microsoft 365 Copilot (text is sent to Microsoft).
import { Link } from 'react-router-dom';
import type { AiAvailability } from '../ai/client';

export const COPILOT_MODEL = 'Microsoft 365 Copilot';

/** "local AI" or "Copilot", for button labels such as "Summarize with …". */
export function aiName(a: AiAvailability): string {
  return a.state === 'available' && a.provider === 'copilot' ? 'Copilot' : 'local AI';
}

/** Where a saved result was made, from its stored model name. */
export function madeWhere(model: string): string {
  return model === COPILOT_MODEL ? 'by Microsoft 365 Copilot (Ivey’s Microsoft account)' : `by ${model} on this computer`;
}

/** "Reading … on this computer" / "… with Copilot". */
export function readingText(a: AiAvailability, what: string): string {
  return a.state === 'available' && a.provider === 'copilot' ? `Copilot is reading ${what}…` : `Reading ${what} on this computer…`;
}

/** The status sentence shown next to every AI button. */
export function AiWhere({ availability, noun, demoText }: { availability: AiAvailability; noun: string; demoText: string }) {
  const a = availability;
  if (a.state === 'checking') return <>Checking which AI is available…</>;
  if (a.state === 'demo') return <>{demoText}</>;
  if (a.state === 'unavailable')
    return <>AI is unavailable: {a.reason} <Link to="/ai-settings" className="font-medium text-ivey-700 hover:underline">AI settings</Link></>;
  if (a.provider === 'copilot')
    return (
      <>
        Uses <strong className="font-semibold">Microsoft 365 Copilot</strong>: the {noun} text is sent to Microsoft (Ivey’s account) to be read.
        Results are checked here and are proposals only. <Link to="/ai-settings" className="font-medium text-ivey-700 hover:underline">Change</Link>
      </>
    );
  return (
    <>
      Runs on this computer with <strong className="font-semibold">{a.model}</strong>. The {noun} never leaves this computer. Results are proposals only.{' '}
      <Link to="/ai-settings" className="font-medium text-ivey-700 hover:underline">Change</Link>
    </>
  );
}
