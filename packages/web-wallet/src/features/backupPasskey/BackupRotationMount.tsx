/**
 * Drives the session's saved backup-passkey rotation on every wallet route once the PXE is up and
 * the first balance is in, so it advances with Settings closed and after a reload.
 */
import { useEffect } from "react"
import { useAfter, type After, useResource } from "@obsidion/front-core"
import type { Address } from "viem"
import { handOffAccount, useSession } from "../../session/session"
import { usePxeBoot } from "../../ui/PxeBoot"
import { warnFailure } from "./BackupPasskeyPanel"
import { buildBackupFlowDeps } from "./backupPasskeyRuntime"
import { getRotationDriver, ownsRotation } from "./rotationDrive"

const AFTER: After = { firstBalance: true }
export function BackupRotationMount(): null {
  const obsidionWallet = useResource(useSession().wallet)
  const booted = usePxeBoot().bootStatus === "ready"
  const session = useSession()
  const { milestones, identity, backupRotations } = session
  const ready = useAfter(milestones, AFTER)
  useEffect(() => {
    if (!booted || !ready || !obsidionWallet || !backupRotations) return
    const driver = getRotationDriver()
    driver.start({
      store: backupRotations,
      deps: (owner) =>
        buildBackupFlowDeps({
          wallet: obsidionWallet,
          owner: owner as Address,
          switchAccount: (account) => handOffAccount(session, account),
          rotations: backupRotations,
        }),
      owns: (record) => ownsRotation(record, identity.get().value?.address),
      report: warnFailure,
    })
    return () => driver.stop()
  }, [booted, ready, obsidionWallet, identity, backupRotations, session])
  return null
}
