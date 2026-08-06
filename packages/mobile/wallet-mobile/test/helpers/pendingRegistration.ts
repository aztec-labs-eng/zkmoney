import {
  PendingRegistrationStore,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"

import {
  providePendingRegistrationAdapter,
  resetPendingRegistrationAdapter,
} from "../../src/onboarding/pendingRegistrationStore"
import { InMemoryStorage } from "./InMemoryStorage"

export const REG_ACCOUNT = `0x${"aa".repeat(20)}`
export const REG_NAME_HASH = `0x${"ab".repeat(32)}` as `0x${string}`
export const REG_L2_ADDRESS = `0x${"cd".repeat(32)}` as `0x${string}`

/** Drops the process-wide singleton (and the provider seam's adapter) so each case starts fresh. */
export function resetPendingRegistrationStore(): void {
  ;(PendingRegistrationStore as unknown as { instance: PendingRegistrationStore | null }).instance =
    null
  resetPendingRegistrationAdapter()
}

export function freshPendingRegistrationStore(): PendingRegistrationStore {
  resetPendingRegistrationStore()
  const storage = new InMemoryStorage()
  providePendingRegistrationAdapter(storage)
  return PendingRegistrationStore.get(storage)
}

export function registrationFallback(
  over: Partial<PendingRegistrationRecord> = {},
): Omit<PendingRegistrationRecord, "account"> {
  return {
    tag: "alice",
    nameHash: REG_NAME_HASH,
    l2Address: REG_L2_ADDRESS,
    l1ChainId: 11155111,
    l2SetupComplete: true,
    phase: "submitted",
    retries: 0,
    startTime: Date.now(),
    ...over,
  }
}
