/**
 * Whether a row let go `dx` points from where the drag began, moving at `vx` points per ms, leaves:
 * dragged a third of its `width` to the left, or flicked left.
 */
export function swipeDismisses(dx: number, vx: number, width: number): boolean {
  return dx < -width / 3 || (dx < 0 && vx < -0.5)
}

/**
 * Whether a full sheet's content, let go `offset` points from its top and moving at `velocity`
 * points per ms, both below zero when pulled down, closes the sheet: pulled a tenth of its `height`
 * down past its top, or flicked down there.
 */
export function pullCloses(offset: number, velocity: number, height: number): boolean {
  return offset < -height / 10 || (offset < 0 && velocity < -0.5)
}
