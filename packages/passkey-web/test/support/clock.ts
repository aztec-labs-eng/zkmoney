import type { CeremonyClock } from "../../src/ceremony/passkeyCeremony.js"

/**
 * A ceremony clock on the test's timers, real or faked: each wait ends once its timer fires, or at
 * once on a cancel, as `clockPasses` does.
 */
export const timerClock: CeremonyClock = {
  now: () => Date.now(),
  wait: (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve(false)
      const timer = setTimeout(() => resolve(true), ms)
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer)
          resolve(false)
        },
        { once: true },
      )
    }),
}
