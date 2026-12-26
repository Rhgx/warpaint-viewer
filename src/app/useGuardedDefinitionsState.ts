import { flushSync } from 'react-dom';

import type { PaintkitEntry } from '../data/types';
import type { CustomDefinitionsState } from '../protodefs/types';
import { isCustomKitId } from '../protodefs/types';
import { useStableCallback } from '../hooks/useStableCallback';
import type { useCustomDefinitions } from '../hooks/useCustomDefinitions';
import type { useStockDefinitions } from '../hooks/useStockDefinitions';

interface UseGuardedDefinitionsStateOptions {
  definitionsState: ReturnType<typeof useCustomDefinitions>['state'];
  exportStockKit: ReturnType<typeof useStockDefinitions>['exportKit'];
  editorDirty: boolean;
  discardEdits: () => void;
  onSelectKit: (id: number) => void;
  selectedKit: PaintkitEntry | null;
}

export function useGuardedDefinitionsState({
  definitionsState,
  exportStockKit,
  editorDirty,
  discardEdits,
  onSelectKit,
  selectedKit,
}: UseGuardedDefinitionsStateOptions): CustomDefinitionsState {
  // Only a stock paint can be copied; an imported paint is already a file the user owns.
  const stockKit = selectedKit && !isCustomKitId(selectedKit.id) ? selectedKit : null;
  const discardEditsOf = useStableCallback((kitId: number | undefined) => {
    // Rendered before the new definitions are, or the discarded draft would stay stored under the old set's name.
    if (selectedKit?.id === kitId) flushSync(discardEdits);
  });
  /** Null when the user keeps their edits; otherwise discards the ones asked about when it is called. */
  const confirmDiscard = (question: string): (() => void) | null => {
    if (!editorDirty) return () => undefined;
    if (!window.confirm(question)) return null;
    const kitId = selectedKit?.id;
    return () => discardEditsOf(kitId);
  };
  return {
    ...definitionsState,
    onSelectKit,
    onImport: (files) => {
      const discard = confirmDiscard('Discard unsaved edits and replace the imported definitions?');
      if (discard) definitionsState.onImport(files, discard);
    },
    onCreateWarPaint: async (templateDefindex, name) => {
      const discard = confirmDiscard('Discard unsaved edits and create a new war paint?');
      return discard !== null && definitionsState.onCreateWarPaint(templateDefindex, name, discard);
    },
    onCreateWarPaintCopy: async (messages, name) => {
      // The exported messages carry the open edits, so the copy keeps them.
      const discard = confirmDiscard('The copy will include your unsaved edits, which are then discarded from this paint. Create the copy?');
      return discard !== null && definitionsState.onCreateWarPaintCopy(messages, name, discard);
    },
    selectedStockKit: stockKit ? { name: stockKit.name } : undefined,
    exportSelectedStockKit: stockKit ? () => exportStockKit(stockKit.id) : undefined,
    onRemove: () => {
      const discard = confirmDiscard('Discard unsaved edits and remove the imported definitions?');
      if (!discard) return;
      discard();
      definitionsState.onRemove();
    },
  };
}
