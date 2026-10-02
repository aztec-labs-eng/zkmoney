import type { ReactNode } from "react"
import { formatUnits } from "viem"
import type { Network, RegistrationKind } from "@obsidion/core/types"
import { depositTokensFor } from "../../deposit/loadDepositFacts"
import { usdBalance } from "../../../ui/format"
import { LimitLine } from "../../limits/publicLimit"

/** Amount in the token's display units, trimmed. */
export function formatTokenAmount(amount: bigint, decimals: number, symbol: string): string {
  return `${formatUnits(amount, decimals)} ${symbol}`
}

/**
 * What a registration costs, as money. The rail's token is a dollar stablecoin, so a price is a
 * price — naming the token where an amount belongs asks the reader to convert, and says nothing
 * about what they may fund with. The asset appears once, beside the address, as what to send.
 */
export function formatDepositAmount(amount: bigint, decimals: number): string {
  return usdBalance(formatUnits(amount, decimals))
}

/** Whole cents, rounded up or down in the token's integer arithmetic. */
function cents(amount: bigint, decimals: number, up: boolean): bigint {
  if (decimals <= 2) return amount * 10n ** BigInt(2 - decimals)
  const step = 10n ** BigInt(decimals - 2)
  const whole = amount / step
  return up && amount % step !== 0n ? whole + 1n : whole
}

/** A required amount, as money: rounded up to the cent, so sending what it says always covers it. */
export function formatDepositDue(amount: bigint, decimals: number): string {
  return usdBalance(formatUnits(cents(amount, decimals, true), 2))
}

/** An amount already at the address: rounded down to the cent, never more than is there. */
export function formatDepositSeen(amount: bigint, decimals: number): string {
  return usdBalance(formatUnits(cents(amount, decimals, false), 2))
}

/**
 * What a registration may be funded with, from the same picker the deposit screen offers: the
 * token the portal settles in, plus the stablecoins the sweep swaps into that token.
 * Network-dependent — only mainnet has the swap — and a safety line rather than a price, since
 * anything else sent to the address strands there.
 */
export function fundingAssetsLabel(network: Network): string {
  const assets = depositTokensFor(network).map((token) => token.symbol)
  if (assets.length < 2) return assets[0] ?? ""
  return `${assets.slice(0, -1).join(", ")} or ${assets[assets.length - 1]}`
}

/** The tokens a registration may be funded with that are swapped into the settlement token first. */
export function swapAssetsLabel(network: Network): string | undefined {
  const swapped = depositTokensFor(network)
    .slice(1)
    .map((token) => token.symbol)
  if (swapped.length === 0) return undefined
  if (swapped.length === 1) return swapped[0]
  return `${swapped.slice(0, -1).join(", ")} or ${swapped[swapped.length - 1]}`
}

/** Stands in for a figure whose inputs are still being read. */
export const DEPOSIT_TERMS_PENDING = "Checking…"

export interface DepositTerms {
  /** The deposit to send. Unknown while the schedule it is quoted on is still being settled. */
  total?: bigint
  /** The schedule fee owed out of the total: the tag price on a standard schedule, the relayer's
   *  sweep fee alone on a free one. Unknown until the schedule is read. */
  fee?: bigint
  /** The relayer's sweep fee, paid out of the schedule fee. Unknown until the deployment is read. */
  sweepFee?: bigint
  /** Portal funding deduction, unknown until the deployed contract is read. */
  fpcCut?: bigint
  tokenSymbol: string
  tokenDecimals: number
  /** The schedule this registration is quoted on. */
  kind: RegistrationKind
  /** No schedule is being read for this registration: the rows it prices are left out rather than
   *  held open for a figure that is not coming. The total and the waiver stand on their own. */
  scheduleUnavailable?: boolean
  /** Tokens swapped into the settlement token before crediting, e.g. "USDC or USDT". */
  swapAssets?: string
}

/** What the total covers; each part is unknown until its inputs are read. */
export function depositTermsSplit({
  total,
  fee,
  sweepFee,
  fpcCut,
}: Pick<DepositTerms, "total" | "fee" | "sweepFee" | "fpcCut">): {
  price?: bigint
  funding?: bigint
  opening?: bigint
} {
  const spent = fee === undefined || fpcCut === undefined ? undefined : fee + fpcCut
  return {
    // The tag price is what the fee carries above the sweep.
    price:
      fee === undefined || sweepFee === undefined
        ? undefined
        : fee > sweepFee
        ? fee - sweepFee
        : 0n,
    // The relayer's sweep fee funds the network like the portal's cut, on every schedule: one figure.
    funding: sweepFee === undefined || fpcCut === undefined ? undefined : sweepFee + fpcCut,
    opening:
      spent === undefined || total === undefined ? undefined : total > spent ? total - spent : 0n,
  }
}

/** The per-deposit limit. `info` opens its details, which name the valuation it is checked with. */
export function DepositLimitRows({ info }: { info?: ReactNode }) {
  return <LimitLine kind="address" testId="deposit-terms-maximum" info={info} />
}
