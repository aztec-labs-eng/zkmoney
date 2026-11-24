import type { DeviceLocks } from "@obsidion/front-core"

/** The device's locks: Web Locks, which every tab of the origin shares. */
export const deviceLocks: DeviceLocks = {
  hold: (name, fn) => navigator.locks.request(name, fn),
  holdIfFree: (name, fn) =>
    navigator.locks.request(name, { ifAvailable: true }, (lock) => fn(lock !== null)),
}
