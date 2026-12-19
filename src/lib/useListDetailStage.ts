import { useSelectionContentGate } from './useSelectionContentGate';

/**
 * List → detail chrome: immediate `selectedId`, deferred `contentId`.
 * Does not add timers — wraps the existing selection gate.
 *
 * On mobile (hamburger), skip stage loader masking so the list stays tappable.
 * Kiosk/split always mask the stage while `selectedId !== contentId`.
 */
export function useListDetailStage(
  selectedId: string,
  opts?: {
    isMobile?: boolean;
    listLoading?: boolean;
    detailLoading?: boolean;
  }
) {
  const contentId = useSelectionContentGate(selectedId);
  const isMobile = Boolean(opts?.isMobile);
  const stageGating = !isMobile && Boolean(selectedId) && selectedId !== contentId;
  const showStageLoader =
    (!isMobile && Boolean(opts?.listLoading)) || Boolean(opts?.detailLoading) || stageGating;
  return { contentId, stageGating, showStageLoader };
}
