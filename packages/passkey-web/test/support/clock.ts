import type { CeremonyClock } from "../../src/ceremony/passkeyCeremony.js"

/** A ceremony clock on the test's timers, real or faked: each wait ends once its timer fires. */
export const timerClock: CeremonyClock = {
  now: () => Date.now(),
  wait: (ms, signal) =>
    new Promise((resolve) => {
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
