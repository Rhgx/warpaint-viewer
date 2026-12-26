import { useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';

/** Props for an input whose typing stays local until Enter or blur commits it. Esc drops it. `strip` removes characters as they are typed. */
export function useDraftInput(value: string, onCommit: (text: string) => void, strip?: RegExp) {
  const [draft, setDraft] = useState<string | null>(null);
  // Esc blurs the input before the cleared draft renders, so the blur has to be told not to commit.
  const cancelled = useRef(false);
  return {
    value: draft ?? value,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const text = event.currentTarget.value;
      setDraft(strip ? text.replace(strip, '') : text);
    },
    onBlur: () => {
      setDraft(null);
      if (draft !== null && !cancelled.current) onCommit(draft);
      cancelled.current = false;
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') event.currentTarget.blur();
      if (event.key === 'Escape') {
        // Marked handled, so that the same key does not also close the drawer.
        event.preventDefault();
        cancelled.current = true;
        event.currentTarget.blur();
      }
    },
  };
}
