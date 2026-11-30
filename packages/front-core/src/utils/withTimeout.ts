import { WalletError } from "@obsidion/core/errors"

/**
 * Bound a promise that a screen waits on, so a stalled PXE read cannot pin the page. A wait that
 * runs out throws `timeout`; the work behind it may still finish, since nothing is cancelled.
 */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = setTimeout(() => reject(new WalletError("timeout", `timed out after ${ms}ms`)), ms)
    p.then(resolve, reject).finally(() => clearTimeout(id))
  })
}

/**
 * One bounded wait over several steps: a step still pending once `ms` has passed rejects with
 * `expired()`, so the flow ends at the step that stalled. `clear` once the bounded part is over.
 */
export function deadline(ms: number, expired: () => Error) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const passed = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  return {
    within: <T>(step: Promise<T>): Promise<T> =>
      Promise.race([
        step,
        passed.then(() => {
          throw expired()
        }),
      ]),
    clear: () => clearTimeout(timer),
  }
}
