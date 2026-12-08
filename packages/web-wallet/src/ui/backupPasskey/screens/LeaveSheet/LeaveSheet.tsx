import type { BackupRotationPhase } from "@zkmoney/front-core"
import { SheetShell } from "@zkmoney/design-system"
import { useSession } from "../../../../session/session"
import { Modal } from "../../../parts/Modal"
import { reportLeavePrompted } from "@zkmoney/wallet-features/flows/backupPasskey/backupFunnel"
import copy from "@zkmoney/wallet-features/backupPasskey/screens/LeaveSheet/LeaveSheet.copy"

/** Asks before a saved add's sheet closes (`leave`) or drops the attempt (`cancel`). */
export function LeaveSheet({
  kind,
  phase,
  onStay,
  onConfirm,
}: {
  kind: "leave" | "cancel"
  /** The saved attempt's phase, which the answer is reported with. */
  phase: BackupRotationPhase | undefined
  onStay: () => void
  onConfirm: () => void
}) {
  const words = copy[kind]
  const { telemetry } = useSession().page.platform
  const stay = () => {
    reportLeavePrompted(telemetry, kind, "stay", phase)
    onStay()
  }
  const confirm = () => {
    reportLeavePrompted(telemetry, kind, "confirm", phase)
    onConfirm()
  }
  return (
    <Modal variant="create" label={words.title} onClose={stay} className="ww-feedback">
      <SheetShell
        hero="warning"
        title={words.title}
        lead={words.lead}
        primary={{ label: copy.stay, onClick: stay, testId: "backup-stay" }}
        secondary={{ label: words.confirm, onClick: confirm, testId: `backup-${kind}-confirm` }}
      />
    </Modal>
  )
}
