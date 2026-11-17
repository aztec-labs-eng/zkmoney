import { useMemo } from "react"
import type { Address } from "viem"
import {
  derived,
  localVerdict,
  memoryStore,
  ratePrivacy,
  useStore,
  withdrawalsTo,
  type L1AddressActivity,
  type QueryState,
  type ReadonlyStore,
  type WalletPrivacy,
} from "@obsidion/front-core"
import { useSession } from "../../session/session"
import { isEtherfiContact, type SavedL1Wallet } from "../../session/savedL1Wallets"
import { useDepositFunders } from "./addressFacts"
import { useWithdrawals } from "./useWithdrawals"

/**
 * Rates each saved wallet from its L1 activity and, but for an ether.fi address, its ENS name. Each
 * rating shows once both read and the deposits load; a new mount reads the activity again.
 */
export function useWalletPrivacy(wallets: SavedL1Wallet[]): Map<string, WalletPrivacy> {
  const { page } = useSession()
  const { records } = useWithdrawals()
  const funders = useDepositFunders()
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
          ],
          (activity, name) => ({ activity, name }),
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
          ensName: read.name.status === "ready" ? read.name.value : undefined,
          local: localVerdict(lower, records, contacts, funders.addresses),
          withdrawals: withdrawalsTo(lower, records),
          localRead: true,
        }
        return [[lower, ratePrivacy(facts, isEtherfiContact(wallet.entry))]]
      }),
    )
  }, [wallets, records, funders, states])
}

interface WalletReads {
  activity: QueryState<L1AddressActivity>
  name: QueryState<string | null>
}

/** An ether.fi address reads no name: the app names it. */
const ETHERFI_NAME: ReadonlyStore<QueryState<string | null>> = memoryStore<
  QueryState<string | null>
>({ status: "ready", value: null, refreshing: false }).readonly
