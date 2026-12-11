import {
  leftBehind,
  task,
  type ReadonlyStore,
  type RotationMarks,
  type Service,
  type Session,
  type Task,
} from "@obsidion/front-core/headless"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { AccountHistory } from "./accountHistory"

/**
 * After a switch the catch-up made, Home says what stays at the address before. This checks that
 * address once, and drops the line once a check finds nothing left there or a move emptied it.
 */
export function leftBehindCheck(deps: {
  wallet: Service<ObsidionWallet>
  identity: Session["identity"]
  rotationMarks: Pick<RotationMarks, "view" | "settled">
  history: ReadonlyStore<AccountHistory>
  check: (wallet: ObsidionWallet) => Promise<void>
}): Task {
  // A check that finds no address before reads as unchecked again: one per session.
  let checked = false
  return task("leftBehindCheck", {
    needs: { wallet: deps.wallet },
    on: { marks: deps.rotationMarks.view, history: deps.history },
    every: "once",
    run: async ({ wallet, marks, history }) => {
      const address = deps.identity.get().value?.address
      if (!address || !leftBehind(marks.records, address) || history.kind !== "rotation") return
      const { kind } = history.status
      if (kind === "empty" || kind === "moved") await deps.rotationMarks.settled(address)
      else if (kind === "unchecked" && !checked) {
        checked = true
        await deps.check(wallet)
      }
    },
  })
}
