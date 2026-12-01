/**
 * The action gate over a session: each action's verdict over the session's state. The policy is
 * `actionGate`, and `openActionGuard` starts an action from a press.
 */
import type { RailQuery } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import {
  actionVerdict,
  type ActionState,
  type ActionVerdict,
  type WalletAction,
} from "../actionGate"
import { useBalanceMoving, useRerootPending } from "./backupPasskey/useBackupRotations"
import { accountCurrent, type UpgradeLockSession } from "./migration/upgradeLock"
import { useRecordState } from "./migration/useRecordState"
import { useUpgradeLock } from "./migration/useUpgradeLock"
import { useUpgradeStatus } from "./migration/useMigrationDialog"
import { withdrawableSources } from "./migration/oldVersionWithdraw"
import type { OpenRegistrationReads } from "./registration/openRegistration"
import { useNameClaimPending, useRegistrationDepositOwed } from "./registration/useOpenRegistration"
import { useSponsoredRailPending } from "./registration/useSponsoredRailPending"

/** What the gate reads: the account and its registration, the rail, the rotations and the lock. */
export type ActionSession = OpenRegistrationReads &
  Parameters<typeof useBalanceMoving>[0] &
  Parameters<typeof useRecordState>[0] & {
    railPending: RailQuery
  } & UpgradeLockSession

export function useActionState(session: ActionSession, demo: boolean): ActionState {
  const identity = useStore(session.identity).value
  const lock = useUpgradeLock(session, identity?.address, demo)
  const record = useRecordState(session)
  return {
    named: !identity || !!identity.handle,
    claimPending: useNameClaimPending(session),
    registrationsUnread: useStore(session.registrations.view, (view) => view.failed),
    depositOwed: useRegistrationDepositOwed(session),
    railPending: useSponsoredRailPending(session),
    upgrade: useUpgradeStatus().state,
    rerootPending: useRerootPending(session, identity?.address),
    current: accountCurrent(lock.state, record),
    locked: lock.state === "held",
    lockChecked: lock.checked,
    demo,
    oldWithdrawable: useStore(withdrawableSources).length > 0,
    moving: useBalanceMoving(session, identity?.address),
  }
}

export function useActionVerdict(
  session: ActionSession,
  action: WalletAction,
  demo: boolean,
): ActionVerdict {
  return actionVerdict(action, useActionState(session, demo))
}
