import {
  actionState,
  actionVerdicts,
  derived,
  memoryStore,
  type ActionReads,
  type ReadonlyStore,
} from "@obsidion/front-core"
import type { EngineActions } from "../protocol"

/** What the page reads of an account for its action verdicts. */
export type AccountReads = Omit<ActionReads, "demo">

const NO = memoryStore(false).readonly

/**
 * What the page knows of a signed-in account today. A sign-in opens only an account whose name
 * the Registry holds, and its payments go through the SponsorFPC, which needs no registration.
 */
export const signedInReads = (address: string): AccountReads => ({
  // Onboarding.
  account: memoryStore({ address, named: true }).readonly,
  claimPending: NO,
  depositOwed: NO,
  railPending: NO,
  // Upgrade.
  upgrade: memoryStore("none" as const).readonly,
  lock: memoryStore({ state: "pending" as const, checked: true }).readonly,
  // The v5 reader.
  oldWithdrawable: NO,
  // Backup passkey.
  rotations: memoryStore({ records: [], loaded: true, failed: false }).readonly,
})

/** Each action's verdict over the account's reads. On mainnet a payment is refused whatever it says. */
export const accountActions = (reads: AccountReads): ReadonlyStore<EngineActions> =>
  derived([actionState({ ...reads, demo: false })], actionVerdicts)
