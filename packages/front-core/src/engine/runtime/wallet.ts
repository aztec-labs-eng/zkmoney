import type { ContractServiceFactory, ObsidionWallet } from "@obsidion/sdk"
import { WalletError } from "../errors"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import { service, type Service } from "./service"

export type OpenWallet = (contractService: ContractServiceFactory) => Promise<ObsidionWallet>

export interface PageWalletDeps {
  contractService: ContractServiceFactory
}

export interface PageWallet {
  wallet: Service<ObsidionWallet>
  networkId: ReadonlyStore<string | undefined>
  walletWanted: ReadonlyStore<boolean>
  wantWallet(): void
  openWallet(open: OpenWallet): void
}

export function createPageWallet({ contractService }: PageWalletDeps): PageWallet {
  const wanted = memoryStore(false)
  const opened = memoryStore<(() => Promise<ObsidionWallet>) | undefined>(undefined)
  const wallet = service(
    "wallet",
    { from: [], when: wanted.readonly, dispose: (w) => w.pxe.stop(), retry: "manual" },
    () => {
      const open = opened.get()
      if (!open) throw new WalletError("invariant", "the wallet is wanted before its store opened")
      return open()
    },
  )
  const wantWallet = () => void (opened.get() && wanted.set(true))
  return {
    wallet: { ...wallet, ready: (signal) => (wantWallet(), wallet.ready(signal)) },
    networkId: derived([wallet], (s) => (s.status === "ready" ? s.value.networkId : undefined)),
    walletWanted: wanted.readonly,
    wantWallet,
    openWallet(open) {
      if (!opened.get()) opened.set(() => open(contractService))
    },
  }
}
