/**
 * Starts an action from a press, per showing of the screen that pressed it (useScreenFlow). An
 * upgrade the account must make opens first, titled for the action; while that is not known the
 * sheet holds the action and starts it if no upgrade is needed, unless the screen that pressed it
 * is gone. A navigation press passes `hold: false` and never waits in the sheet: it goes at once,
 * and its route, or each way out of the Send picker, waits for the check. A balance move, or an add
 * that has yet to switch the account, says why the action waits, through the platform's notice.
 * Anything else the action's own route answers.
 */
import type { WalletPlatform } from "@obsidion/front-core/headless"
import { actionVerdict, actionWaitNotice, type ActionState, type WalletAction } from "../actionGate"
import { openMigrationDialog } from "./migration/useMigrationDialog"

export interface ActionGuardInputs {
  /** The screen's action state (`useActionState`). */
  state: ActionState
  page: { platform: { errors: Pick<WalletPlatform["errors"], "notice"> } }
}

export function openActionGuard(latest: () => ActionGuardInputs) {
  let showing: AbortSignal | undefined
  return {
    start(signal: AbortSignal) {
      showing = signal
    },
    press(action: WalletAction, run: () => void, { hold = true }: { hold?: boolean } = {}) {
      const { state, page } = latest()
      const verdict = actionVerdict(action, state)
      const notice = actionWaitNotice(action, verdict)
      if (verdict === "upgrade") openMigrationDialog({ action })
      else if (verdict === "holding" && hold)
        openMigrationDialog({ action, then: () => showing?.aborted === false && run() })
      else if (notice) page.platform.errors.notice(notice)
      else run()
    },
  }
}
