import { ActionWaitScreen } from "../parts/ActionWaitScreen"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"

const { title, words } = errorCatalog["backupPasskey.balanceMoving"]

/** Shown in place of a sponsored action while a backup passkey rotation moves the balance. */
export function BalanceMovingScreen() {
  return <ActionWaitScreen testId="balance-moving" title={title} message={words} />
}
