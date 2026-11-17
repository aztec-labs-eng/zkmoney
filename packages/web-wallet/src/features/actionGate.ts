/** The action verdict over this wallet's Stores, and the press that starts an action. */
import { useCallback, useEffect, useMemo, useRef } from "react"
import type { WebWalletConfig } from "../config/env"
import { isDemoMode } from "../dev/demoFlag"
import { showErrorModal } from "../errors/errorModal"
import {
  balanceMovingCopy,
  linkWaitsCopy,
  savingsWaitsCopy,
} from "./backupPasskey/backupPasskeyCopy"
import { rotationView } from "./backupPasskey/backupRotations"
import { upgradeLockNow, upgradeLockReads } from "./migration/upgradeLock"
import {
  actionState,
  actionVerdict,
  balanceMovingNow,
  derived,
  useStore,
  type ActionState,
  type ActionVerdict,
  type BackupRotations,
  type WalletAction,
} from "@obsidion/front-core"
import { useSession } from "../session/session"
import { openMigrationDialog, upgradeStatus, upgradeStatusStore } from "./migration/migrationDialog"
import { withdrawableSourcesStore } from "./migration/oldVersionWithdraw"
import {
  claimPendingOf,
  depositOwedOf,
  openRegistrationView,
} from "./registration/openRegistration"
import { railWaits } from "./registration/sponsoredRailReadiness"

export function useActionState(): ActionState {
  const session = useSession()
  const state = useMemo(() => {
    const { identity, page } = session
    const open = openRegistrationView(session)
    return actionState({
      account: derived([identity], ({ value }) =>
        value ? { address: value.address, named: !!value.handle } : null,
      ),
      rotations: rotationView(session),
      claimPending: derived([open], claimPendingOf),
      depositOwed: derived([open], depositOwedOf),
      railPending: derived([session.railPending], railWaits),
      upgrade: derived([upgradeStatusStore], (status) => status.state),
      lock: derived([identity, ...upgradeLockReads], ({ value }) =>
        upgradeLockNow(page.config, value?.address),
      ),
      oldWithdrawable: derived([withdrawableSourcesStore], (sources) => sources.length > 0),
      demo: isDemoMode(),
    })
  }, [session])
  return useStore(state)
}

/** A claim's verdict outside a render: it waits only on the upgrade and a balance move. */
export async function claimVerdictNow(
  config: WebWalletConfig,
  account: string,
  rotations: BackupRotations | null,
): Promise<ActionVerdict> {
  const lock = upgradeLockNow(config, account)
  return actionVerdict("claim", {
    named: true,
    claimPending: false,
    depositOwed: false,
    railPending: false,
    rerootPending: false,
    oldWithdrawable: false,
    upgrade: upgradeStatus().state,
    current: lock.state === "released",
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
 * unless the screen that pressed it is gone. A balance move, or an add that has yet to switch the
 * account, says why the action waits. Anything else the action's own route answers.
 */
export function useActionGuard(): (action: WalletAction, run: () => void) => void {
  const state = useRef<ActionState>(undefined as never)
  state.current = useActionState()
  const mounted = useRef(false)
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return useCallback((action, run) => {
    const verdict = actionVerdict(action, state.current)
    if (verdict === "upgrade") openMigrationDialog({ action })
    else if (verdict === "holding")
      openMigrationDialog({ action, then: () => mounted.current && run() })
    else if (verdict === "moving") showErrorModal(balanceMovingCopy)
    else if (verdict === "backup")
      showErrorModal(action === "savings" ? savingsWaitsCopy : linkWaitsCopy)
    else run()
  }, [])
}
