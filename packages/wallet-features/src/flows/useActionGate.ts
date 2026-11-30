/**
 * The action gate over a session: each action's verdict over the session's state, and the press
 * that starts one. The policy is `actionGate`.
 */
import { useCallback, useEffect, useRef } from "react"
import { WalletError } from "@obsidion/core/errors"
import type { RailQuery, WalletPlatform } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import {
  actionVerdict,
  actionWaitCode,
  type ActionState,
  type ActionVerdict,
  type WalletAction,
} from "../actionGate"
import { useBalanceMoving, useRerootPending } from "./backupPasskey/useBackupRotations"
import { accountCurrent, type UpgradeLockSession } from "./migration/upgradeLock"
import { useRecordState } from "./migration/useRecordState"
import { useUpgradeLock } from "./migration/useUpgradeLock"
import { openMigrationDialog, useUpgradeStatus } from "./migration/useMigrationDialog"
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

/**
 * Starts an action from a press. An upgrade the account must make opens first, titled for the
 * action; while that is not known the sheet holds the action and starts it if no upgrade is needed,
 * unless the screen that pressed it is gone. A navigation press passes `hold: false` and never
 * waits in the sheet: it goes at once, and its route, or each way out of the Send picker, waits for
 * the check. A balance move, or an add that has yet to switch the account, reports the code that
 * says why the action waits. Anything else the action's own route answers.
 */
export function useActionGuard(
  session: ActionSession & { page: { platform: Pick<WalletPlatform, "errors"> } },
  demo: boolean,
): (action: WalletAction, run: () => void, options?: { hold?: boolean }) => void {
  const state = useRef<ActionState>(undefined as never)
  state.current = useActionState(session, demo)
  const { errors } = session.page.platform
  const mounted = useRef(false)
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return useCallback(
    (action, run, { hold = true } = {}) => {
      const verdict = actionVerdict(action, state.current)
      const wait = actionWaitCode(action, verdict)
      if (verdict === "upgrade") openMigrationDialog({ action })
      else if (verdict === "holding" && hold)
        openMigrationDialog({ action, then: () => mounted.current && run() })
      else if (wait) errors.report(new WalletError(wait), "action:wait")
      else run()
    },
    [errors],
  )
}
