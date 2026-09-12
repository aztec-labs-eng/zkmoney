import { formatUnits } from "viem"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"
import type { Network } from "@obsidion/core/constants"
import { depositTokensFor } from "../../deposit/loadDepositFacts"

/** Amount in the token's display units, trimmed. */
export function formatTokenAmount(amount: bigint, decimals: number, symbol: string): string {
  return `${formatUnits(amount, decimals)} ${symbol}`
}

/** Tokens a registration deposit may be sent in: the same set a plain deposit accepts. */
export function registrationDepositTokens(network: Network): string[] {
  return depositTokensFor(network).map((t) => t.symbol)
}

/** "DAI, USDC or USDT". */
export function tokenListLabel(tokens: string[]): string {
  if (tokens.length < 2) return tokens[0] ?? ""
  return `${tokens.slice(0, -1).join(", ")} or ${tokens[tokens.length - 1]}`
}

/** Amount to send. Several accepted tokens are all dollar stables, so the figure is quoted in dollars. */
export function formatDepositAmount(amount: bigint, decimals: number, tokens: string[]): string {
  const value = formatUnits(amount, decimals)
  return tokens.length > 1 ? `$${value}` : `${value} ${tokens[0]}`
}

export interface DepositTerms {
  /** `RegistrationController.REGISTRATION_MIN`, in the fee token's base units. Shown as the opening
   *  balance: it is not spent on the tag, it lands in the wallet. */
  minimum: bigint
  /** `RegistrationController.REGISTRATION_FEE`, in the fee token's base units; owed unless `free`. */
  fee: bigint
  /** Symbols the deposit may be sent in; see `registrationDepositTokens`. */
  tokens: string[]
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
  const { minimum, fee, tokens, tokenDecimals, free } = terms
  const amount = (v: bigint) => formatDepositAmount(v, tokenDecimals, tokens)
  const total = depositTotal(terms)
  return (
    <div className="ww-deposit-terms">
      <ConfirmationSheetDetailRow label="Total to send" value={<strong>{amount(total)}</strong>} />
      <ConfirmationSheetDetailRow
        label="Tag price"
        value={free ? <span style={{ color: "var(--accent-green)" }}>Waived</span> : amount(fee)}
      />
      <ConfirmationSheetDetailRow label="Opening balance" value={amount(minimum)} />
      {networkLabel && <ConfirmationSheetDetailRow label="Network" value={networkLabel} />}
    </div>
  )
}
