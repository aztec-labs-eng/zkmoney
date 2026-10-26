import type { Store } from "./store.ts"

/** PR-local evidence can consume shared results but never publish to the shared store. */
export function prOverlay(local: Store, shared?: Store): Store {
  return {
    async read(key) {
      if (key.startsWith("failures/")) {
        const values = await Promise.all([local.read(key), ...(shared ? [shared.read(key)] : [])])
        return values.find(Buffer.isBuffer) ?? (values.includes(undefined) ? undefined : null)
      }
      const value = await local.read(key)
      return value === null && shared ? shared.read(key) : value
    },
    async write(key, bytes) {
      return /^(results|failures)\//.test(key) && local.write(key, bytes)
    },
  }
}
