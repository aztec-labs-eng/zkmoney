import type { CeremonyClock } from "../../src/ceremony/passkeyCeremony.js"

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
