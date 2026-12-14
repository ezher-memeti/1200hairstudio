export type SelectSide = "above" | "below";
type Rect = { top: number; bottom: number; left: number; width: number };
type Viewport = { top: number; left: number; width: number; height: number };

/** Layout-viewport coordinates throughout; visual viewport offsets account for OS keyboards/panning. */
export function selectPosition(anchor: Rect, viewport: Viewport, naturalHeight: number, minWidth: number, preferred: SelectSide | null, minimumUsefulHeight: number) {
  const gap = 8, topEdge = viewport.top + gap, bottomEdge = viewport.top + viewport.height - gap;
  const availableHeight = Math.max(0, bottomEdge - topEdge);
  const desired = Math.min(320, Math.max(0, naturalHeight), availableHeight);
  const below = bottomEdge - anchor.bottom - gap, above = anchor.top - gap - topEdge;
  let side = preferred ?? (below >= desired || below >= above ? "below" : "above");
  const space = () => side === "above" ? above : below;
  const other = () => side === "above" ? below : above;
  // Keep placement stable during keyboard animation; flip only if the current side becomes unusable.
  if (space() < minimumUsefulHeight && other() > space() + 44) side = side === "above" ? "below" : "above";
  const maxHeight = Math.min(320, availableHeight, space() >= minimumUsefulHeight ? space() : availableHeight);
  const height = Math.min(desired, maxHeight);
  const rawTop = side === "above" ? anchor.top - gap - height : anchor.bottom + gap;
  const width = Math.min(Math.max(anchor.width, minWidth), Math.max(0, viewport.width - gap * 2));
  return {
    top: Math.max(topEdge, Math.min(rawTop, bottomEdge - height)),
    left: Math.max(viewport.left + gap, Math.min(anchor.left, viewport.left + viewport.width - width - gap)),
    width, height, maxHeight: Math.max(0, maxHeight), above: side === "above", side,
  };
}
