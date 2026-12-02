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
