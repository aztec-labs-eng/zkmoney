/** Where the account's upgrade stands: `MigrationDetectionMount` derives it and nothing persists it. */
import { memoryStore } from "@obsidion/front-core/headless"
import type { UpgradeState, UpgradeStatus } from "../../migration/upgradeState"
import type { UpgradeLock } from "./upgradeLock"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const status = memoryStore<UpgradeStatus>({ state: "checking", registration: false })

export function setUpgradeStatus(next: UpgradeStatus): void {
  const now = status.get()
  if (
    now.state !== next.state ||
    now.phase !== next.phase ||
    now.registration !== next.registration
  ) {
    status.set(next)
  }
}

/** A run of the account's upgrade has yet to finish: it is going, waits for the user, or holds the lock. */
export const upgradeRunUnfinished = (state: UpgradeState, lock: UpgradeLock["state"]): boolean =>
  state === "running" || state === "stopped" || lock === "held"

export const upgradeStatus = (): UpgradeStatus => status.get()
export const upgradeStatusStore = status.readonly
