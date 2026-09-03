import { useEffect, useState, type ReactNode } from "react"
import { renderSVG } from "uqr"
import type { Address } from "viem"
import { Icon } from "@obsidion/web-ds"
import { useCopy } from "../../../ui/hooks"
import { reportRegistrationDepositShown } from "../registrationFunnel"
import { buildErc20TransferUri, buildErc20TransferUriWithoutAmount } from "../../requests/eip681"

/** `0x4a88F2...3d6A9f`. The full address rides the copy button's label and title. */
function shorten(address: Address): string {
  return `${address.slice(0, 8)}...${address.slice(-6)}`
}

/**
 * Where to send: one ringed row, the address short enough to check against a wallet's own display
 * and one tap to copy in full. The live check sits at its right.
 */
export function DepositAddressRow({
  address,
  note,
}: {
  address: Address
  /** Small line under the row, right-aligned: when it was last checked, and the retry. */
  note?: ReactNode
}) {
  const { copied, copy } = useCopy()
  useEffect(() => {
    reportRegistrationDepositShown(address)
  }, [address])
  return (
    <>
      <div className="ww-send-to">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-send-to__copy"
          aria-label={`Copy deposit address ${address}`}
          title={address}
          onClick={() => copy(address)}
        >
          <span className="ww-send-to__label">Send to</span>
          <span className="ww-send-to__value">{shorten(address)}</span>
          <span className="ww-send-to__icon" aria-live="polite">
            {copied ? (
              <Icon name="check-circle" size={16} color="var(--accent-green)" />
            ) : (
              <Icon name="copy" size={16} color="#fff" />
            )}
          </span>
        </button>
      </div>
      {note != null && <div className="ww-send-to__note">{note}</div>}
    </>
  )
}

/** A touch device has a wallet app to hand, not a camera pointed at this screen. */
function useCoarsePointer(): boolean {
  const query = "(pointer: coarse)"
  const [coarse, setCoarse] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const mq = window.matchMedia?.(query)
    if (!mq) return
    const onChange = () => setCoarse(mq.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])
  return coarse
}

/**
 * The EIP-681 pay code a scanning wallet opens pre-filled, behind the toggle the design puts it
 * behind. On a touch device the pill hands the URI to a wallet on the same device instead.
 */
export function DepositQrBlock({
  address,
  token,
  chainId,
  total,
  note,
}: {
  address: Address
  token: Address
  chainId: number
  /** Base units; zero renders an amount-less pay code. */
  total: bigint
  /** Sits between the code and the pill, where the design puts the network warning. */
  note?: ReactNode
}) {
  const onDevice = useCoarsePointer()
  const [showQr, setShowQr] = useState(false)
  const payUri =
    total > 0n
      ? buildErc20TransferUri({ token, chainId, to: address, rawAmount: total })
      : buildErc20TransferUriWithoutAmount({ token, chainId, to: address })
  return (
    <>
      {showQr && !onDevice && (
        <div className="ww-deposit-qr">
          <div
            className="ww-deposit-qr__code"
            aria-label="Pay the registration deposit address"
            dangerouslySetInnerHTML={{ __html: renderSVG(payUri) }}
          />
        </div>
      )}
      {note}
      {onDevice ? (
        <a className="zkm-pressable ww-qr-toggle" href={payUri}>
          <span>Open in wallet</span>
          <Icon name="wallet" size={20} color="#fff" />
        </a>
      ) : (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-qr-toggle"
          aria-expanded={showQr}
          onClick={() => setShowQr((open) => !open)}
        >
          <span>{showQr ? "Hide QR" : "Show QR"}</span>
          <Icon name="qr-code" size={20} color="#fff" />
        </button>
      )}
    </>
  )
}
