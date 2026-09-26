/**
 * Fresh-address withdrawal detail: the two burns of one group as one sheet. The total over the
 * recipient, then a card per leg with its status, figure and exit, and a way into the leg's own
 * detail. The exits and the funds rerun are the row's own, handed back so one owner drives them.
 */
import {
  swapWithdrawalAmounts,
  withdrawalGroupAmount,
  withdrawalGroupTime,
  worstWithdrawalPhase,
  type WithdrawalGroup,
  type WithdrawalGroupLeg,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { GradientText, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import ethIcon from "../../assets/deposit/ethereum.webp"
import { l1AddressUrl, whenLabel } from "../detailRows"
import { shortAddr, tokenAmount, usdFigure } from "../format"
import { Modal } from "../Modal"
import { DepositFact } from "./DepositFact"
import { DepositStatusValue } from "./DepositStatusValue"
import { withdrawalHeroAmount, withdrawalStatus } from "./WithdrawalDetailModal"

const LEGS: readonly WithdrawalGroupLeg[] = ["gas", "funds"]

/** The gas leg always lands ETH; the funds leg lands whatever the record says it swaps to. */
const legTitle = (leg: WithdrawalGroupLeg, record: WithdrawalRecord): string =>
  leg === "gas" ? "Gas (ETH)" : `Funds (${record.swapOutput ?? "USDC"})`

type PresentLeg = { leg: WithdrawalGroupLeg; record: WithdrawalRecord }

/** The present legs, gas first. */
function presentLegs(group: WithdrawalGroup): PresentLeg[] {
  return LEGS.flatMap((leg): PresentLeg[] => {
    const record = group.legs[leg]
    return record ? [{ leg, record }] : []
  })
}

export function FreshWithdrawalDetailModal({
  group,
  notice,
  legExit,
  onViewLeg,
  onSendRemaining,
  onClose,
}: {
  group: WithdrawalGroup
  /** Full text of the notification that opened this detail. */
  notice?: string
  /** The exit a leg offers, if any: finalize manually, run the swap yourself, or recover. */
  legExit: (record: WithdrawalRecord) => { title: string; onStart: () => void } | undefined
  /** Opens the leg's own detail sheet in place of this one. */
  onViewLeg: (record: WithdrawalRecord) => void
  /** Set when the funds leg may be sent again under this group. */
  onSendRemaining?: () => void
  onClose: () => void
}) {
  const head = group.legs.gas ?? group.records[0]
  const recipientUrl = l1AddressUrl(head.recipient)

  return (
    <Modal
      variant="create"
      label="Withdrawal details"
      className="ww-sheet ww-sheet--detail"
      onClose={onClose}
    >
      <span className="ww-deposit__connect-icon ww-sheet__icon">
        <Icon name="tray-withdraw" size={32} color="#fff" />
      </span>
      <div className="ww-sheet__title">
        <GradientText size={32} weight={700}>
          -{usdFigure(withdrawalGroupAmount(group))}
        </GradientText>
        <small>Withdrawal · {whenLabel(withdrawalGroupTime(group))}</small>
      </div>

      {notice && <p className="ww-txd__notice">{notice}</p>}

      <div className="ww-sheet__facts">
        <DepositFact label="Status">
          <DepositStatusValue {...withdrawalStatus({ phase: worstWithdrawalPhase(group) })} />
        </DepositFact>
        <DepositFact label="To">
          <b>
            {head.recipientAlias && `${head.recipientAlias} · `}
            {recipientUrl ? (
              <a href={recipientUrl} target="_blank" rel="noreferrer">
                {shortAddr(head.recipient)}
              </a>
            ) : (
              shortAddr(head.recipient)
            )}
          </b>
        </DepositFact>
        <DepositFact label="Network">
          <b>
            <img src={ethIcon} alt="" width={16} height={16} />
            Ethereum
          </b>
        </DepositFact>
      </div>

      {presentLegs(group).map(({ leg, record }) => (
        <LegCard
          key={record.localId}
          title={legTitle(leg, record)}
          record={record}
          exit={legExit(record)}
          onView={() => onViewLeg(record)}
        />
      ))}

      {onSendRemaining && (
        <PrimaryGradientButton title="Send remaining funds" onClick={onSendRemaining} />
      )}
    </Modal>
  )
}

function LegCard({
  title,
  record,
  exit,
  onView,
}: {
  title: string
  record: WithdrawalRecord
  exit?: { title: string; onStart: () => void }
  onView: () => void
}) {
  // A failed exit released nothing and a recovered one swapped nothing, so neither has an estimate.
  const unpaid = record.phase === "failed" || record.phase === "recovered"
  const estimate = unpaid ? undefined : swapWithdrawalAmounts(record)?.estimate
  return (
    <div className="ww-sheet__facts" data-leg={record.groupLeg}>
      <DepositFact label={title}>
        <b>{withdrawalHeroAmount(record)}</b>
      </DepositFact>
      <DepositFact label="Status">
        <DepositStatusValue {...withdrawalStatus(record)} />
      </DepositFact>
      {estimate && record.swapOutput && (
        <DepositFact label="Arrives as">
          <b>
            ~{tokenAmount(estimate.outDisplay)} {record.swapOutput}
          </b>
        </DepositFact>
      )}
      {record.phase === "failed" && record.error && (
        <p className="ww-sheet__note">{record.error}</p>
      )}
      <div className="ww-deposit__actions">
        <PrimaryGradientButton title="View" buttonStyle="dark" onClick={onView} />
        {exit && <PrimaryGradientButton title={exit.title} onClick={exit.onStart} />}
      </div>
    </div>
  )
}
