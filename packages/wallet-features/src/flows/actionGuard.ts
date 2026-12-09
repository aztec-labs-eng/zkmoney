/**
 * Starts an action from a press, per showing of the screen that pressed it (useScreenFlow). An
 * upgrade the account must make opens first, titled for the action; while that is not known the
 * sheet holds the action and starts it if no upgrade is needed, unless the screen that pressed it
 * is gone. A navigation press passes `hold: false` and never waits in the sheet: it goes at once,
 * and its route, or each way out of the Send picker, waits for the check. A balance move, or an add
 * that has yet to switch the account, reports the code that says why the action waits. Anything
 * else the action's own route answers.
 */
import { WalletError } from "@obsidion/core/errors"
import type { WalletPlatform } from "@obsidion/front-core/headless"
import { actionVerdict, actionWaitCode, type ActionState, type WalletAction } from "../actionGate"

export interface ActionGuardInputs {
  /** The screen's action state (`useActionState`). */
  state: ActionState
  page: { platform: { errors: Pick<WalletPlatform["errors"], "report"> } }
  /** Opens the upgrade sheet titled for the action (`openMigrationDialog`). */
  openMigrationDialog: (reason: { action: WalletAction; then?: () => void }) => void
}

export function openActionGuard(latest: () => ActionGuardInputs) {
  let showing: AbortSignal | undefined
  return {
    start(signal: AbortSignal) {
      showing = signal
    },
    press(action: WalletAction, run: () => void, { hold = true }: { hold?: boolean } = {}) {
      const { state, page, openMigrationDialog } = latest()
      const verdict = actionVerdict(action, state)
      const wait = actionWaitCode(action, verdict)
      if (verdict === "upgrade") openMigrationDialog({ action })
      else if (verdict === "holding" && hold)
        openMigrationDialog({ action, then: () => showing?.aborted === false && run() })
      else if (wait) page.platform.errors.report(new WalletError(wait), "action:wait")
      else run()
    },
  }
}
