import type { ReactNode } from "react"
import { Modal } from "../parts/Modal"
import { GradientText, Icon } from "@obsidion/web-ds"
import { CornerButton } from "../parts/flow/CornerButton/CornerButton"
import { shortL1Addr } from "../parts/format"
import { GradientQrCard } from "../parts/GradientQrCard"

export function DepositQrSheet({
  address,
  paymentUri,
  copied,
  title = "Deposit address",
  limits,
  onCopy,
  onClose,
}: {
  address: string
  paymentUri: string
  copied: boolean
  title?: string
  limits?: ReactNode
  onCopy: () => void
  onClose: () => void
}) {
  return (
    <Modal variant="bare" label={title} className="ww-deposit-warning" onClose={onClose}>
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" onClick={onClose} />
      </div>
      <span className="ww-deposit__connect-icon ww-deposit-warning__icon">
        <Icon name="wallet" size={32} color="#fff" />
      </span>
      <GradientText size={24} weight={700}>
        {title}
      </GradientText>
      <GradientQrCard
        payload={paymentUri}
        label={shortL1Addr(address)}
        ariaLabel={`${title} QR code`}
        copied={copied}
        onCopy={onCopy}
      />
      {limits}
    </Modal>
  )
}
