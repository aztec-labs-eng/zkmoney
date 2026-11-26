/** The words a press shows when front-core's `actionVerdict` holds it back on a backup passkey. */
import type { ActionVerdict, WalletAction } from "@obsidion/front-core/headless"
import {
  balanceMovingCopy,
  linkWaitsCopy,
  savingsWaitsCopy,
} from "./backupPasskey/backupPasskeyCopy"

/**
 * What a press says for an action that waits on a backup passkey: the balance move, or an add that
 * has yet to switch the account. Nothing for any other verdict.
 */
export function actionWaitNotice(
  action: WalletAction,
  verdict: ActionVerdict,
): { title: string; message: string } | undefined {
  if (verdict === "moving") return balanceMovingCopy
  if (verdict === "backup") return action === "savings" ? savingsWaitsCopy : linkWaitsCopy
  return undefined
}
