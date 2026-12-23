import type {
  Contact,
  L1AddressActivity,
  QueryState,
  WithdrawalRecord,
} from "@obsidion/front-core/headless"
import type { ChainActivity } from "./flows/pageChain"
import {
  activeChains,
  localVerdict,
  withdrawalsTo,
  type AddressFacts,
  type DepositFunders,
} from "./addressFacts"
import { privacyLevel, privacyRing, type PrivacyLevel, type PrivacyRing } from "./privacyRing"

/** One wallet's ring, its level, and the public name behind its identity segment. */
export interface WalletPrivacy {
  ring: PrivacyRing
  level: PrivacyLevel
  /** ether.fi Cash: the app names it. */
  etherfi: boolean
  /** Its ENS name. */
  ensName?: string
  /** How many times this wallet withdrew to it. */
  withdrawals: number
  /** Its ETH on L1; undefined when the read did not answer. */
  balance?: bigint
  /** The chains it has activity on, the L1 first; empty when none answered with any. */
  activeOn: readonly number[]
}

/**
 * Rates one address from its facts; an ether.fi address is named by the app. Activity on another
 * chain counts even when the L1 read did not answer.
 */
export function ratePrivacy(
  facts: AddressFacts,
  etherfi: boolean,
  l1ChainId: number,
): WalletPrivacy {
  const { local, nonce, balance, withdrawals, elsewhere } = facts
  const onL1 = nonce === undefined || balance === undefined ? undefined : nonce > 0 || balance > 0n
  const activity = elsewhere.length > 0 || onL1
  const ensName = facts.ensName || undefined
  const ring = privacyRing({ local, activity, named: etherfi || !!ensName })
  const activeOn = [...(onL1 ? [l1ChainId] : []), ...elsewhere]
  return { ring, level: privacyLevel(ring), etherfi, ensName, withdrawals, balance, activeOn }
}

/** Where a rating found activity: on one network, on several, or nowhere. */
export type ActivityPlace =
  | { kind: "one"; chainId: number }
  | { kind: "many"; count: number }
  | null

export const activityPlace = (activeOn: readonly number[]): ActivityPlace =>
  activeOn.length === 0
    ? null
    : activeOn.length === 1
    ? { kind: "one", chainId: activeOn[0]! }
    : { kind: "many", count: activeOn.length }

/**
 * What a saved wallet's rating reads: its L1 activity, its activity on the bridge's chains and, but
 * for an ether.fi address, its ENS name.
 */
export interface WalletReads {
  activity: QueryState<L1AddressActivity>
  others: QueryState<readonly ChainActivity[]>
  name: QueryState<string | null>
}

/** A saved wallet to rate, and whether it is the ether.fi Cash address. */
export interface RatedWallet {
  address: string
  entry: Contact
  etherfi: boolean
}

/**
 * Rates each wallet from its `reads`, by index, keyed by its lowercase address. A rating shows once
 * every read settles and the deposits load; nothing shows before the deposits load. Other chains
 * whose read failed count as no activity.
 */
export function rateWallets(
  wallets: readonly RatedWallet[],
  reads: readonly (WalletReads | undefined)[],
  records: readonly WithdrawalRecord[],
  funders: DepositFunders,
  l1ChainId: number,
): Map<string, WalletPrivacy> {
  if (!funders.read) return new Map()
  const contacts = wallets.map((w) => w.entry)
  return new Map(
    wallets.flatMap((wallet, i): [string, WalletPrivacy][] => {
      const read = reads[i]
      if (
        read?.activity.status !== "ready" ||
        read.name.status === "pending" ||
        read.others.status === "pending"
      )
        return []
      const lower = wallet.address.toLowerCase()
      const facts = {
        ...read.activity.value,
        elsewhere: read.others.status === "ready" ? activeChains(read.others.value) : [],
        ensName: read.name.status === "ready" ? read.name.value : undefined,
        local: localVerdict(lower, records, contacts, funders.addresses),
        withdrawals: withdrawalsTo(lower, records),
        localRead: true,
      }
      return [[lower, ratePrivacy(facts, wallet.etherfi, l1ChainId)]]
    }),
  )
}
