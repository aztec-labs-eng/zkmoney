import type {
  Contact,
  L1AddressActivity,
  QueryState,
  WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { localVerdict, withdrawalsTo, type AddressFacts, type DepositFunders } from "./addressFacts"
import { privacyLevel, privacyRing, type PrivacyLevel, type PrivacyRing } from "./privacyRing"

export interface WalletPrivacy {
  ring: PrivacyRing
  level: PrivacyLevel
  etherfi: boolean
  ensName?: string
  withdrawals: number
  balance?: bigint
}

export function ratePrivacy(facts: AddressFacts, etherfi: boolean): WalletPrivacy {
  const { local, nonce, balance, withdrawals } = facts
  const activity =
    nonce === undefined || balance === undefined ? undefined : nonce > 0 || balance > 0n
  const ensName = facts.ensName || undefined
  const ring = privacyRing({ local, activity, named: etherfi || !!ensName })
  return { ring, level: privacyLevel(ring), etherfi, ensName, withdrawals, balance }
}

export interface WalletReads {
  activity: QueryState<L1AddressActivity>
  name: QueryState<string | null>
}

export interface RatedWallet {
  address: string
  entry: Contact
  etherfi: boolean
}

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
