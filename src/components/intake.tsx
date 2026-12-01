// Shared pieces for the step-by-step intake pages (Add email, application from a document).
import type { ReactNode } from 'react';
import { Icon } from './Icon';

/** A selectable option card used for every "choose one" decision. */
export function Choice({ name, value, checked, onSelect, title, detail, children }: {
  name: string;
  value: string;
  checked: boolean;
  onSelect: (v: string) => void;
  title: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={`rounded-lg border ${checked ? 'border-ivey-700 bg-ivey-50/50' : 'border-neutral-200 bg-white'}`}>
      <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
        <input type="radio" name={name} value={value} checked={checked} onChange={() => onSelect(value)} className="mt-1 accent-ivey-700" />
        <span className="min-w-0">
          <span className="block text-sm font-medium text-neutral-900">{title}</span>
          {detail && <span className="mt-0.5 block text-xs text-neutral-600">{detail}</span>}
        </span>
      </label>
      {checked && children && <div className="border-t border-neutral-200 px-4 py-4">{children}</div>}
    </div>
  );
}

export function StepError({ messages }: { messages: string[] }) {
  if (!messages.length) return null;
  return (
    <div role="alert" className="mb-5 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
      {messages.map((m) => (
        <p key={m} className="flex items-start gap-2"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />{m}</p>
      ))}
    </div>
  );
}

