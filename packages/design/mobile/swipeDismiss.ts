/**
 * Whether a row let go `dx` points from where the drag began, moving at `vx` points per ms, leaves:
 * dragged a third of its `width` to the left, or flicked left.
 */
export function swipeDismisses(dx: number, vx: number, width: number): boolean {
  return dx < -width / 3 || (dx < 0 && vx < -0.5)
}
