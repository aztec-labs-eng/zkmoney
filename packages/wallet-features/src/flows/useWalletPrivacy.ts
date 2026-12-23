import { useMemo, useState } from "react"
import type { Address } from "viem"
import {
  derived,
  isEtherfiContact,
  memoryStore,
  type QueryState,
  type SavedL1Wallet,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useDepositFunders, type AddressReadsPage } from "./useAddressFacts"
import { useWithdrawals } from "./withdraw/useWithdrawals"
import { rateWallets, type WalletPrivacy, type WalletReads } from "../walletPrivacy"

/**
 * Rates each saved wallet from its L1 activity, its activity on the bridge's chains and, but for an
 * ether.fi address, its ENS name. Each rating shows once every read settles and the deposits load;
 * a new mount reads the L1 activity again.
 */
export function useWalletPrivacy(
  session: Pick<
    Session,
    "page" | "withdrawals" | "wake" | "tasks" | "sipaDeposits" | "bridgeIns"
  > & {
    page: AddressReadsPage & { config: { l1ChainId: number } }
  },
  wallets: SavedL1Wallet[],
): Map<string, WalletPrivacy> {
  const { page } = session
  const { l1ChainId } = page.config
  const { records } = useWithdrawals(session)
  const funders = useDepositFunders(session)
  const [etherfiName] = useState(noEtherfiName)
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
            page.otherChainActivity(address),
            etherfi === "true" ? etherfiName : page.chain.ensName(address),
          ],
          (activity, others, name) => ({ activity, others, name }),
        )
      })
    return derived(entries, (...states: readonly WalletReads[]) => states)
  }, [page, asked, etherfiName])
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
        l1ChainId,
      ),
    [wallets, records, funders, states, l1ChainId],
  )
}

/** An ether.fi address reads no name: the app names it. Built per mount. */
const noEtherfiName = () =>
  memoryStore<QueryState<string | null>>({ status: "ready", value: null, refreshing: false })
    .readonly
