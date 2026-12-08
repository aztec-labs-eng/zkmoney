import type { BridgeInRecord } from "../../core/services/crossChain/types"
import { bridgeInPaying } from "./bridgeIns"
import type { SipaDeposit } from "./sipaDeposits"

/** A plain deposit or a registration's, either of which a bridge may have funded. */
export const mayBeBridgedIn = (record: Pick<SipaDeposit, "intent" | "direct">) =>
  (!record.intent || record.intent === "registration") && !record.direct

/**
 * Whether a deposit's funding still waits to be read for a bridge fill. Never where the profile
 * reads no fills (`readsFills`): nothing would ever read it.
 */
export const fundingUnread = (
  record: Pick<SipaDeposit, "intent" | "direct" | "funding">,
  readsFills: boolean,
) => readsFills && mayBeBridgedIn(record) && !record.funding

/**
 * Who sent a deposit's funds on L1. Unknown while its funding is unread, and for a bridge's fill,
 * whose transfer a relayer sent: its bridge-in names the depositor.
 */
export const depositFunder = (
  record: Pick<
    SipaDeposit,
    "intent" | "direct" | "funding" | "fundingFromAddress" | "walletAddress"
  >,
  readsFills: boolean,
): string | undefined =>
  fundingUnread(record, readsFills) || record.funding === "bridge"
    ? undefined
    : record.fundingFromAddress ?? record.walletAddress

/**
 * Who sent the deposit to a registration's `address`: the depositor of a bridge-in from this wallet
 * that pays it, else `from`, the sender of the first transfer into it, unless that transfer was a
 * bridge's fill, which a relayer sent. Then the bridge-in that filled it names the depositor. Unknown
 * while the funding is unread.
 */
export function registrationFunder(
  from: string,
  address: string,
  deposit: Pick<SipaDeposit, "intent" | "direct" | "funding" | "fundingTxHash"> | undefined,
  bridgeIns: readonly BridgeInRecord[],
  readsFills: boolean,
): string | undefined {
  const paying = bridgeInPaying(bridgeIns, address)
  if (paying) return paying.depositor
  if (!readsFills) return from
  if (!deposit || fundingUnread(deposit, readsFills)) return undefined
  if (deposit.funding !== "bridge") return from
  const fill = deposit.fundingTxHash?.toLowerCase()
  return bridgeIns.find((r) => !!fill && r.fillTxHash?.toLowerCase() === fill)?.depositor
}
