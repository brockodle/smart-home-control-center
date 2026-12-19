import { useEffect, useRef, useState } from 'react';
import { afterSelectionTransition, INTERACTION_MS } from './interactionPriority';

/**
 * Split list selection chrome from heavy content work.
 * `selectedId` updates on tap; `contentId` follows only after the active-row
 * transition has finished (so fetch/theme/fab never overlap selection paint).
 */
export function useSelectionContentGate(
  selectedId: string,
  transitionMs = INTERACTION_MS.selection
): string {
  const [contentId, setContentId] = useState(selectedId);
  const contentIdRef = useRef(contentId);
  contentIdRef.current = contentId;

  useEffect(() => {
    if (selectedId === contentIdRef.current) return;
    // First bind: paint then continue; later changes (including clear) wait full transition.
    const waitMs = contentIdRef.current ? transitionMs : 0;
    return afterSelectionTransition(() => {
      setContentId(selectedId);
    }, waitMs);
  }, [selectedId, transitionMs]);

  return contentId;
}
