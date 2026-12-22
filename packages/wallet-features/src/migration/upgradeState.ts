import type { MetadataMigrationPhase } from "@obsidion/front-core/headless"
import type { UpgradeLock } from "../flows/migration/upgradeLock"

export type UpgradeState =
  | "none"
  | "checking"
  | "offered"
  | "finishing"
  | "running"
  | "stopped"
  | "failed"

export interface UpgradeStatus {
  state: UpgradeState
  phase?: MetadataMigrationPhase
  registration: boolean
}

export const upgradeRunUnfinished = (state: UpgradeState, lock: UpgradeLock["state"]): boolean =>
  state === "running" || state === "stopped" || lock === "held"
