import { WalletError } from "@obsidion/core/errors"
import type { Page, Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useBalanceMoving } from "./useBackupRotations"

/**
 * Runs a press that spends through the sponsor, or shows why it waits while a backup passkey
 * rotation moves the balance. For presses outside the action gate, such as a payment link refund.
 */
export function useBalanceMovingPause(
  session: Pick<Session, "backupRotations" | "identity"> & { page: Pick<Page, "platform"> },
): (run: () => void) => void {
  const moving = useBalanceMoving(
    session,
    useStore(session.identity, (s) => s.value?.address),
  )
  const { errors } = session.page.platform
  return (run) =>
    moving ? errors.report(new WalletError("backupPasskey.balanceMoving"), "action:wait") : run()
}
