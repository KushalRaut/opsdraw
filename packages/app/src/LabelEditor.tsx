import { createContext, useContext, useEffect, useRef, useState } from 'react';

/** What is being edited in place: a node's label or a group's title, or a connection's label. */
export type EditTarget = { type: 'node'; id: string } | { type: 'edge'; id: string };

export interface LabelEditing {
  target: EditTarget | null;
  /** Called with each keystroke, so the inspector can follow along. */
  onDraft(value: string): void;
  /** Ends the edit: a value commits it, null cancels. `byKey` is Enter or Escape (not a blur). */
  onFinish(value: string | null, byKey: boolean): void;
}

export const LabelEditContext = createContext<LabelEditing>({
  target: null,
  onDraft: () => {},
  onFinish: () => {},
});

/** True when the canvas is editing this node or connection in place. */
export function useEditing(type: EditTarget['type'], id: string): boolean {
  const { target } = useContext(LabelEditContext);
  return target?.type === type && target.id === id;
}

/** A label as typed in the canvas or inspector: one line, without surrounding spaces. */
export const cleanLabelInput = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

/**
 * The text field drawn over a node or connection while its label is edited in place. Enter
 * commits, Escape cancels and moving focus elsewhere (a click outside) commits. Its keys stay
 * here: none of them reach the canvas shortcuts (Delete, arrows, Ctrl+A, Shift+1...).
 */
export function LabelInput({
  initial,
  className,
  ariaLabel,
}: {
  initial: string;
  className?: string;
  ariaLabel: string;
}) {
  const { onDraft, onFinish } = useContext(LabelEditContext);
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  /** Set once the edit has ended, so the blur that follows Enter or Escape does nothing. */
  const done = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
  }, []);

  const finish = (v: string | null, byKey: boolean) => {
    if (done.current) return;
    done.current = true;
    onFinish(v, byKey);
  };

  return (
    <input
      ref={ref}
      // nodrag/nopan/nowheel: React Flow leaves pointer and wheel input in the field alone.
      className={`label-input nodrag nopan nowheel${className ? ` ${className}` : ''}`}
      dir="auto"
      aria-label={ariaLabel}
      value={value}
      spellCheck={false}
      onChange={(e) => {
        setValue(e.target.value);
        onDraft(e.target.value);
      }}
      onKeyDown={(e) => {
        // The canvas and the app listen for keys too; typing here is only typing.
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(value, true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(null, true);
        }
      }}
      onBlur={() => finish(value, false)}
      // A double-click selects a word, without starting the edit over.
      onDoubleClick={(e) => e.stopPropagation()}
    />
  );
}
