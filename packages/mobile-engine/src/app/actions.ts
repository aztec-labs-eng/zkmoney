import {
  actionState,
  actionVerdicts,
  derived,
  memoryStore,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import type { EngineActions } from "../protocol"

const NO = memoryStore(false).readonly

/**
 * Each action's verdict for a signed-in account, over what the page knows of it. A sign-in opens
 * only an account whose name the Registry holds, so no name or claim is owed. The page registers
 * nothing, adds no backup passkey, and runs no upgrade from an old version, so it does not gate on
 * them. Its payments go through the SponsorFPC, which needs no registration, so the sponsored rail
 * reads as ready. On mainnet a payment is refused with `sponsorship.paused` whatever its verdict.
 */
export const accountActions = (address: string): ReadonlyStore<EngineActions> =>
  derived(
    [
      actionState({
        account: memoryStore({ address, named: true }).readonly,
        rotations: memoryStore({ records: [], loaded: true, failed: false }).readonly,
        claimPending: NO,
        depositOwed: NO,
        railPending: NO,
        upgrade: memoryStore("none" as const).readonly,
        lock: memoryStore({ state: "pending" as const, checked: true }).readonly,
        oldWithdrawable: NO,
        demo: false,
      }),
    ],
    actionVerdicts,
  )
