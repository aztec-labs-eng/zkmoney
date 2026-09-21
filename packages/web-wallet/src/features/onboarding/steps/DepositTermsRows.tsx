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
  /** `RegistrationController.REGISTRATION_FEE`, in the fee token's base units; owed unless `free`. */
  fee: bigint
  /**
   * A signed waiver's fee: the registration SIPA's sweep (the relayer's cut), owed with the deposit
   * even though the tag price is not. Absent when the schedule carries none.
   */
  networkFee?: bigint
  tokenSymbol: string
  tokenDecimals: number
  /** The tag price is waived (registration-fee.md Campaign: Free names). */
  free: boolean
}

/** What a deposit must cover: the floor, the fee unless waived, and the network fee if signed. */
export function depositTotal({ minimum, fee, free, networkFee }: DepositTerms): bigint {
  return minimum + (free ? 0n : fee) + (networkFee ?? 0n)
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
  const { minimum, fee, networkFee, tokenSymbol, tokenDecimals, free } = terms
  const amount = (v: bigint) => formatTokenAmount(v, tokenDecimals, tokenSymbol)
  const total = depositTotal(terms)
  return (
    <div className="ww-deposit-terms">
      <ConfirmationSheetDetailRow label="Total to send" value={<strong>{amount(total)}</strong>} />
      <ConfirmationSheetDetailRow
        label="Tag price"
        value={free ? <span style={{ color: "var(--accent-green)" }}>Waived</span> : amount(fee)}
      />
      {networkFee !== undefined && networkFee > 0n && (
        <ConfirmationSheetDetailRow label="Network fee" value={amount(networkFee)} />
      )}
      <ConfirmationSheetDetailRow label="Opening balance" value={amount(minimum)} />
      {networkLabel && <ConfirmationSheetDetailRow label="Network" value={networkLabel} />}
    </div>
  )
}
