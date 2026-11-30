/** Resolves once the visual viewport has stopped resizing: `quietMs` without a resize, `maxMs` at most. */
export function viewportSettled(quietMs = 120, maxMs = 600): Promise<void> {
  const viewport = window.visualViewport
  if (!viewport) return Promise.resolve()
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined
    const done = () => {
      clearTimeout(quiet)
      clearTimeout(limit)
      viewport.removeEventListener("resize", bump)
      resolve()
    }
    // No event marks the end of a run of resizes, such as the keyboard's, so these two timers stand
    // for it: the quiet window, and a cap for a viewport that keeps resizing. web-wallet's eslint
    // config exempts this file from local/timer-in-view for that reason.
    const bump = () => {
      clearTimeout(quiet)
      quiet = setTimeout(done, quietMs)
    }
    const limit = setTimeout(done, maxMs)
    viewport.addEventListener("resize", bump)
    bump()
  })
}
