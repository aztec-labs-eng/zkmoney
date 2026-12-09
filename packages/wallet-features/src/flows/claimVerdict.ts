/** The ticket claim's action verdict, read outside a render. */
import { balanceMovingNow, type BackupRotations } from "@obsidion/front-core/headless"
import type { AccountRecordState } from "@obsidion/sdk"
import { actionVerdict, type ActionVerdict } from "../actionGate"
import { accountCurrent, upgradeLockNow, type UpgradeLockSession } from "./migration/upgradeLock"
import { upgradeStatus } from "./migration/upgradeStatus"

/**
 * A claim's verdict outside a render: it waits only on the upgrade and a balance move. `record` is
 * how the account's L1 metadata record names it, when already read.
 */
export async function claimVerdictNow(
  session: UpgradeLockSession,
  account: string,
  rotations: BackupRotations | null,
  demo: boolean,
  record?: AccountRecordState,
): Promise<ActionVerdict> {
  const lock = upgradeLockNow(session, demo ? undefined : account)
  return actionVerdict("claim", {
    named: true,
    claimPending: false,
    registrationsUnread: false,
    depositOwed: false,
    railPending: false,
    rerootPending: false,
    oldWithdrawable: false,
    upgrade: upgradeStatus().state,
    current: accountCurrent(lock.state, record),
    locked: lock.state === "held",
    lockChecked: lock.checked,
    demo,
    moving: await balanceMovingNow(rotations, account),
  })
}
