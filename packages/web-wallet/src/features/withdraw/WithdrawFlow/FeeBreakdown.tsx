import { useId, useState } from "react"
import { GradientText, TopNavIconButton } from "@obsidion/web-ds"
import { InfoButton } from "../../limits/InfoButton"
import { Modal } from "../../../ui/Modal"
import { DepositFact } from "../../../ui/screens/DepositFact"
import { useMediaQuery } from "../../../ui/usePhoneLayout"
import copy from "./WithdrawFlow.copy"

export interface FeeRow {
  label: string
  value: string
}

const fb = copy.review.feeBreakdown

/**
 * The fee's info icon: hovering or focusing it shows what the fee is made of, and on a device
 * that cannot hover a tap opens it as a sheet.
 */
export function FeeInfoButton({ rows, total }: { rows: FeeRow[]; total: string }) {
  const id = useId()
  const touch = useMediaQuery("(hover: none)")
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  if (touch)
    return (
      <>
        <InfoButton
          label={copy.review.feeInfo}
          testId="withdraw-fee-info"
          icon="information-line"
          className="ww-info-button--outline"
          onClick={() => setOpen(true)}
        />
        {open && (
          <Modal
            variant="bare"
            label={fb.title}
            className="ww-deposit-warning ww-deposit-sheet"
            onClose={close}
          >
            <div className="ww-deposit-warning__close">
              <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
            </div>
            <div className="ww-deposit-sheet__head">
              <GradientText size={24} weight={700}>
                {fb.title}
              </GradientText>
            </div>
            <div className="ww-sheet__facts">
              {rows.map((row) => (
                <DepositFact key={row.label} label={row.label}>
                  <b>{row.value}</b>
                </DepositFact>
              ))}
              <hr className="ww-divider" />
              <DepositFact label={fb.total}>
                <b>{total}</b>
              </DepositFact>
            </div>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
              onClick={close}
            >
              {fb.close}
            </button>
          </Modal>
        )}
      </>
    )
  return (
    <span className="ww-fee-info">
      <InfoButton
        label={copy.review.feeInfo}
        testId="withdraw-fee-info"
        icon="information-line"
        className="ww-info-button--outline"
        describedBy={id}
      />
      <span id={id} className="ww-fee-pop" role="tooltip">
        {rows.map((row) => (
          <span key={row.label} className="ww-fee-pop__row">
            {row.label}
            <b>{row.value}</b>
          </span>
        ))}
        <hr className="ww-divider" />
        <span className="ww-fee-pop__row">
          {fb.total}
          <b>{total}</b>
        </span>
      </span>
    </span>
  )
}
