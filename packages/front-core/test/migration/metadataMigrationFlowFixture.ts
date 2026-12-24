import { vi } from "vitest"
import type { AccountUpdateRelay } from "@obsidion/sdk"
import { WalletError } from "../../src/engine/errors"
import {
  advanceMetadataMigration,
  newMetadataMigration,
  type MetadataMigrationObservation,
  type MetadataMigrationRecord,
  type MetadataMigrationSteps,
} from "../../src/core/migration/metadataMigrationFlow"

/** The request of the run's first ask for its account update, and of its second. */
export const RELAY: AccountUpdateRelay = {
  requestId: `0x${"01".repeat(32)}`,
  deadline: 1_800_000_000,
  attempt: 0,
  recordUpdate: "signed-update",
}
export const RELAY_AGAIN: AccountUpdateRelay = {
  ...RELAY,
  requestId: `0x${"02".repeat(32)}`,
  attempt: 1,
}

/** A run over fake steps. `asked` lists what it sent, in order; `observed` is the chain's state. */
export function fixture() {
  let stored = newMetadataMigration("migration", "bound-deployments")
  const observed: MetadataMigrationObservation = {
    metadataSettled: false,
    updateExpired: false,
    fundsOnly: false,
    sent: false,
    complete: false,
  }
  const asked: string[] = []
  const persist = vi.fn(async (record: MetadataMigrationRecord) => {
    stored = JSON.parse(JSON.stringify(record))
  })
  const steps: MetadataMigrationSteps = {
    binding: vi.fn(async () => "bound-deployments"),
    prepare: vi.fn(async () => "signed-plan"),
    ready: vi.fn(async () => {}),
    observe: vi.fn(async () => ({ ...observed })),
    observeSubmitted: vi.fn(async () => ({ kind: "replan" as const })),
    repairSubmitted: vi.fn(async () => void asked.push("repair")),
    broadcast: vi.fn(async (plan, onTxHash) => {
      await onTxHash("update-hash", { recordNonce: 4n, relay: RELAY })
      asked.push(`update:${plan}`)
    }),
    rebroadcast: vi.fn(async (_sent, onTxHash) => {
      await onTxHash("update-again-hash", { recordNonce: 4n, relay: RELAY_AGAIN })
      asked.push("update-again")
    }),
    recoverRemaining: vi.fn(async (plan) => void asked.push(`funds:${plan}`)),
    reconcileRemaining: vi.fn(async () => void asked.push("due-refunds")),
  }
  const drive = (opts?: Parameters<typeof advanceMetadataMigration>[3]) =>
    advanceMetadataMigration(stored, steps, persist, opts)
  return { steps, observed, asked, persist, drive, stored: () => stored }
}

export const railRefuses = () => new WalletError("sponsorship.feesTooHigh", "L1 gas is too high")
