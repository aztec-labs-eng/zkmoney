import { GradientText, Icon, TopNavIconButton } from "@obsidion/web-ds"
import { renderSVG } from "uqr"
import walletLineIcon from "../../assets/deposit/wallet-line.svg"
import { shortAddr } from "../../ui/format"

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
        <div className="ww-deposit-qr">
          <div
            aria-label="Deposit address QR code"
            className="ww-deposit-qr__code"
            dangerouslySetInnerHTML={{
              __html: renderSVG(paymentUri, { whiteColor: "transparent", blackColor: "#fff" }),
            }}
          />
          <button
            type="button"
            className="zkm-btn-reset ww-deposit-qr__addr"
            onClick={onCopy}
            title={address}
          >
            {shortAddr(address)}
            <Icon name={copied ? "check" : "copy"} size={16} />
          </button>
        </div>
      </div>
    </div>
  )
}
