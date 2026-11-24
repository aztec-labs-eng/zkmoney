/**
 * The action gate on this page: each action's verdict over the session's state, and the press that
 * starts one. The policy is wallet-features' `actionGate`.
 */
import { useCallback, useEffect, useRef } from "react"
import { isDemoMode } from "../dev/demoFlag"
import { showErrorModal } from "../errors/errorModal"
import {
  balanceMovingCopy,
  linkWaitsCopy,
  savingsWaitsCopy,
} from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import {
  useBalanceMoving,
  useRerootPending,
} from "@obsidion/wallet-features/flows/backupPasskey/useBackupRotations"
import {
  accountCurrent,
  upgradeLockNow,
  type UpgradeLockPage,
} from "@obsidion/wallet-features/flows/migration/upgradeLock"
import type { AccountRecordState } from "@obsidion/sdk"
import { useRecordState } from "@obsidion/wallet-features/flows/migration/useRecordState"
import { useUpgradeLock } from "@obsidion/wallet-features/flows/migration/useUpgradeLock"
import { balanceMovingNow, type BackupRotations } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../session/session"
import {
  actionVerdict,
  type ActionState,
  type ActionVerdict,
  type WalletAction,
} from "@obsidion/wallet-features/actionGate"
import {
  openMigrationDialog,
  upgradeStatus,
  useUpgradeStatus,
} from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { withdrawableSources } from "@obsidion/wallet-features/flows/migration/oldVersionWithdraw"
import {
  useNameClaimPending,
  useRegistrationDepositOwed,
} from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useSponsoredRailPending } from "@obsidion/wallet-features/flows/registration/useSponsoredRailPending"

export function useActionState(): ActionState {
  const session = useSession()
  const identity = useStore(session.identity).value
  const lock = useUpgradeLock(session, identity?.address, isDemoMode())
  const record = useRecordState(session)
  return {
    named: !identity || !!identity.handle,
    claimPending: useNameClaimPending(session),
    depositOwed: useRegistrationDepositOwed(session),
    railPending: useSponsoredRailPending(session),
    upgrade: useUpgradeStatus().state,
    rerootPending: useRerootPending(session, identity?.address),
    current: accountCurrent(lock.state, record),
    locked: lock.state === "held",
    lockChecked: lock.checked,
    demo: isDemoMode(),
    oldWithdrawable: useStore(withdrawableSources).length > 0,
    moving: useBalanceMoving(session, identity?.address),
  }
}

/**
 * A claim's verdict outside a render: it waits only on the upgrade and a balance move. `record` is
 * how the account's L1 metadata record names it, when already read.
 */
export async function claimVerdictNow(
  page: UpgradeLockPage,
  account: string,
  rotations: BackupRotations | null,
  record?: AccountRecordState,
): Promise<ActionVerdict> {
  const lock = upgradeLockNow(page, isDemoMode() ? undefined : account)
  return actionVerdict("claim", {
    named: true,
    claimPending: false,
    depositOwed: false,
    railPending: false,
    rerootPending: false,
    oldWithdrawable: false,
    upgrade: upgradeStatus().state,
    current: accountCurrent(lock.state, record),
    locked: lock.state === "held",
    lockChecked: lock.checked,
    demo: isDemoMode(),
    moving: await balanceMovingNow(rotations, account),
  })
}

export function useActionVerdict(action: WalletAction): ActionVerdict {
  return actionVerdict(action, useActionState())
}

/**
 * Starts an action from a press. An upgrade the account must make opens first, titled for the
 * action; while that is not known the sheet holds the action and starts it if no upgrade is needed,
 * unless the screen that pressed it is gone. A navigation press passes `hold: false` and never
 * waits in the sheet: it goes at once, and its route, or each way out of the Send picker, waits for
 * the check. A balance move, or an add that has yet to switch the account, says why the action
 * waits. Anything else the action's own route answers.
 */
export function useActionGuard(): (
  action: WalletAction,
  run: () => void,
  options?: { hold?: boolean },
) => void {
  const state = useRef<ActionState>(undefined as never)
  state.current = useActionState()
  const mounted = useRef(false)
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return useCallback((action, run, { hold = true } = {}) => {
    const verdict = actionVerdict(action, state.current)
    if (verdict === "upgrade") openMigrationDialog({ action })
    else if (verdict === "holding" && hold)
      openMigrationDialog({ action, then: () => mounted.current && run() })
    else if (verdict === "moving") showErrorModal(balanceMovingCopy)
    else if (verdict === "backup")
      showErrorModal(action === "savings" ? savingsWaitsCopy : linkWaitsCopy)
    else run()
  }, [])
}
