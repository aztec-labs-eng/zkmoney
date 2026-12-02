/** Process manually: the user sends an old-version withdrawal's refund no relayer sent. */
import type { OldVersionRefund, OldVersionWithdrawal } from "@obsidion/front-core"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"
import { l1ChainFor } from "@obsidion/wallet-features/flows/walletChains"
import { showReportableError } from "../../errors/errorModal"
import { useAnalytics } from "../../lib/analytics"
import { shortL1Addr, usdAtomicFloor } from "../parts/format"
import { ManualExitSheet } from "./ManualExitSheet"
import { selfRefundOldVersion } from "@obsidion/wallet-features/flows/withdraw/oldVersionSelfRefund"
import { useSession } from "../../session/session"
import { refundedMoves } from "@obsidion/front-core"
import { failureCode } from "@obsidion/wallet-features/failureCode"
import { fmt } from "../../lib/fmt"
import recovery from "@obsidion/wallet-features/withdraw/withdrawalRecovery.copy"
import copy from "@obsidion/wallet-features/withdraw/OldVersionRefundExitModal.copy"

export function OldVersionRefundExitModal({
  record,
  refund,
  onClose,
}: {
  record: OldVersionWithdrawal
  refund: OldVersionRefund
  onClose: () => void
}) {
  const analytics = useAnalytics()
  const session = useSession()
  const { page } = session
  const { config } = page
  const amount = usdAtomicFloor(BigInt(refund.usd))
  const recipient = shortL1Addr(record.to)
  return (
    <ManualExitSheet
      label={recovery.label}
      title={recovery.title}
      doneTitle={recovery.doneTitle}
      explainer={copy.explainer}
      facts={
        <>
          <ConfirmationSheetDetailRow label={recovery.amount} value={amount} />
          <ConfirmationSheetDetailRow label={recovery.recipient} value={recipient} />
          <ConfirmationSheetDetailRow
            label={recovery.network}
            value={l1ChainFor(config.l1ChainId).name}
          />
        </>
      }
      buttonTitle={copy.button}
      run={(opts) => selfRefundOldVersion(page, refundedMoves(session), record, refund, opts)}
      onError={(e) => {
        analytics.fireEvent("action_failed", {
          action: "withdraw:old-version-self-refund",
          code: failureCode(e),
        })
        showReportableError(e, "withdraw:old-version-self-refund", { title: copy.failed })
      }}
      done={fmt(recovery.released, { amount, recipient })}
      onClose={onClose}
    />
  )
}
