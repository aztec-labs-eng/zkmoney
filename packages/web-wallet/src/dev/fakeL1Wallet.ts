/** The demo's connected L1 wallet: the page's `L1Wallet` over a memory Store that it writes. */
import { createWalletClient, custom, type EIP1193Provider, type Hex } from "viem"
import type { Config } from "wagmi"
import { WalletError } from "@obsidion/core/errors"
import { clockPasses, memoryStore, type Page } from "@obsidion/front-core"
import { walletChainFor } from "@obsidion/wallet-features/flows/walletChains"
import { DEMO_L1_ACCOUNT } from "./fakeL1Rpc"
import type { L1Wallet, L1WalletView } from "@obsidion/front-core"

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> }

/** How long the fake wallet takes to connect or switch chain. */
const ANSWER_MS = 600

export interface FakeL1WalletOptions {
  chainId: number
  account?: Hex
  walletName?: string
  connected?: boolean
  /** The demo's injected provider, once installed: `clients()` signs over it. */
  provider?: () => EIP1193Provider | undefined
  /** The page's clock, which times the wallet's answers; read once the page exists. */
  clock: () => Pick<Page, "now" | "seconds">
}

export function fakeL1Wallet(
  { wagmi }: { wagmi: Config },
  {
    chainId,
    account = DEMO_L1_ACCOUNT,
    walletName = "MetaMask",
    connected = false,
    provider,
    clock,
  }: FakeL1WalletOptions,
): L1Wallet {
  const disconnected: L1WalletView = {
    account: null,
    accounts: [],
    chainId: null,
    walletName: null,
    connecting: false,
    pickerOpen: false,
  }
  const on = (chain: number): L1WalletView => ({
    account,
    accounts: [account],
    chainId: chain,
    walletName,
    connecting: false,
    pickerOpen: false,
  })
  const state = memoryStore<L1WalletView>(connected ? on(chainId) : disconnected)
  const set = (change: Partial<L1WalletView>) => state.update((s) => ({ ...s, ...change }))
  const answered = () => {
    const { now, seconds } = clock()
    return clockPasses(seconds, now() + ANSWER_MS)
  }
  let attempts = 0

  return {
    view: state.readonly,
    // The demo stands in for the connect picker: it shows while the fake wallet connects.
    async connectAnother(signal) {
      const id = ++attempts
      state.set({ ...disconnected, pickerOpen: true })
      await answered()
      if (signal?.aborted || id !== attempts || !state.get().pickerOpen) return undefined
      state.set(on(chainId))
      return { account, chainId, walletName }
    },
    pickerSeen: (open) => set({ pickerOpen: open }),
    disconnect: () => state.set(disconnected),
    async switchNetwork(next) {
      set({ connecting: true })
      await answered()
      set({ connecting: false, chainId: next })
      return true
    },
    selectAccount: () => {},
    switchAccount: async () => true,
    async clients(next, from) {
      const injected = provider?.() as Eip1193 | undefined
      if (!injected) throw new WalletError("unknown", "No wallet connected")
      if (from && from.toLowerCase() !== account.toLowerCase()) {
        throw new WalletError("unknown", "That account is no longer connected")
      }
      set({ chainId: next })
      const wallet: Eip1193 = {
        request: (args) =>
          args.method === "eth_chainId"
            ? Promise.resolve(`0x${next.toString(16)}`)
            : args.method === "eth_accounts" || args.method === "eth_requestAccounts"
            ? Promise.resolve([account])
            : injected.request(args),
      }
      const chain = walletChainFor(next, wagmi.chains)
      return {
        walletClient: createWalletClient({ chain, transport: custom(wallet) }),
        account,
        chain,
      }
    },
  }
}
