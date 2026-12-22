import type { DeviceLocks } from "@obsidion/front-core"

export const deviceLocks: DeviceLocks = {
  hold: (name, fn) => navigator.locks.request(name, fn),
  holdIfFree: (name, fn) =>
    navigator.locks.request(name, { ifAvailable: true }, (lock) => fn(lock !== null)),
}
