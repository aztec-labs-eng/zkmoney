import {
  UpgradeActivity,
  legacyRecords,
  type AccountStorage,
  type Loaded,
  type OldVersionWithdrawal,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { getOldVersionWithdrawalStore } from "../withdraw/oldVersionWithdrawals"

export interface RollupMigrationStores {
  upgrades: UpgradeActivity
  oldVersionWithdrawals(): ReadonlyStore<Loaded<OldVersionWithdrawal>>
}

export function rollupMigrationStores(storage: AccountStorage): RollupMigrationStores {
  let oldVersionWithdrawals: ReadonlyStore<Loaded<OldVersionWithdrawal>> | undefined
  return {
    upgrades: UpgradeActivity.get(storage),
    oldVersionWithdrawals: () =>
      (oldVersionWithdrawals ??= legacyRecords(getOldVersionWithdrawalStore(storage))),
  }
}
