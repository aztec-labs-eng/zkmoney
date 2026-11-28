import type { RotationDrive } from "../../core/rotation/rotationDriver"
import type { BackupRotationRecord } from "./backupRotations"

/**
 * Whether the record changes the account at `address`: the one-key account its change was built
 * over, or the two-key account the re-root moves the wallet to.
 */
export function ownsRotation(record: BackupRotationRecord, address: string | undefined): boolean {
  if (!address) return false
  const own = address.toLowerCase()
  return (
    record.rotation?.builtOver.l2Address.toLowerCase() === own ||
    record.plan?.address.toLowerCase() === own
  )
}

/** A step waiting on the user's tap: a chunk's send, or a retry of a paused or declined move. */
export const awaitsApproval = (drive: RotationDrive) =>
  drive.resume?.wait === "approval" ||
  drive.resume?.wait === "declined" ||
  drive.record.attention === "move"

/** Whether a saved add waits on the user's tap to move on. */
export const approvalWaiting = (drives: ReadonlyMap<string, RotationDrive>) =>
  [...drives.values()].some((drive) => awaitsApproval(drive) && !drive.approving)
