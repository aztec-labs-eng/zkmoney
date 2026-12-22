import type { Hex } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type Session } from "@obsidion/front-core"
import type { ConnectedWallet, L1Wallet, L1WalletView } from "@obsidion/front-core"

export const DISCONNECTED: L1WalletView = {
  account: null,
  accounts: [],
  chainId: null,
  walletName: null,
  connecting: false,
  pickerOpen: false,
}

export function fakeL1Wallet(init: Partial<L1WalletView> = {}) {
  const view = memoryStore<L1WalletView>({ ...DISCONNECTED, ...init })
  const set = (change: Partial<L1WalletView>) => view.update((s) => ({ ...s, ...change }))
  let asks = 0
  const wallet: L1Wallet = {
    view: view.readonly,
    async connectAnother(signal) {
      const id = ++asks
      const { pickerOpen, reopen } = view.get()
      const shown = pickerOpen && reopen === undefined
      view.set({ ...DISCONNECTED, pickerOpen: true, reopen: shown ? undefined : id })
      const connected = await new Promise<ConnectedWallet | undefined>((resolve) => {
        const end = (result?: ConnectedWallet) => {
          off()
          signal?.removeEventListener("abort", aborted)
          resolve(result)
        }
        const aborted = () => end(undefined)
        const check = () => {
          const { account, chainId, walletName, pickerOpen, reopen, connecting } = view.get()
          if (asks !== id || signal?.aborted) return end(undefined)
          if (account) return end({ account, chainId, walletName })
          if (reopen !== id && !pickerOpen && !connecting) end(undefined)
        }
        signal?.addEventListener("abort", aborted)
        const off = view.subscribe(check)
        check()
      })
      if (view.get().reopen === id) set({ pickerOpen: false, reopen: undefined })
      return connected
    },
    pickerSeen: (open) =>
      set(
        open
          ? { pickerOpen: true, reopen: undefined }
          : { pickerOpen: view.get().reopen !== undefined },
      ),
    disconnect: () => view.set(DISCONNECTED),
    async switchNetwork(chainId) {
      set({ chainId })
      return true
    },
    selectAccount: (account) => set({ account }),
    switchAccount: async () => true,
    clients: async () => {
      throw new WalletError("unknown", "The fake wallet signs nothing")
    },
  }
  return {
    wallet,
    view,
    set,
    connect: (account: Hex, chainId = 1) =>
      view.update((s) => ({
        ...DISCONNECTED,
        pickerOpen: s.pickerOpen,
        reopen: s.reopen,
        account,
        accounts: [account],
        chainId,
        walletName: "Rabby",
      })),
    disconnect: () => view.set(DISCONNECTED),
  }
}

export function withL1Wallet(session: Session, wallet: L1Wallet): void {
  Object.defineProperty(session, "page", {
    configurable: true,
    value: { ...session.page, l1Wallet: wallet },
  })
}
