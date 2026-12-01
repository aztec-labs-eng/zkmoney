/** The page's connected L1 wallet as a memory Store a test writes, in place of wagmi's. */
import type { Hex } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type Session } from "@obsidion/front-core"
import type { L1Wallet, L1WalletView } from "@obsidion/front-core"

export const DISCONNECTED: L1WalletView = {
  account: null,
  accounts: [],
  chainId: null,
  walletName: null,
  connecting: false,
  pickerOpen: false,
}

/** A wallet whose view the test sets; its commands change the view as the wallet would. */
export function fakeL1Wallet(init: Partial<L1WalletView> = {}) {
  const view = memoryStore<L1WalletView>({ ...DISCONNECTED, ...init })
  const set = (change: Partial<L1WalletView>) => view.update((s) => ({ ...s, ...change }))
  const wallet: L1Wallet = {
    view: view.readonly,
    async connectAnother() {
      view.set({ ...DISCONNECTED, pickerOpen: true })
      return undefined
    },
    pickerSeen: (open) => set({ pickerOpen: open }),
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
    /**
     * `account` connects on `chainId`, the only account the wallet permits. wagmi stores a
     * connection before the picker closes, so the picker stays as it was.
     */
    connect: (account: Hex, chainId = 1) =>
      view.update((s) => ({
        ...DISCONNECTED,
        pickerOpen: s.pickerOpen,
        account,
        accounts: [account],
        chainId,
        walletName: "Rabby",
      })),
    disconnect: () => view.set(DISCONNECTED),
  }
}

/** Puts `wallet` on `session`'s page. */
export function withL1Wallet(session: Session, wallet: L1Wallet): void {
  Object.defineProperty(session, "page", {
    configurable: true,
    value: { ...session.page, l1Wallet: wallet },
  })
}
