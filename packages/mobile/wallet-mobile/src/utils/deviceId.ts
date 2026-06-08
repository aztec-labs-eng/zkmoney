/**
 * Stable per-install device id for the QR-handshake blob store's per-device
 * spam cap (`HandshakeBlobService` constructor arg → `paylinkStorage`
 * `deviceIdSchema`, min 8 chars).
 *
 * It MUST be stable across the install's lifetime and independent of the XMTP
 * identity — keying the cap on a rotating XMTP handle lets a single install
 * bypass the cap by rotating identity. We persist a random hex UUID in
 * AsyncStorage on first use and reuse it thereafter, memoizing in-module so
 * repeat calls within a session skip the storage round-trip.
 *
 * No native dependency (no expo-application / react-native-device-info): a
 * self-minted persisted UUID is sufficient for a soft anti-spam cap and keeps
 * the util pure-JS + unit-testable. Wiped by `resetApp.ts` (`AsyncStorage.clear`).
 */

import AsyncStorage from "@react-native-async-storage/async-storage"

const STORAGE_KEY = "obsidion.device-id.v1"

let cached: string | null = null
let inFlight: Promise<string> | null = null

/** A fresh 128-bit random id as 32 hex chars (>= the 8-char server minimum). */
function generate(): string {
  const bytes = new Uint8Array(16)
  // `crypto.getRandomValues` is installed by `src/polyfills.ts` on RN.
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

/**
 * Return this install's stable device id, generating + persisting one on first
 * call. Memoized in-module; concurrent first calls share a single in-flight
 * read/generate so they all resolve to the same persisted value.
 */
export async function getDeviceId(): Promise<string> {
  if (cached) return cached
  if (inFlight) return inFlight

  inFlight = (async () => {
    const existing = await AsyncStorage.getItem(STORAGE_KEY)
    if (existing) {
      cached = existing
      return existing
    }
    const fresh = generate()
    await AsyncStorage.setItem(STORAGE_KEY, fresh)
    cached = fresh
    return fresh
  })()

  try {
    return await inFlight
  } finally {
    inFlight = null
  }
}
