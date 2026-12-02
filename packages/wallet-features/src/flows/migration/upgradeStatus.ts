/** Where the account's upgrade stands: `MigrationDetectionMount` derives it and nothing persists it. */
import { memoryStore } from "@obsidion/front-core/headless"
import type { UpgradeStatus } from "../../migration/upgradeState"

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

export const upgradeStatus = (): UpgradeStatus => status.get()
export const upgradeStatusStore = status.readonly
