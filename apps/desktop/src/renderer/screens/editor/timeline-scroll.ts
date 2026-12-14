/**
 * Where to scroll the timeline so that a clip is in view. Positions are in px from the
 * timeline's time 0; `labelW` is the row-label column, which covers the left of the scrolled
 * area. The smallest scroll that shows the clip's end is chosen, so a timeline that fits in
 * the view stays at its start (scrolling to the very end would cut off its first second); a
 * clip longer than the view is shown from its start.
 */
export function scrollToShow(clip: { start: number; end: number }, view: { width: number; labelW: number; margin?: number }): number {
  const margin = view.margin ?? 24;
  const showEnd = Math.max(0, clip.end + view.labelW + margin - view.width);
  return showEnd <= clip.start - margin ? showEnd : Math.max(0, clip.start - margin);
}
