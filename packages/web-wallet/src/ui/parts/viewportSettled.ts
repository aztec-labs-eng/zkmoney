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
    const bump = () => {
      clearTimeout(quiet)
      quiet = setTimeout(done, quietMs)
    }
    const limit = setTimeout(done, maxMs)
    viewport.addEventListener("resize", bump)
    bump()
  })
}
