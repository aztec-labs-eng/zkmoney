/**
 * The page's wallet: one PXE per page, over the store the host opened. It boots once the page
 * wants it, so a pay page boots nothing until a screen needs it. A failed boot waits for a reload.
 */
import type { ContractServiceFactory, ObsidionWallet } from "@obsidion/sdk"
import { WalletError } from "../errors"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import { service, type Service } from "./service"

/** The host's PXE boot, over the page's contract service. */
export type OpenWallet = (contractService: ContractServiceFactory) => Promise<ObsidionWallet>

export interface PageWalletDeps {
  /** Builds the wallet's contract service; the host's boot hands it to the PXE. */
  contractService: ContractServiceFactory
}

/** The page's wallet, the no-wallet stand-in until the host opens its store. */
export interface PageWallet {
  /** Pending until the page wants it over an opened store: demo mode opens none. `ready()` wants it. */
  wallet: Service<ObsidionWallet>
  /** The rollup address the wallet is pinned to, once it is built. */
  networkId: ReadonlyStore<string | undefined>
  /** The page wants the wallet; the PXE boots while it holds. */
  walletWanted: ReadonlyStore<boolean>
  /** The boot asks for the wallet. Before `openWallet` it asks for nothing. */
  wantWallet(): void
  /** Builds the wallet with the host's `open` over the store it opened; the first call wins. */
  openWallet(open: OpenWallet): void
  /** Stops the PXE, after a boot still running: a booting PXE writes its store too. */
  stopWallet(): Promise<void>
}

/** A want before the store opens boots nothing, even once it opens. */
export function createPageWallet({ contractService }: PageWalletDeps): PageWallet {
  const wanted = memoryStore(false)
  const opened = memoryStore<(() => Promise<ObsidionWallet>) | undefined>(undefined)
  let booting: Promise<ObsidionWallet> | undefined
  const wallet = service(
    "wallet",
    { from: [], when: wanted.readonly, dispose: (w) => w.pxe.stop(), retry: "manual" },
    () => {
      const open = opened.get()
      if (!open) throw new WalletError("invariant", "the wallet is wanted before its store opened")
      return (booting = open())
    },
  )
  const wantWallet = () => void (opened.get() && wanted.set(true))
  return {
    // A flow that waits for the wallet asks for it, as a boot screen does.
    wallet: { ...wallet, ready: (signal) => (wantWallet(), wallet.ready(signal)) },
    networkId: derived([wallet], (s) => (s.status === "ready" ? s.value.networkId : undefined)),
    walletWanted: wanted.readonly,
    wantWallet,
    openWallet(open) {
      if (!opened.get()) opened.set(() => open(contractService))
    },
    async stopWallet() {
      const [booted] = await Promise.allSettled([booting])
      if (booted.status === "fulfilled") await booted.value?.pxe.stop()
    },
  }
}
