import { WalletError } from "@obsidion/core/errors"
import type { WalletPlatform } from "@obsidion/front-core/headless"
import { actionVerdict, actionWaitCode, type ActionState, type WalletAction } from "../actionGate"

export interface ActionGuardInputs {
  state: ActionState
  page: { platform: { errors: Pick<WalletPlatform["errors"], "report"> } }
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
