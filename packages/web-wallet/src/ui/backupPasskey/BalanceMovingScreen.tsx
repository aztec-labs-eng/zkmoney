import { ActionWaitScreen } from "../parts/ActionWaitScreen"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"

const { title, words } = errorCatalog["backupPasskey.balanceMoving"]

export function BalanceMovingScreen() {
  return <ActionWaitScreen testId="balance-moving" title={title} message={words} />
}
