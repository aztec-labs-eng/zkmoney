import { GradientText, TopNavIconButton } from "@obsidion/web-ds"
import walletLineIcon from "../../assets/deposit/wallet-line.svg"
import { shortAddr } from "../../ui/format"
import { GradientQrCard } from "../../ui/GradientQrCard"

/** White-on-gradient QR of an EIP-681 ERC-20 transfer URI — wallets scan it and pre-fill send. */
export function DepositQrSheet({
  address,
  paymentUri,
  copied,
  onCopy,
  onClose,
}: {
  address: string
  paymentUri: string
  copied: boolean
  onCopy: () => void
  onClose: () => void
}) {
  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div className="ww-modal ww-deposit-warning" onClick={(e) => e.stopPropagation()}>
        <div className="ww-deposit-warning__close">
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
        <span className="ww-deposit__connect-icon ww-deposit-warning__icon">
          <img src={walletLineIcon} alt="" width={32} height={29} />
        </span>
        <GradientText size={24} weight={700}>
          Deposit address
        </GradientText>
        <GradientQrCard
          payload={paymentUri}
          label={shortAddr(address)}
          ariaLabel="Deposit address QR code"
          copied={copied}
          onCopy={onCopy}
        />
      </div>
    </div>
  )
}
