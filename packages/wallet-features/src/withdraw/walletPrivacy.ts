import type { Contact, L1AddressActivity, QueryState, WithdrawalRecord } from "@obsidion/front-core"
import {
  localVerdict,
  withdrawalsTo,
  type AddressFacts,
  type DepositFunders,
} from "@obsidion/wallet-features/withdraw/addressFacts"
import {
  privacyLevel,
  privacyRing,
  type PrivacyLevel,
  type PrivacyRing,
} from "@obsidion/wallet-features/withdraw/privacyRing"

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
}

/** Rates one address from its facts; an ether.fi address is named by the app. */
export function ratePrivacy(facts: AddressFacts, etherfi: boolean): WalletPrivacy {
  const { local, nonce, balance, withdrawals } = facts
  const activity =
    nonce === undefined || balance === undefined ? undefined : nonce > 0 || balance > 0n
  const ensName = facts.ensName || undefined
  const ring = privacyRing({ local, activity, named: etherfi || !!ensName })
  return { ring, level: privacyLevel(ring), etherfi, ensName, withdrawals, balance }
}

/** What a saved wallet's rating reads: its L1 activity and, but for an ether.fi address, its ENS name. */
export interface WalletReads {
  activity: QueryState<L1AddressActivity>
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
 * both reads answer and the deposits load; nothing shows before the deposits load.
 */
export function rateWallets(
  wallets: readonly RatedWallet[],
  reads: readonly (WalletReads | undefined)[],
  records: readonly WithdrawalRecord[],
  funders: DepositFunders,
): Map<string, WalletPrivacy> {
  if (!funders.read) return new Map()
  const contacts = wallets.map((w) => w.entry)
  return new Map(
    wallets.flatMap((wallet, i): [string, WalletPrivacy][] => {
      const read = reads[i]
      if (read?.activity.status !== "ready" || read.name.status === "pending") return []
      const lower = wallet.address.toLowerCase()
      const facts = {
        ...read.activity.value,
        ensName: read.name.status === "ready" ? read.name.value : undefined,
        local: localVerdict(lower, records, contacts, funders.addresses),
        withdrawals: withdrawalsTo(lower, records),
        localRead: true,
      }
      return [[lower, ratePrivacy(facts, wallet.etherfi)]]
    }),
  )
}
