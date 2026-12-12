import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

/**
 * One line at the bottom, over the strip: what just changed, with an undo where there is one
 * (a loosening on the phone applies at once, with an undo: #104), or what went wrong.
 */
interface Note {
  text: string;
  undo?: () => void;
  id: number;
}

const Ctx = createContext<(text: string, undo?: () => void) => void>(() => {});
export const useSay = () => useContext(Ctx);

/** How long the line stays: longer with an undo, to reach it. */
export const UNDO_MS = 8000;
export const NOTE_MS = 4000;

export function UndoProvider({
  children,
  initial,
  quiet,
}: {
  children: ReactNode;
  initial?: string;
  /** Hide the line meanwhile (the first run: the shrimp's bubble is the only voice). */
  quiet?: boolean;
}) {
  const [note, setNote] = useState<Note | null>(() =>
    initial ? { text: initial, id: Date.now() } : null,
  );
  const say = useCallback(
    (text: string, undo?: () => void) => setNote({ text, undo, id: Date.now() }),
    [],
  );
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), note.undo ? UNDO_MS : NOTE_MS);
    return () => clearTimeout(t);
  }, [note]);
  return (
    <Ctx.Provider value={say}>
      {children}
      <output aria-live="polite">
        {note && !quiet && (
          <div className="undo" key={note.id}>
            <span style={{ flex: 1 }}>{note.text}</span>
            {note.undo && (
              <button
                type="button"
                onClick={() => {
                  note.undo!();
                  setNote(null);
                }}
              >
                Undo
              </button>
            )}
          </div>
        )}
      </output>
    </Ctx.Provider>
  );
}
