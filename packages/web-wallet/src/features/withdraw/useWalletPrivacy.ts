import { useMemo } from "react"
import type { Address } from "viem"
import {
  derived,
  memoryStore,
  useStore,
  type QueryState,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { useSession } from "../../session/session"
import { isEtherfiContact, type SavedL1Wallet } from "../../session/savedL1Wallets"
import {
  historyChains,
  listedChainActivity,
  localVerdict,
  sameFunders,
  selectDepositFunders,
  withdrawalsTo,
} from "./addressFacts"
import type {
  AddressFacts,
  HistoryChain,
  L1AddressActivity,
  NamedChainActivity,
} from "./addressFacts"
import { privacyLevel, privacyRing } from "./privacyRing"
import type { PrivacyLevel, PrivacyRing } from "./privacyRing"
import { useWithdrawals } from "./useWithdrawals"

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
  /** The chains where it has history: the L1 first. */
  historyOn: readonly HistoryChain[]
}

/**
 * Rates one address from its facts; an ether.fi address is named by the app. History on any chain
 * counts, but only the L1's reads can rule it out.
 */
export function ratePrivacy(
  facts: AddressFacts,
  etherfi: boolean,
  l1: HistoryChain,
): WalletPrivacy {
  const { local, nonce, balance, withdrawals } = facts
  const historyOn = historyChains(facts, l1)
  const activity =
    historyOn.length > 0 ? true : nonce === undefined || balance === undefined ? undefined : false
  const ensName = facts.ensName || undefined
  const ring = privacyRing({ local, activity, named: etherfi || !!ensName })
  return { ring, level: privacyLevel(ring), etherfi, ensName, withdrawals, balance, historyOn }
}

/**
 * Rates each saved wallet from its L1 activity and, but for an ether.fi address, its ENS name. Each
 * rating shows once both read and the deposits load; a new mount reads the activity again. The
 * listed chains' reads count as they answer, never holding a rating back.
 */
export function useWalletPrivacy(wallets: SavedL1Wallet[]): Map<string, WalletPrivacy> {
  const { page, sipaDeposits } = useSession()
  const { id: chainId, name } = page.config.l1Chain
  const { records } = useWithdrawals()
  const funders = useStore(sipaDeposits.view, selectDepositFunders, sameFunders)
  const asked = wallets.map((w) => `${w.address}:${isEtherfiContact(w.entry)}`).join(",")
  const reads = useMemo(() => {
    const entries = asked
      .split(",")
      .filter(Boolean)
      .map((key) => {
        const [address, etherfi] = key.split(":") as [Address, string]
        return derived(
          [
            page.l1AddressActivity(address),
            etherfi === "true" ? ETHERFI_NAME : page.chain.ensName(address),
            listedChainActivity(page.config.chains, page.chainAddressActivity, address),
          ],
          (activity, name, chains) => ({ activity, name, chains }),
        )
      })
    return derived(entries, (...states: readonly WalletReads[]) => states)
  }, [page, asked])
  const states = useStore(reads)
  return useMemo(() => {
    if (!funders.read) return new Map()
    const contacts = wallets.map((w) => w.entry)
    return new Map(
      wallets.flatMap((wallet, i): [string, WalletPrivacy][] => {
        const read = states[i]
        if (read?.activity.status !== "ready" || read.name.status === "pending") return []
        const lower = wallet.address.toLowerCase()
        const facts = {
          ...read.activity.value,
          chains: read.chains,
          ensName: read.name.status === "ready" ? read.name.value : undefined,
          local: localVerdict(lower, records, contacts, funders.addresses),
          withdrawals: withdrawalsTo(lower, records),
          localRead: true,
        }
        return [[lower, ratePrivacy(facts, isEtherfiContact(wallet.entry), { chainId, name })]]
      }),
    )
  }, [wallets, records, funders, states, chainId, name])
}

interface WalletReads {
  activity: QueryState<L1AddressActivity>
  name: QueryState<string | null>
  chains: readonly NamedChainActivity[]
}

/** An ether.fi address reads no name: the app names it. */
const ETHERFI_NAME: ReadonlyStore<QueryState<string | null>> = memoryStore<
  QueryState<string | null>
>({ status: "ready", value: null, refreshing: false }).readonly
