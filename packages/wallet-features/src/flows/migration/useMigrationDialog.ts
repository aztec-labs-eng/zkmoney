import { memoryStore } from "@obsidion/front-core/headless"
import { useSyncExternalStore } from "react"
import type { WalletAction } from "../../actionGate"
import type { UpgradeStatus } from "../../migration/upgradeState"
import { upgradeStatusStore } from "./upgradeStatus"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const requests = memoryStore(0)
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let requestReason: MigrationDialogReason | undefined

export type MigrationDialogReason = "residuals" | { action: WalletAction; then?: () => void }

export function openMigrationDialog(reason?: MigrationDialogReason): void {
  requestReason = reason
  requests.set(requests.get() + 1)
}

export function migrationDialogReason(): MigrationDialogReason | undefined {
  return requestReason
}

export function useMigrationDialogRequest(): number {
  return useSyncExternalStore(requests.subscribe, requests.get)
}

export function useUpgradeStatus(): UpgradeStatus {
  return useSyncExternalStore(upgradeStatusStore.subscribe, upgradeStatusStore.get)
}
