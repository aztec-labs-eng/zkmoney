import { formatUnits } from "viem"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"

/** Amount in the token's display units, trimmed. */
export function formatTokenAmount(amount: bigint, decimals: number, symbol: string): string {
  return `${formatUnits(amount, decimals)} ${symbol}`
}

export interface DepositTerms {
  /** `RegistrationController.REGISTRATION_MIN`, in the fee token's base units. Shown as the opening
   *  balance: it is not spent on the tag, it lands in the wallet. */
  minimum: bigint
  /** Owed above the minimum, in the fee token's base units: the tag price, or for a free tag the
   *  relayer's sweep fee, which no signed fee can dip below. */
  fee: bigint
  tokenSymbol: string
  tokenDecimals: number
  /** The campaign waived the tag price; `fee` is then the relayer's cut. */
  free: boolean
}

/** What a deposit must cover: the floor plus the fee. */
export function depositTotal({ minimum, fee }: DepositTerms): bigint {
  return minimum + fee
}

/**
 * What the deposit buys: the total, ruled off from the split it covers.
 */
export function DepositTermsRows({
  networkLabel,
  ...terms
}: DepositTerms & {
  /** The chain the deposit is sent on, e.g. "Ethereum (ERC20)". */
  networkLabel?: string
}) {
  const { minimum, fee, tokenSymbol, tokenDecimals, free } = terms
  const amount = (v: bigint) => formatTokenAmount(v, tokenDecimals, tokenSymbol)
  const total = depositTotal(terms)
  return (
    <div className="ww-deposit-terms">
      <ConfirmationSheetDetailRow label="Total to send" value={<strong>{amount(total)}</strong>} />
      <ConfirmationSheetDetailRow
        label="Tag price"
        value={free ? <span style={{ color: "var(--accent-green)" }}>Waived</span> : amount(fee)}
      />
      {free && fee > 0n && <ConfirmationSheetDetailRow label="Network fee" value={amount(fee)} />}
      <ConfirmationSheetDetailRow label="Opening balance" value={amount(minimum)} />
      {networkLabel && <ConfirmationSheetDetailRow label="Network" value={networkLabel} />}
    </div>
  )
}
