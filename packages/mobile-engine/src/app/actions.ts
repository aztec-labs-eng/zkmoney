import {
  actionState,
  actionVerdicts,
  derived,
  memoryStore,
  type ReadonlyStore,
} from "@obsidion/front-core"
import type { EngineActions } from "../protocol"
import type { OpenedAccount } from "./engine"

const NO = memoryStore(false).readonly

/**
 * Each action's verdict for the open account, over what the page knows of it. Its name and its
 * tag's claim come from the account's registration. The page adds no backup passkey and runs no
 * upgrade from an old version, so it does not gate on them. Its payments go through the
 * SponsorFPC, which needs no registration, so the sponsored rail reads as ready. On mainnet a
 * payment is refused with `sponsorship.paused` whatever its verdict.
 */
export function accountActions(
  held: Pick<OpenedAccount, "address" | "name" | "registration">,
): ReadonlyStore<EngineActions> {
  const { gates } = held.registration
  return derived(
    [
      actionState({
        account: derived([held.name], (name) => ({
          address: held.address,
          named: name !== undefined,
        })),
        rotations: memoryStore({ records: [], loaded: true, failed: false }).readonly,
        claimPending: derived([gates], (g) => g.claimPending),
        depositOwed: derived([gates], (g) => g.depositOwed),
        railPending: NO,
        upgrade: memoryStore("none" as const).readonly,
        lock: memoryStore({ state: "pending" as const, checked: true }).readonly,
        oldWithdrawable: NO,
        demo: false,
      }),
    ],
    actionVerdicts,
  )
}
