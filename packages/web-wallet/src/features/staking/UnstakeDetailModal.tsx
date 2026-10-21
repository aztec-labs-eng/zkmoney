import { GradientText, Icon, type StatusBadgeStyle } from "@obsidion/web-ds"
import { UNSTAKE_SLIPPAGE_BPS } from "@obsidion/front-core"
import { l1AddressUrl, l1TxUrl, whenLabel } from "../../ui/detailRows"
import { usdAtomic } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { DepositFact } from "../../ui/screens/DepositFact"
import { DepositHashFact } from "../../ui/screens/DepositHashFact"
import { DepositStatusValue } from "../../ui/screens/DepositStatusValue"
import type { UnstakeView } from "./unstakeGateway"
import { unstakeLines } from "./unstakeCopy"
import { partAmount, partBadge, partStatus, type UnstakePart } from "./UnstakeRow"

function statusOf(
  part: UnstakePart,
  view: UnstakeView,
  waitDays?: number,
): { label: string; badge: StatusBadgeStyle } {
  const status = partStatus(part)
  if (status === "Failed") return { label: "Failed", badge: "failed" }
  if (!status) return { label: "Complete", badge: "paid" }
  const lines = unstakeLines(view, Date.now(), waitDays)
  const key = `${part.record.id}:${part.queued ? `q${part.index - 1}` : "run"}`
  const line =
    lines.find((l) => l.key === key) ?? lines.find((l) => l.key === `${part.record.id}:run`)
  return { label: line?.text ?? "Pending", badge: "pending" }
}

export function UnstakeDetailModal({
  part,
  view,
  waitDays,
  onClose,
}: {
  part: UnstakePart
  view: UnstakeView
  waitDays?: number
  onClose: () => void
}) {
  const status = statusOf(part, view, waitDays)
  const arrived = part.leg.deposits.length > 0
  return (
    <Modal
      variant="create"
      label="Unstake details"
      className="ww-sheet ww-sheet--detail"
      onClose={onClose}
    >
      <span className="ww-deposit__connect-icon ww-sheet__icon">
        <Icon name="earn" size={32} color="#fff" />
      </span>
      <div className="ww-sheet__title">
        <GradientText size={32} weight={700}>
          {arrived || status.badge === "failed" ? "" : "≈ "}+{usdAtomic(partAmount(part))}
        </GradientText>
        <small>
          {partBadge(part)} · {whenLabel(part.record.startTime)}
        </small>
      </div>

      <div className="ww-sheet__facts">
        <DepositFact label="Status">
          <DepositStatusValue {...status} />
        </DepositFact>
        <DepositFact label="Paid from">
          <b>{part.queued ? "A validator exit" : "The vault's free AZTEC"}</b>
        </DepositFact>
        <DepositFact label="To">
          <b>Main Account</b>
        </DepositFact>
        {part.leg.deposits.map(
          (d, i) =>
            d.txHash && (
              <DepositHashFact
                key={d.inboxIndex}
                label={part.leg.deposits.length > 1 ? `Deposit tx ${i + 1}` : "Deposit tx"}
                hash={d.txHash}
                url={l1TxUrl(d.txHash)}
              />
            ),
        )}
        <DepositHashFact
          label="Escrow"
          hash={part.leg.escrow}
          url={l1AddressUrl(part.leg.escrow)}
        />
      </div>
      {part.queued && status.badge === "pending" && (
        <p className="ww-sheet__note">
          Once a validator exits, this part is sold at no worse than{" "}
          {Number(UNSTAKE_SLIPPAGE_BPS) / 100}% below recent prices and the DAI arrives in your
          balance on its own.
        </p>
      )}
    </Modal>
  )
}
