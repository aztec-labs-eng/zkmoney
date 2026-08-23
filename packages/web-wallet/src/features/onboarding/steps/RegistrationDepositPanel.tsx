import { renderSVG } from "uqr"
import type { Address } from "viem"
import { formatDateLabel, formatTimeLabel } from "@obsidion/front-core"
import { Card, Icon } from "@obsidion/web-ds"
import { useCopy } from "../../../ui/hooks"
import { buildErc20TransferUri, buildErc20TransferUriWithoutAmount } from "../../requests/eip681"
import {
  DepositTermsRows,
  depositTotal,
  formatTokenAmount,
  type DepositTerms,
} from "./DepositTermsRows"

export interface RegistrationDepositPanelProps extends DepositTerms {
  /** The registration SIPA a sender funds to register the name. */
  address: Address
  /** The fee token the deposit is paid in, on `chainId`. */
  token: Address
  chainId: number
  /** Where the deposit is sent, for copy. */
  chainLabel: string
  /** NameClaim deadline, unix seconds. */
  deadline?: number
  /** `record.phase === "funded"`: the deposit already landed and the sweep is pending. */
  funded: boolean
  /** The balance seen at the address before the machine caught up, in base units. */
  received?: bigint
}

/**
 * The campaign deposit reveal (registration-fee.md Campaign): how much to send, where, and by
 * when. The QR is an EIP-681 token transfer to the SIPA, so a scanning wallet opens pre-filled with
 * the token, chain, recipient and amount. Renders inside the onboarding "pending" step, which owns
 * the controls around it.
 */
export function RegistrationDepositPanel(props: RegistrationDepositPanelProps) {
  const { address, token, chainId, chainLabel, deadline, funded, received, tokenSymbol } = props
  const { tokenDecimals } = props
  const { copied, copy } = useCopy()

  const seen = received !== undefined && received > 0n ? received : undefined
  if (funded || seen !== undefined) {
    return (
      <div className="ww-deposit-panel ww-deposit-panel--funded">
        <Icon name="check-circle" size={20} color="var(--accent-green)" />
        <span>
          Deposit received{seen ? `: ${formatTokenAmount(seen, tokenDecimals, tokenSymbol)}` : ""}.
          Confirming your name.
        </span>
      </div>
    )
  }

  const total = depositTotal(props)
  const payUri =
    total > 0n
      ? buildErc20TransferUri({ token, chainId, to: address, rawAmount: total })
      : buildErc20TransferUriWithoutAmount({ token, chainId, to: address })
  const deadlineMs = deadline === undefined ? undefined : deadline * 1000

  return (
    <div className="ww-deposit-panel">
      <div className="ww-deposit-panel__amount">
        <span className="ww-deposit-panel__amount-label">Send at least</span>
        <span className="ww-deposit-panel__amount-value">
          {total > 0n
            ? formatTokenAmount(total, tokenDecimals, tokenSymbol)
            : `Any amount of ${tokenSymbol}`}
        </span>
        <span className="ww-deposit-panel__amount-note">on {chainLabel} to the address below</span>
      </div>

      <Card radius={12} padding="10px 14px" style={{ alignSelf: "stretch" }}>
        <DepositTermsRows {...props} />
      </Card>

      <Card radius={16} padding={12} style={{ alignSelf: "center" }}>
        <div
          aria-label={`Pay ${tokenSymbol} to the registration deposit address`}
          style={{ width: 150, height: 150, borderRadius: 10, overflow: "hidden" }}
          dangerouslySetInnerHTML={{ __html: renderSVG(payUri) }}
        />
      </Card>

      <Card radius={12} padding="10px 14px" style={{ alignSelf: "stretch" }}>
        <div
          style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}
          onClick={() => copy(address)}
          role="button"
          aria-label="Copy deposit address"
        >
          <span
            style={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontSize: 13,
              fontFamily: "monospace",
            }}
          >
            {address}
          </span>
          <Icon name="copy" size={16} color={copied ? "var(--accent-green)" : "#fff"} />
        </div>
      </Card>

      {deadlineMs !== undefined && (
        <p className="ww-deposit-panel__lede">
          Reserved for you until {formatDateLabel(deadlineMs)}, {formatTimeLabel(deadlineMs)}.
        </p>
      )}
    </div>
  )
}
