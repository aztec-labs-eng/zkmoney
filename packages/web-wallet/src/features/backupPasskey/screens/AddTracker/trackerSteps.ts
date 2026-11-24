import { fmt } from "../../../../lib/fmt"
import type { BackupProgress } from "@obsidion/wallet-features/engine/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/AddTracker/AddTracker.copy"

/** "Step N of 4", N the tracker's current row: every sheet of the add counts its step here. */
export const stepCounter = ({ step }: Pick<BackupProgress, "step">) => fmt(copy.progress, { step })

/** The add's four rows by name, the same on every sheet; each says when it is under way or done. */
export const rowLabels = ({ step }: Pick<BackupProgress, "step">) =>
  [
    copy.saved,
    step > 2 ? copy.approvedAndPaid : copy.pay,
    step > 3 ? copy.confirmed : step === 3 ? copy.waiting : copy.wait,
    step === 4 ? copy.moving : copy.move,
  ] as const
