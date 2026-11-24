import { useMemo } from "react"
import type { Address } from "viem"
import {
  derived,
  isEtherfiContact,
  memoryStore,
  type QueryState,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import { useDepositFunders } from "./useAddressFacts"
import { useWithdrawals } from "./useWithdrawals"
import type { SavedL1Wallet } from "@obsidion/front-core"
import {
  rateWallets,
  type WalletPrivacy,
  type WalletReads,
} from "@obsidion/wallet-features/withdraw/walletPrivacy"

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
  return useMemo(
    () =>
      rateWallets(
        wallets.map((w) => ({
          address: w.address,
          entry: w.entry,
          etherfi: isEtherfiContact(w.entry),
        })),
        states,
        records,
        funders,
      ),
    [wallets, records, funders, states],
  )
}

/** An ether.fi address reads no name: the app names it. */
const ETHERFI_NAME: ReadonlyStore<QueryState<string | null>> = memoryStore<
  QueryState<string | null>
>({ status: "ready", value: null, refreshing: false }).readonly
