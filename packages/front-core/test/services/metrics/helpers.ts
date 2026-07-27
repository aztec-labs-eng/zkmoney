import type { IAnonymousDeviceIdStore } from "../../../src/core/services/metrics/AnonymousDeviceId"

/**
 * In-memory stand-in for the Keychain-backed device-id store. Tests never touch
 * a real Keychain. `failReads` / `failWrites` simulate secure-store outages.
 */
export class FakeSecureIdStore implements IAnonymousDeviceIdStore {
  value: string | null = null
  setCalls = 0
  failReads = false
  failWrites = false

  async get(): Promise<string | null> {
    if (this.failReads) throw new Error("keychain read failed")
    return this.value
  }

  async set(id: string): Promise<void> {
    if (this.failWrites) throw new Error("keychain write failed")
    this.setCalls++
    this.value = id
  }
}

/** Deterministic v4-shaped UUID sequence: …-0001, …-0002, … */
export function makeUuidSequence(): () => string {
  let n = 0
  return () => {
    n++
    return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
  }
}

export const jsonResponse = (status = 200, body: unknown = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
