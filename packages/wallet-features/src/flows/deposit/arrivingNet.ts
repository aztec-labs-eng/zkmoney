import {
  depositAmounts,
  isNativeEth,
  type BridgeInRecord,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import { countsInOwnUnits } from "../../format"
import { bridgeInLandingSymbol } from "../../deposit/bridgeInView"

/**
 * What a deposit on its way credits, in its funding token's base units, or `unknown` while no fee
 * is stored, which a view leaves out of what is on its way until it knows the exact amount. A deposit address's fee is fixed by its
 * forwarding table row, so a stored one never changes; a failed read of it is retried by the next
 * scan pass.
 */
export type ArrivingNet = bigint | "unknown"

type DepositFields = Pick<
  SipaDeposit,
  "amountAtomic" | "netAmount" | "fee" | "rowToken" | "tokenAddress" | "tokenDecimals"
>

/** `gross` less `fee`, never below zero. */
const less = (gross: bigint, fee: bigint): bigint => (gross > fee ? gross - fee : 0n)

/**
 * What a funded deposit credits: its stored net, else its gross less its stored fee, else
 * `unknown`. Undefined for an unfunded address, or where the sweep swaps it into another token,
 * whose fee only the sweep can say.
 */
export function depositNet(record: DepositFields): ArrivingNet | undefined {
  if (record.netAmount != null || record.fee != null)
    return depositAmounts(record, record.tokenDecimals).netAtomic
  if (BigInt(record.amountAtomic) === 0n || !record.tokenAddress) return undefined
  return !record.rowToken || isNativeEth(record.tokenAddress) ? "unknown" : undefined
}

/**
 * What a bridge-in on its way credits, in its fill's base units: its deposit's net once the address
 * is funded, else the fill less the fee the review quoted. `unknown` for a record with no fee, such
 * as one rebuilt from its fill, that lands as itself, as ETH does. Undefined for a payment, which
 * lands at its payee's address, or a coin the sweep swaps.
 */
export function bridgeInNet(
  record: Pick<
    BridgeInRecord,
    "outputToken" | "outputSymbol" | "outputAmount" | "pays" | "status" | "sweepFee"
  >,
  deposit: DepositFields | undefined,
): ArrivingNet | undefined {
  // A coin the sweep swaps credits another token, in its own units: its fill's terms can't show it.
  if (!countsInOwnUnits(bridgeInLandingSymbol(record))) return undefined
  const quoted = record.sweepFee === undefined ? undefined : BigInt(record.sweepFee)
  if (deposit && BigInt(deposit.amountAtomic) > 0n) {
    const net = depositNet(deposit)
    return net === "unknown" && quoted !== undefined
      ? less(BigInt(deposit.amountAtomic), quoted)
      : net
  }
  if (record.pays || (record.status !== "pending" && record.status !== "filled")) return undefined
  if (quoted !== undefined) return less(BigInt(record.outputAmount), quoted)
  return "unknown"
}
