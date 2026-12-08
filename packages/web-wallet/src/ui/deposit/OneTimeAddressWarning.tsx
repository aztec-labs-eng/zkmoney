import { Modal } from "../parts/Modal"
import { useState } from "react"
import { GradientText, Icon, PrimaryGradientButton } from "@zkmoney/design-system"
import { CornerButton } from "../parts/flow/CornerButton/CornerButton"
import { ADDRESS_RECHECK_NOTE } from "@zkmoney/wallet-features/limits/limitsCopy"
import copy from "@zkmoney/wallet-features/deposit/OneTimeAddressWarning/OneTimeAddressWarning.copy"
import { fmt } from "../../lib/fmt"

export interface OneTimeAddressPoint {
  id: "loss" | "rotates" | "single-use"
  icon: string
  title: string
  body: string
}

/** What a payer has to know about a single-use SIPA address, wherever one is shown. */
export function oneTimeAddressPoints(symbol: string): OneTimeAddressPoint[] {
  const { loss, rotates, singleUse } = copy.points
  return [
    { id: "loss", icon: "coins", title: loss.title, body: fmt(loss.body, { symbol }) },
    { id: "rotates", icon: "history-clock", ...rotates },
    { id: "single-use", icon: "shield-check", ...singleUse },
  ]
}

export function OneTimeAddressPoints({ points }: { points: OneTimeAddressPoint[] }) {
  return (
    <div className="ww-deposit-warning__points">
      {points.map((p) => (
        <div key={p.id} className="ww-deposit-warning__point">
          <span className="ww-deposit-warning__point-icon">
            <Icon name={p.icon} size={24} color="var(--ink)" />
          </span>
          <span className="ww-deposit__connect-text">
            <b>{p.title}</b>
            <span>{p.body}</span>
          </span>
        </div>
      ))}
    </div>
  )
}

/** The dialog in front of Copy and Show QR. `capacityWarning` is said every time it is set. */
export function OneTimeAddressWarning({
  capacityWarning,
  onClose,
  onGotIt,
}: {
  /** Shared capacity is zero or not confirmed for this address. */
  capacityWarning?: string
  onClose: () => void
  onGotIt: () => void
}) {
  // A reading that improves while the dialog is open does not empty it: the last warning stays.
  const [shownWarning, setShownWarning] = useState(capacityWarning)
  if (capacityWarning && capacityWarning !== shownWarning) setShownWarning(capacityWarning)

  return (
    <Modal variant="bare" label={copy.label} className="ww-deposit-warning" onClose={onClose}>
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" onClick={onClose} />
      </div>
      <span className="ww-deposit__connect-icon ww-deposit-warning__icon">
        <Icon name="alert-triangle" size={32} color="#fff" />
      </span>
      <GradientText size={24} weight={700}>
        {copy.title}
      </GradientText>
      {shownWarning && (
        <div
          className="ww-deposit-warning__capacity"
          role="alert"
          data-testid="address-capacity-warning"
        >
          <p>{shownWarning}</p>
          <p>{ADDRESS_RECHECK_NOTE}</p>
        </div>
      )}
      <div className="ww-deposit-warning__actions">
        <PrimaryGradientButton
          title={copy.gotIt}
          onClick={onGotIt}
          style={{ width: 166, height: 48 }}
        />
      </div>
    </Modal>
  )
}
