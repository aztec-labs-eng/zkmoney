import type { OldVersionWithdrawal } from "../core/migration/OldVersionWithdrawalStorage"
import { bestEffort } from "./errors"
import type { Loaded } from "./recordSource"
import { within, type TaskDef } from "./runtime"
import type { ReadonlyStore } from "./store"

/** Checks each sending old-version withdrawal for its refunds every 15 s; `settle` saves them. */
export function oldVersionWithdrawalTask(deps: {
  records: ReadonlyStore<Loaded<OldVersionWithdrawal>>
  settle(id: string): Promise<unknown>
}): TaskDef {
  return {
    id: "oldVersionWithdrawals",
    stage: "oldVersionWithdrawals",
    cadence: 15_000,
    async run({ signal }) {
      const sending = deps.records.get().records.filter((r) => r.phase === "sending")
      const checks = sending.map((r) => bestEffort("refund.unchecked", deps.settle(r.id)))
      await within(Promise.all(checks), "oldVersionWithdrawals", { signal })
    },
  }
}
