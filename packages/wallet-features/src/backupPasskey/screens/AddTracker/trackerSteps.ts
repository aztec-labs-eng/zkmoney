import { fmt } from "../../../fmt"
import type { BackupProgress } from "../../../flows/backupPasskey/backupScreen"
import copy from "./AddTracker.copy"

export const stepCounter = ({ step }: Pick<BackupProgress, "step">) => fmt(copy.progress, { step })

export const rowLabels = ({ step }: Pick<BackupProgress, "step">) =>
  [
    copy.saved,
    step > 2 ? copy.approvedAndPaid : copy.pay,
    step > 3 ? copy.confirmed : step === 3 ? copy.waiting : copy.wait,
    step === 4 ? copy.moving : copy.move,
  ] as const
