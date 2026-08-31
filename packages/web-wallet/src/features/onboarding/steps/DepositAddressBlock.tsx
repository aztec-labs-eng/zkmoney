import { useEffect, type ReactNode } from "react"
import { renderSVG } from "uqr"
import type { Address } from "viem"
import { Card, Icon } from "@obsidion/web-ds"
import { useCopy } from "../../../ui/hooks"
import { reportRegistrationDepositShown } from "../registrationFunnel"
import { buildErc20TransferUri, buildErc20TransferUriWithoutAmount } from "../../requests/eip681"

/**
 * The pay-to piece of the deposit reveal: an EIP-681 QR a scanning wallet opens pre-filled, and
 * the full address with one-tap copy. Shared by the onboarding panel and the feed's detail modal.
 */
export function DepositAddressBlock({
  address,
  token,
  chainId,
  total,
  tokenSymbol,
  qrSize = 150,
  status,
  statusNote,
}: {
  address: Address
  token: Address
  chainId: number
  /** Base units; zero renders an amount-less pay QR. */
  total: bigint
  tokenSymbol: string
  qrSize?: number
  /** Compact live control (the check spinner), right of the address on its own card. */
  status?: ReactNode
  /** Small line under the address, right-aligned ("Checked just now"). */
  statusNote?: ReactNode
}) {
  const { copied, copy } = useCopy()
  useEffect(() => {
    reportRegistrationDepositShown(address)
  }, [address])
  const payUri =
    total > 0n
      ? buildErc20TransferUri({ token, chainId, to: address, rawAmount: total })
      : buildErc20TransferUriWithoutAmount({ token, chainId, to: address })
  return (
    <div className="ww-deposit-address-block">
      <Card radius={12} padding="10px 14px" style={{ alignSelf: "stretch" }}>
        <div className="ww-deposit-address-block__row">
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-deposit-panel__address"
            aria-label="Copy deposit address"
            onClick={() => copy(address)}
          >
            <span className="ww-deposit-panel__address-text">{address}</span>
            <span className="ww-deposit-panel__copy" aria-live="polite">
              {copied ? (
                <>
                  <Icon name="check-circle" size={16} color="var(--accent-green)" />
                  Copied
                </>
              ) : (
                <Icon name="copy" size={16} color="#fff" />
              )}
            </span>
          </button>
          {status != null && <span className="ww-deposit-address-block__status">{status}</span>}
        </div>
      </Card>
      {statusNote != null && <div className="ww-deposit-address-block__note">{statusNote}</div>}
      <Card radius={16} padding={12} style={{ alignSelf: "center" }}>
        <div
          aria-label={`Pay ${tokenSymbol} to the registration deposit address`}
          style={{ width: qrSize, height: qrSize, borderRadius: 10, overflow: "hidden" }}
          dangerouslySetInnerHTML={{ __html: renderSVG(payUri) }}
        />
      </Card>
    </div>
  )
}
