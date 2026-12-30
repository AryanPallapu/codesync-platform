'use client';

import { Moon, Sun, X } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useEffect, useRef, type ReactNode } from 'react';
import { errorMessage } from '@/lib/api';

/** Two cursors, one line. */
export function Wordmark() {
  return (
    <span className="inline-flex items-center gap-1.5 text-lg font-bold tracking-tight">
      <svg viewBox="0 0 22 22" className="size-5" aria-hidden>
        <path d="M6 2v18" stroke="#e4572e" strokeWidth="3" strokeLinecap="round" />
        <path d="M16 2v18" stroke="#2e86ab" strokeWidth="3" strokeLinecap="round" />
      </svg>
      CodeSync
    </span>
  );
}

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <button
      type="button"
      className="icon-button"
      aria-label="Switch between light and dark"
      title="Switch between light and dark"
      onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
    >
      {/* Chosen in CSS, because the server does not know the theme. */}
      <Moon className="size-5 dark:hidden" aria-hidden />
      <Sun className="hidden size-5 dark:block" aria-hidden />
    </button>
  );
}

export function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-bad">
      {errorMessage(error)}
    </p>
  );
}

export function Dialog({
  title,
  wide = false,
  onClose,
  children,
}: {
  title: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={`m-auto max-h-[90dvh] w-[calc(100%-2rem)] rounded-lg border border-line bg-page p-0 text-text ${wide ? 'max-w-5xl' : 'max-w-md'}`}
    >
      <div className="p-5">
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 id="dialog-title" className="text-xl font-bold">
            {title}
          </h2>
          <button type="button" className="icon-button -mr-2" aria-label="Close" onClick={onClose}>
            <X className="size-5" aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function Field({
  label,
  hint,
  ...input
}: { label: string; hint?: string } & React.ComponentProps<'input'>) {
  return (
    <label className="block">
      <span className="mb-1 block font-semibold">{label}</span>
      <input className="field" {...input} />
      {hint && <span className="mt-1 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

export function Avatar({ name, color, title }: { name: string; color: string; title?: string }) {
  return (
    <span
      title={title ?? name}
      className="inline-flex size-7 items-center justify-center rounded-full border-2 border-page text-xs font-bold text-white"
      style={{ background: color }}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
