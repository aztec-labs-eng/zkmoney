/**
 * Drives the session's saved backup-passkey rotation on every wallet route once the PXE is up and
 * the boot order allows, so it advances with Settings closed and after a reload.
 */
import { useEffect } from "react"
import { useAccountContext, useAztecContext, useBootReady } from "@obsidion/front-core"
import type { Address } from "viem"
import { usePxeBoot } from "../../ui/PxeBoot"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { warnFailure } from "./BackupPasskeyPanel"
import { buildBackupFlowDeps } from "./backupPasskeyRuntime"
import { getBackupRotationStore } from "./backupRotationStore"
import { getRotationDriver, ownsRotation } from "./rotationDrive"

export function BackupRotationMount(): null {
  const { obsidionWallet } = useAztecContext()
  const { setObsidionAccount } = useAccountContext()
  const booted = usePxeBoot().bootStatus === "ready"
  const ready = useBootReady("backupRotation")
  useEffect(() => {
    if (!booted || !ready || !obsidionWallet) return
    const driver = getRotationDriver()
    driver.start({
      store: getBackupRotationStore(),
      deps: (owner) =>
        buildBackupFlowDeps({
          wallet: obsidionWallet,
          owner: owner as Address,
          switchAccount: setObsidionAccount,
        }),
      owns: (record) => ownsRotation(record, loadWalletIdentity()?.address),
      report: warnFailure,
    })
    return () => driver.stop()
  }, [booted, ready, obsidionWallet, setObsidionAccount])
  return null
}
