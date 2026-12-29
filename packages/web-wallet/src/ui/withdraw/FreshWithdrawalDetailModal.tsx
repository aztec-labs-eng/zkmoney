/**
 * Legacy fresh-address withdrawal detail: the two burns of one group as one sheet. The total over
 * the recipient, then a row per leg with its figure and status. A row opens the leg's own detail,
 * where its exit and its error live.
 */
import { Fragment } from "react"
import {
  isFundsLegUnsent,
  swapWithdrawalAmounts,
  withdrawalGroupAmount,
  withdrawalGroupTime,
  worstWithdrawalPhase,
  type WithdrawalGroup,
  type WithdrawalRecord,
  withdrawalWait,
} from "@obsidion/front-core"
import withdrawalPhaseCopy from "@obsidion/wallet-features/withdraw/withdrawalPhase.copy"
import copy from "@obsidion/wallet-features/withdraw/FreshWithdrawalDetailModal.copy"
import { WITHDRAWAL_PHASE_COPY } from "@obsidion/wallet-features/withdraw/withdrawalPhase"
import { GradientText, Icon } from "@obsidion/web-ds"
import ethIcon from "../../assets/deposit/ethereum.webp"
import { fmt } from "../../lib/fmt"
import { useL1Links, whenLabel } from "../parts/detailRows"
import { tokenAmount, usdFigure } from "../parts/format"
import { L1AddressLabel } from "../parts/L1AddressLabel"
import { Modal } from "../parts/Modal"
import { DepositFact } from "../parts/DepositFact"
import { DepositStatusValue } from "../parts/DepositStatusValue"
import { withdrawalHeroAmount } from "@obsidion/wallet-features/flows/withdraw/withdrawalHeroAmount"
import { withdrawalStatus } from "./WithdrawalDetailModal"
import { waitingNote } from "@obsidion/wallet-features/withdraw/waitingNote"

export function FreshWithdrawalDetailModal({
  group,
  now,
  notice,
  onViewLeg,
  onClose,
}: {
  group: WithdrawalGroup
  /** The page clock's time, ms epoch, which the group's wait is measured against. */
  now: number
  /** Full text of the notification that opened this detail. */
  notice?: string
  /** Opens the leg's own detail sheet in place of this one. */
  onViewLeg: (record: WithdrawalRecord) => void
  onClose: () => void
}) {
  const { l1AddressUrl } = useL1Links()
  const head = group.legs.gas ?? group.records[0]
  const recipientUrl = l1AddressUrl(head.recipient)
  const legs = [group.legs.gas, group.legs.funds].flatMap((record) => record ?? [])
  // The wait the group is in is the leg that sets its status.
  const worst = worstWithdrawalPhase(group)
  const waiting = legs.find((record) => record.phase === worst) ?? legs[0]!
  const note = waitingNote(waiting, withdrawalWait(waiting, now))
  // Only the gas reached the address: the funds never left the balance.
  const unsent = isFundsLegUnsent(group)
  const status = unsent
    ? { label: withdrawalPhaseCopy.fundsUnsent, badge: "failed" as const }
    : withdrawalStatus({ phase: worst })

  return (
    <Modal
      variant="create"
      label={copy.label}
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
        <small>{fmt(copy.when, { when: whenLabel(withdrawalGroupTime(group), now) })}</small>
      </div>

      {notice && <p className="ww-txd__notice">{notice}</p>}

      <div className="ww-sheet__facts">
        <DepositFact label={copy.status}>
          <DepositStatusValue {...status} />
        </DepositFact>
        <DepositFact label={copy.to}>
          <b>
            <L1AddressLabel
              address={head.recipient}
              name={head.recipientAlias || undefined}
              href={recipientUrl}
            />
          </b>
        </DepositFact>
        <DepositFact label={copy.network}>
          <b>
            <img src={ethIcon} alt="" width={16} height={16} />
            {copy.ethereum}
          </b>
        </DepositFact>
      </div>

      {legs.length > 0 && (
        <div className="ww-sheet__facts">
          {legs.map((record, i) => {
            // A failed exit and a recovered one swapped nothing, so neither has an estimate.
            const unpaid = record.phase === "failed" || record.phase === "recovered"
            const estimate = unpaid ? undefined : swapWithdrawalAmounts(record)?.estimate
            const status = withdrawalStatus(record)
            return (
              <Fragment key={record.localId}>
                {i > 0 && <hr className="ww-divider" />}
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable ww-sheet__fact"
                  data-leg={record.groupLeg}
                  onClick={() => onViewLeg(record)}
                >
                  <span className="ww-deposit__connect-text">
                    <b>{record.groupLeg === "gas" ? copy.legs.gas : copy.legs.funds}</b>
                    {/* The no-break space keeps the unit with its figure in a narrow column. */}
                    {estimate && record.swapOutput && (
                      <span>
                        ~{tokenAmount(estimate.outDisplay)}&nbsp;{record.swapOutput}
                      </span>
                    )}
                  </span>
                  <b className="ww-fresh__to">
                    {withdrawalHeroAmount(record)}
                    {/* The feed's short wording fits one line of a phone's column. */}
                    <DepositStatusValue
                      badge={status.badge}
                      label={WITHDRAWAL_PHASE_COPY[record.phase].pill ?? status.label}
                    />
                  </b>
                  <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
                </button>
              </Fragment>
            )
          })}
        </div>
      )}

      {unsent ? (
        <p className="ww-sheet__note">{copy.fundsUnsent}</p>
      ) : (
        note && <p className="ww-sheet__note">{note}</p>
      )}
    </Modal>
  )
}
