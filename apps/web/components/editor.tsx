'use client';

import MonacoEditor, { loader, type Monaco } from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import { useTheme } from 'next-themes';
import { useEffect, useState } from 'react';
import { MonacoBinding } from '@/lib/monaco-binding';
import type { Room } from '@/lib/use-room';

loader.config({ paths: { vs: '/monaco/vs' } });

export function defineThemes(monaco: Monaco): void {
  monaco.editor.defineTheme('codesync-light', {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: { 'editor.background': '#ffffff', 'editorLineNumber.foreground': '#8a94ab' },
  });
  monaco.editor.defineTheme('codesync-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#171d30',
      'editor.lineHighlightBorder': '#28324e',
      'editorLineNumber.foreground': '#7884a3',
    },
  });
}

export const useEditorTheme = () =>
  useTheme().resolvedTheme === 'dark' ? 'codesync-dark' : 'codesync-light';

export const editorFont = "'Atkinson Hyperlegible Mono Variable', ui-monospace, monospace";

/** One file, edited together. Mounted anew for each file. */
export function Editor({
  room,
  fileId,
  path,
  readOnly,
  onRun,
}: {
  room: Room;
  fileId: string;
  path: string;
  readOnly: boolean;
  onRun: () => void;
}) {
  const [mounted, setMounted] = useState<{
    instance: editor.IStandaloneCodeEditor;
    monaco: Monaco;
  } | null>(null);
  const theme = useEditorTheme();
  const { doc, client } = room;

  useEffect(() => {
    if (!mounted) return;
    const { monaco, instance } = mounted;
    const binding = new MonacoBinding(monaco, instance, doc.getText(fileId), client.awareness);
    return () => binding.destroy();
  }, [mounted, doc, client, fileId]);

  useEffect(() => {
    if (!mounted) return;
    const { KeyMod, KeyCode } = mounted.monaco;
    const action = mounted.instance.addAction({
      id: 'codesync.run',
      label: 'Run this file',
      keybindings: [KeyMod.CtrlCmd | KeyCode.Enter],
      run: onRun,
    });
    return () => action.dispose();
  }, [mounted, onRun]);

  return (
    <MonacoEditor
      // The extension decides the language; the id keeps models of different files apart.
      path={`${fileId}/${path}`}
      theme={theme}
      loading={<span className="text-muted">Loading the editor…</span>}
      beforeMount={defineThemes}
      onMount={(instance, monaco) => setMounted({ instance, monaco })}
      options={{
        readOnly,
        readOnlyMessage: { value: 'You can view this project. Ask its owner for edit access.' },
        fontFamily: editorFont,
        fontSize: 15,
        minimap: { enabled: false },
        automaticLayout: true,
        scrollBeyondLastLine: false,
        fixedOverflowWidgets: true,
        padding: { top: 14 },
        ariaLabel: `${path}, shared editor`,
      }}
    />
  );
}
