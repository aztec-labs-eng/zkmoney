import type { ReactNode } from "react"
import type { Address } from "viem"
import { Card, Icon } from "@obsidion/web-ds"
import { DepositAddressBlock } from "./DepositAddressBlock"
import {
  DepositTermsRows,
  depositTotal,
  formatTokenAmount,
  type DepositTerms,
} from "./DepositTermsRows"

export interface RegistrationDepositPanelProps extends DepositTerms {
  /** Compact check control, shown beside the address. */
  checkStatus?: ReactNode
  /** Small line under the address ("Checked just now"). */
  checkNote?: ReactNode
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
  const { checkStatus, checkNote } = props
  const { tokenDecimals } = props
  const fmt = (v: bigint) => formatTokenAmount(v, tokenDecimals, tokenSymbol)

  const total = depositTotal(props)
  const seen = received !== undefined && received > 0n ? received : undefined
  // `funded` is the machine's own floor check; the poll only celebrates once the quote is covered —
  // a short deposit keeps the panel so the top-up has its address, QR and shortfall.
  if (funded || (seen !== undefined && seen >= total)) {
    return (
      <div className="ww-deposit-panel ww-deposit-panel--funded">
        <Icon name="check-circle" size={20} color="var(--accent-green)" />
        <span>
          Deposit received{seen ? `: ${fmt(seen)}` : ""}. Confirming your name.
        </span>
      </div>
    )
  }

  const remaining = seen !== undefined && total > seen ? total - seen : undefined

  return (
    <div className="ww-deposit-panel">
      <p className="ww-deposit-panel__lead">
        {remaining ? (
          <>
            {fmt(seen!).replace(` ${tokenSymbol}`, "")} of {fmt(total)} received. Send at least{" "}
            <strong>{fmt(remaining)}</strong> more to
          </>
        ) : total > 0n ? (
          <>
            Send at least <strong>{fmt(total)}</strong> on {chainLabel} to
          </>
        ) : (
          <>
            Send any amount of <strong>{tokenSymbol}</strong> on {chainLabel} to
          </>
        )}
      </p>

      <DepositAddressBlock
        address={address}
        token={token}
        chainId={chainId}
        total={remaining ?? total}
        tokenSymbol={tokenSymbol}
        status={checkStatus}
        statusNote={checkNote}
      />

      <Card radius={12} padding="8px 14px" style={{ alignSelf: "stretch" }}>
        <DepositTermsRows {...props} deadline={deadline} />
      </Card>
    </div>
  )
}
