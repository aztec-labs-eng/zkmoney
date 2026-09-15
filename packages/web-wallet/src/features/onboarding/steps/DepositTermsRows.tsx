import { formatUnits } from "viem"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"

/** The fee token is a USD stable, so registration amounts read as dollars ("$15", "$9.50"). */
export function formatUsdAmount(amount: bigint, decimals: number): string {
  const value = Number(formatUnits(amount, decimals))
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: value > 0 && value < 0.01 ? 6 : 2,
  })}`
}

export interface DepositTerms {
  /** `RegistrationController.REGISTRATION_MIN`, in the fee token's base units. Shown as the opening
   *  balance: it is not spent on the tag, it lands in the wallet. */
  minimum: bigint
  /** `RegistrationController.REGISTRATION_FEE`, in the fee token's base units; owed unless `free`. */
  fee: bigint
  tokenSymbol: string
  tokenDecimals: number
  /** The campaign waived the fee (registration-fee.md Campaign: Free names). */
  free: boolean
}

/** What a deposit must cover: the floor plus the fee unless waived. */
export function depositTotal({ minimum, fee, free }: DepositTerms): bigint {
  return minimum + (free ? 0n : fee)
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
  const { minimum, fee, tokenDecimals, free } = terms
  const amount = (v: bigint) => formatUsdAmount(v, tokenDecimals)
  const total = depositTotal(terms)
  return (
    <div className="ww-deposit-terms">
      <ConfirmationSheetDetailRow label="Total to send" value={<strong>{amount(total)}</strong>} />
      <ConfirmationSheetDetailRow
        label="Tag price"
        value={free ? <span style={{ color: "var(--accent-green)" }}>Waived</span> : amount(fee)}
      />
      <ConfirmationSheetDetailRow label="Opening balance (stays yours)" value={amount(minimum)} />
      {networkLabel && <ConfirmationSheetDetailRow label="Network" value={networkLabel} />}
    </div>
  )
}
