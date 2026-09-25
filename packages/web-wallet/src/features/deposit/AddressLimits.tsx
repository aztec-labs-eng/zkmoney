import { formatUnits } from "viem"
import { DEPOSIT_LIMIT_BASIS, formatPublicLimit, nominalValuationNote } from "../limits/publicLimit"

/** Shown where a route cannot establish a maximum. */
export const MAX_SEND_UNAVAILABLE = "Unavailable"

/** `2,500 DAI`: exact, with the integer part grouped. */
export function tokenAmountLabel(atomic: bigint, decimals: number, symbol: string): string {
  const [whole, fraction] = formatUnits(atomic, decimals).split(".")
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `${fraction ? `${grouped}.${fraction}` : grouped} ${symbol}`
}

/**
 * The limits for an address or QR payment. It stays on screen, apart from any dismissible warning,
 * so a payer sees them every time the address is shown.
 */
export function AddressLimits({
  symbol,
  decimals,
  maxSendAtomic,
  maxCreditAtomic,
  checking = false,
  swapInto,
}: {
  /** The token the payer sends. */
  symbol: string
  decimals: number
  /** Undefined when the route cannot establish it. */
  maxSendAtomic?: bigint
  /** What arrives at the maximum send, in `symbol`; undefined when the route cannot state it. */
  maxCreditAtomic?: bigint
  /** An input to the maximum is still being read. */
  checking?: boolean
  /** The settlement token that `symbol` is swapped into before crediting. */
  swapInto?: string
}) {
  const label = (atomic: bigint | undefined) =>
    checking
      ? "Checking…"
      : atomic === undefined
      ? MAX_SEND_UNAVAILABLE
      : tokenAmountLabel(atomic, decimals, symbol)
  return (
    <div className="ww-deposit__facts ww-address-limits" data-testid="address-limits">
      <div className="ww-deposit__fact">
        <span>Maximum per deposit</span>
        <b>{formatPublicLimit()}</b>
      </div>
      <div className="ww-deposit__fact">
        <span>Maximum send amount</span>
        <b data-testid="address-limits-max-send">{label(maxSendAtomic)}</b>
      </div>
      <div className="ww-deposit__fact">
        <span>Maximum received</span>
        <b data-testid="address-limits-max-credit">{label(maxCreditAtomic)}</b>
      </div>
      <p className="ww-limits__note">
        Maximum is the amount {DEPOSIT_LIMIT_BASIS}. {nominalValuationNote(symbol)}
        {swapInto &&
          ` ${symbol} is swapped to ${swapInto} at the market rate, so the ${swapInto} credited can differ.`}
      </p>
    </div>
  )
}
