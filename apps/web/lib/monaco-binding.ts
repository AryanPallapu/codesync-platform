import type { Presence } from '@codesync/shared';
import type { editor, IDisposable, Selection } from 'monaco-editor';
import type { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';

type Monaco = typeof import('monaco-editor');

/** A selection anchored to characters rather than offsets, as sent to other people. */
interface SharedSelection {
  anchor: Y.RelativePosition;
  head: Y.RelativePosition;
}
type State = Presence & { selection?: SharedSelection | null };

/**
 * Keeps one Monaco editor and one Y.Text identical, and shows other people's cursors.
 *
 * Undo goes through Yjs, so that it only reverts your own changes.
 */
export class MonacoBinding {
  private readonly model: editor.ITextModel;
  private readonly decorations: editor.IEditorDecorationsCollection;
  private readonly undo: Y.UndoManager;
  private readonly disposables: IDisposable[] = [];
  private readonly doc: Y.Doc;
  private applyingRemote = false;
  private restore: { selection: SharedSelection; reversed: boolean } | null = null;

  constructor(
    private readonly monaco: Monaco,
    private readonly instance: editor.IStandaloneCodeEditor,
    private readonly text: Y.Text,
    private readonly awareness: Awareness,
  ) {
    this.doc = text.doc!;
    this.model = instance.getModel()!;
    // Offsets only line up if both sides count a line break as one character.
    this.model.setEOL(monaco.editor.EndOfLineSequence.LF);
    this.applyingRemote = true;
    this.model.setValue(text.toJSON());
    this.applyingRemote = false;

    this.decorations = instance.createDecorationsCollection();
    this.undo = new Y.UndoManager(text, { trackedOrigins: new Set([this]) });
    this.doc.on('beforeAllTransactions', this.rememberSelection);
    text.observe(this.applyToEditor);
    awareness.on('change', this.renderCursors);
    this.disposables.push(
      this.model.onDidChangeContent(this.applyToText),
      instance.onDidChangeCursorSelection(this.shareSelection),
      this.addUndoAction('undo', monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ),
      this.addUndoAction(
        'redo',
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ,
        monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY,
      ),
    );
    this.shareSelection();
    this.renderCursors();
  }

  destroy(): void {
    this.disposables.forEach((d) => d.dispose());
    this.doc.off('beforeAllTransactions', this.rememberSelection);
    this.text.unobserve(this.applyToEditor);
    this.awareness.off('change', this.renderCursors);
    this.undo.destroy();
    this.decorations.clear();
  }

  private readonly applyToText = (event: editor.IModelContentChangedEvent): void => {
    if (this.applyingRemote) return;
    this.doc.transact(() => {
      // Offsets refer to the text before the event, so work backwards.
      const changes = [...event.changes].sort((a, b) => b.rangeOffset - a.rangeOffset);
      for (const { rangeOffset, rangeLength, text } of changes) {
        this.text.delete(rangeOffset, rangeLength);
        this.text.insert(rangeOffset, text);
      }
    }, this);
  };

  private readonly applyToEditor = (event: Y.YTextEvent, transaction: Y.Transaction): void => {
    if (transaction.origin === this) return;
    let offset = 0;
    this.applyingRemote = true;
    for (const { retain, insert, delete: removed } of event.delta) {
      if (retain) offset += retain;
      const start = this.model.getPositionAt(offset);
      if (typeof insert === 'string') {
        this.model.applyEdits([{ range: this.range(start, start), text: insert }]);
        offset += insert.length;
      } else if (removed) {
        const end = this.model.getPositionAt(offset + removed);
        this.model.applyEdits([{ range: this.range(start, end), text: '' }]);
      }
    }
    this.applyingRemote = false;
    this.restoreSelection();
    this.renderCursors();
  };

  private readonly rememberSelection = (): void => {
    const selection = this.instance.getSelection();
    this.restore = selection && {
      selection: this.toShared(selection),
      reversed: selection.getDirection() === this.monaco.SelectionDirection.RTL,
    };
  };

  private restoreSelection(): void {
    if (!this.restore || !this.instance.hasTextFocus()) return;
    const anchor = this.positionOf(this.restore.selection.anchor);
    const head = this.positionOf(this.restore.selection.head);
    if (!anchor || !head) return;
    this.instance.setSelection(
      new this.monaco.Selection(anchor.lineNumber, anchor.column, head.lineNumber, head.column),
    );
  }

  private readonly shareSelection = (): void => {
    const selection = this.instance.getSelection();
    if (!selection || this.applyingRemote || !this.awareness.getLocalState()) return;
    this.awareness.setLocalStateField('selection', this.toShared(selection));
  };

  private readonly renderCursors = (): void => {
    const next: editor.IModelDeltaDecoration[] = [];
    for (const [clientId, state] of this.awareness.getStates() as Map<number, State>) {
      if (clientId === this.doc.clientID || !state.user || !state.selection) continue;
      // Positions in another file resolve to another text and are skipped.
      const anchor = this.positionOf(state.selection.anchor);
      const head = this.positionOf(state.selection.head);
      if (!anchor || !head) continue;
      const person = personClass(state.user);
      const [start, end] = anchor.isBefore(head) ? [anchor, head] : [head, anchor];
      next.push({
        range: this.range(start, end),
        options: { className: `remote-selection ${person}` },
      });
      const below = head.lineNumber === 1 ? 'remote-cursor-below' : '';
      next.push({
        range: this.range(head, head),
        options: { beforeContentClassName: `remote-cursor ${below} ${person}` },
      });
    }
    this.decorations.set(next);
  };

  private toShared(selection: Selection): SharedSelection {
    const at = (line: number, column: number) =>
      Y.createRelativePositionFromTypeIndex(
        this.text,
        this.model.getOffsetAt({ lineNumber: line, column }),
      );
    return {
      anchor: at(selection.selectionStartLineNumber, selection.selectionStartColumn),
      head: at(selection.positionLineNumber, selection.positionColumn),
    };
  }

  private positionOf(relative: Y.RelativePosition) {
    const absolute = Y.createAbsolutePositionFromRelativePosition(relative, this.doc);
    return absolute?.type === this.text ? this.model.getPositionAt(absolute.index) : null;
  }

  private range(
    start: { lineNumber: number; column: number },
    end: { lineNumber: number; column: number },
  ) {
    return new this.monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column);
  }

  private addUndoAction(kind: 'undo' | 'redo', ...keybindings: number[]): IDisposable {
    return this.instance.addAction({
      id: `codesync.${kind}`,
      label: kind === 'undo' ? 'Undo my change' : 'Redo my change',
      keybindings,
      run: () => void this.undo[kind](),
    });
  }
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Monaco styles decorations by class name, so each person gets a generated class. */
function personClass({ id, name, color }: Presence['user']): string {
  const className = `person-${id.replace(/[^a-z0-9-]/gi, '')}`;
  if (!document.getElementById(className)) {
    const style = document.createElement('style');
    style.id = className;
    // The name comes from another person: JSON quoting plus these escapes keep it inside
    // the CSS string, whatever it contains.
    const content = JSON.stringify(name).replace(
      /[\\<>]/g,
      (c) => `\\${c.charCodeAt(0).toString(16)} `,
    );
    const safeColor = HEX_COLOR.test(color) ? color : '#56617c';
    style.textContent = `.${className} { --person: ${safeColor}; --person-name: ${content}; }`;
    document.head.append(style);
  }
  return className;
}
