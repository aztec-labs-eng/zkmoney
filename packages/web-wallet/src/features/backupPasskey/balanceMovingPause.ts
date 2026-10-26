import { showErrorModal } from "../../errors/errorModal"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { balanceMovingCopy } from "./backupPasskeyCopy"
import { useBalanceMoving } from "./backupRotationStore"

/** Runs a sponsored spend's press, or says why it waits while a backup passkey moves the balance. */
export function useBalanceMovingPause(): (run: () => void) => void {
  const moving = useBalanceMoving(loadWalletIdentity()?.address)
  return (run) => (moving ? showErrorModal(balanceMovingCopy) : run())
}
