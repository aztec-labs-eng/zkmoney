import { GradientText, Icon, type StatusBadgeStyle } from "@obsidion/web-ds"
import { UNSTAKE_SLIPPAGE_BPS } from "@obsidion/front-core"
import ethIcon from "../../assets/deposit/ethereum.webp"
import { l1AddressUrl, l1TxUrl, whenLabel } from "../../ui/detailRows"
import { tokenAmount, usdAtomic } from "../../ui/format"
import { L1AddressLabel } from "../../ui/L1AddressLabel"
import { Modal } from "../../ui/Modal"
import { DepositFact } from "../../ui/screens/DepositFact"
import { DepositHashFact } from "../../ui/screens/DepositHashFact"
import { DepositStatusValue } from "../../ui/screens/DepositStatusValue"
import { formatUnits } from "viem"
import type { UnstakeView } from "./unstakeGateway"
import { unstakeLines } from "./unstakeCopy"
import { formatAztec } from "./stakingFormat"
import { partAmount, partBadge, partStatus, type UnstakePart } from "./UnstakeRow"

function statusOf(
  part: UnstakePart,
  view: UnstakeView,
  waitDays?: number,
): { label: string; badge: StatusBadgeStyle } {
  const status = partStatus(part)
  if (status === "Failed") return { label: "Failed", badge: "failed" }
  if (!status) return { label: "Completed", badge: "paid" }
  const lines = unstakeLines(view, Date.now(), waitDays)
  const key = `${part.record.id}:${part.queued ? `q${part.index - 1}` : "run"}`
  const line =
    lines.find((l) => l.key === key) ?? lines.find((l) => l.key === `${part.record.id}:run`)
  return { label: line?.text ?? "Pending", badge: "pending" }
}

/** One unstake part, laid out like every other transaction: the AZTEC that left staking and the DAI it became. */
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
  const { leg, record } = part
  const status = statusOf(part, view, waitDays)
  const failed = status.badge === "failed"
  const arrived = leg.deposits.length > 0
  const approx = arrived || failed ? "" : "≈ "
  const received = `${approx}${usdAtomic(partAmount(part))}`
  const txHash = leg.deposits.find((d) => d.txHash)?.txHash
  const stakingUrl = l1AddressUrl(record.stakingAccount)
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
          {approx}+{usdAtomic(partAmount(part))}
        </GradientText>
        <small>
          {partBadge(part)} · {whenLabel(record.startTime)}
        </small>
      </div>

      <div className="ww-sheet__facts">
        <DepositFact label="Status">
          <DepositStatusValue {...status} />
        </DepositFact>
        <DepositFact label="From">
          <b>
            Staking ·{" "}
            {stakingUrl ? (
              <a href={stakingUrl} target="_blank" rel="noreferrer">
                <L1AddressLabel address={record.stakingAccount} />
              </a>
            ) : (
              <L1AddressLabel address={record.stakingAccount} />
            )}
          </b>
        </DepositFact>
        {txHash ? (
          <DepositHashFact label="Tx hash" hash={txHash} url={l1TxUrl(txHash)} />
        ) : (
          <DepositFact label="Tx hash">
            <b>--</b>
          </DepositFact>
        )}
        <DepositFact label="Token">
          <b>AZTEC</b>
        </DepositFact>
        <DepositFact label="Network">
          <b>
            <img src={ethIcon} alt="" width={16} height={16} />
            Ethereum (ERC20)
          </b>
        </DepositFact>
        <DepositFact label="Sent">
          <b>
            {leg.assets
              ? formatAztec(BigInt(leg.assets))
              : `${tokenAmount(formatUnits(BigInt(leg.shares), 18))} vault shares`}
          </b>
        </DepositFact>
        {leg.fee && !failed && (
          <DepositFact label="Fee">
            <b>
              {leg.feeIsCap ? "up to " : ""}
              {usdAtomic(BigInt(leg.fee))}
            </b>
          </DepositFact>
        )}
        <DepositHashFact label="Escrow" hash={leg.escrow} url={l1AddressUrl(leg.escrow)} />
        {!failed && (
          <>
            <hr className="ww-divider" />
            <DepositFact label="Received">
              <b>{received}</b>
            </DepositFact>
          </>
        )}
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
