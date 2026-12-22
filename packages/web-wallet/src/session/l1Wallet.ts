import {
  BaseError,
  ChainMismatchError,
  ProviderDisconnectedError,
  UserRejectedRequestError,
  createWalletClient,
  custom,
  type Hex,
} from "viem"
import type { Config } from "wagmi"
import {
  UNLABELED_L1_NAME,
  batch,
  derived,
  liveStore,
  memoryStore,
  permittedAccount,
  until,
} from "@obsidion/front-core"
import type {
  ConnectedWallet,
  Contact,
  L1Clients,
  L1Wallet,
  L1WalletView,
  PlatformErrors,
  ReadonlyStore,
} from "@obsidion/front-core"
import {
  disconnect as wagmiDisconnect,
  getAccount,
  switchChain as wagmiSwitchChain,
  watchAccount,
} from "wagmi/actions"
import { WalletError, bestEffort, diagnosticText } from "@obsidion/core/errors"
import { walletChainFor } from "@obsidion/wallet-features/flows/walletChains"

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> }

const REJECTION_MESSAGE =
  /^(the )?user (has )?(rejected|denied|cancell?ed)\b|\b(rejected|denied|cancell?ed) by (the )?user\b/i

export function isWalletRejection(err: unknown): boolean {
  if (err instanceof BaseError) {
    return (
      err.walk(
        (e) =>
          e instanceof UserRejectedRequestError ||
          (e instanceof BaseError && REJECTION_MESSAGE.test(diagnosticText(e, "details"))),
      ) !== null
    )
  }
  const { code } = (err ?? {}) as { code?: unknown }
  return code === UserRejectedRequestError.code || REJECTION_MESSAGE.test(diagnosticText(err))
}

const WALLETCONNECT_USER_DISCONNECTED = 6000
const DISCONNECT_MESSAGE = /^user disconnected\.?$/i

export function isWalletDisconnect(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const { code, cause } = err as Record<string, unknown>
  return (
    code === ProviderDisconnectedError.code ||
    code === WALLETCONNECT_USER_DISCONNECTED ||
    DISCONNECT_MESSAGE.test(diagnosticText(err, "details")) ||
    DISCONNECT_MESSAGE.test(diagnosticText(err)) ||
    isWalletDisconnect(cause)
  )
}

export function isWrongNetwork(err: unknown): boolean {
  return err instanceof BaseError && err.walk((e) => e instanceof ChainMismatchError) !== null
}

function withoutWalletNamespace(provider: Eip1193): Eip1193 {
  return {
    request: (args) =>
      args.method === "wallet_sendTransaction"
        ? Promise.reject({ code: -32601, message: "Method not found" })
        : provider.request(args),
  }
}

function liveConnector(wagmi: Config) {
  const { connector } = getAccount(wagmi)
  return typeof connector?.getProvider === "function" ? connector : undefined
}

async function connectorProvider(wagmi: Config): Promise<Eip1193> {
  const connector = liveConnector(wagmi)
  if (connector) return (await connector.getProvider()) as Eip1193
  if (window.ethereum) return window.ethereum as Eip1193
  throw new WalletError("unknown", "No wallet connected")
}

async function ensureChain(wagmi: Config, provider: Eip1193, chainId: number): Promise<void> {
  const { chainId: current } = getAccount(wagmi)
  if (liveConnector(wagmi)) {
    if (current !== chainId) await wagmiSwitchChain(wagmi, { chainId })
    return
  }
  const hex = `0x${chainId.toString(16)}`
  if ((await provider.request({ method: "eth_chainId" })) !== hex) {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] })
  }
}

async function requestAccountPermissions(wagmi: Config): Promise<Hex[]> {
  const provider = await connectorProvider(wagmi)
  await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] })
  const accounts = (await provider.request({ method: "eth_accounts" })) as Hex[]
  if (!accounts[0]) throw new WalletError("unknown", "No account selected")
  return accounts
}

export type { L1Clients }

export async function getL1Clients(wagmi: Config, chainId: number, from?: Hex): Promise<L1Clients> {
  const provider = await connectorProvider(wagmi)
  await ensureChain(wagmi, provider, chainId)
  const chain = walletChainFor(chainId, wagmi.chains)
  const walletClient = createWalletClient({
    chain,
    transport: custom(withoutWalletNamespace(provider)),
  })
  const addresses = liveConnector(wagmi)
    ? await walletClient.getAddresses()
    : await walletClient.requestAddresses()
  const account = from
    ? addresses.find((a) => a.toLowerCase() === from.toLowerCase())
    : addresses[0]
  if (!account) {
    throw new WalletError(
      "unknown",
      from
        ? "That account is no longer connected. Reconnect it in your wallet and try again."
        : "No account connected",
    )
  }
  return { walletClient, account, chain }
}

export const l1Account = (wallet: L1Wallet): ReadonlyStore<Hex | undefined> =>
  derived([wallet.view], (view) => view.accounts[0])

export const wrongChain = (view: L1WalletView, expectedChainId: number | undefined): boolean =>
  expectedChainId != null && view.chainId != null && view.chainId !== expectedChainId

interface Pin {
  account: Hex
  first?: string
}

function followedPin(pin: Pin | null, accounts: readonly Hex[]): Pin | null {
  if (!pin) return null
  const first = accounts[0]?.toLowerCase()
  if (pin.first === undefined) {
    return permittedAccount(accounts, pin.account) ? { ...pin, first } : pin
  }
  return pin.first === first ? pin : null
}

function pickedAccount(pin: Pin | null, accounts: readonly Hex[]): Hex | null {
  const kept = followedPin(pin, accounts)
  const listed = kept ? permittedAccount(accounts, kept.account) : undefined
  const granting = kept && !kept.first && accounts.length > 0 ? kept.account : undefined
  return listed ?? granting ?? accounts[0] ?? null
}

interface WagmiWallet {
  accounts: Hex[]
  chainId: number | null
  walletName: string | null
  connecting: boolean
}

function wagmiWallet(wagmi: Config): WagmiWallet {
  const { addresses, chainId, connector, status } = getAccount(wagmi)
  return {
    accounts: [...(addresses ?? [])],
    chainId: chainId ?? null,
    walletName: connector?.name ?? null,
    connecting: status === "connecting" || status === "reconnecting",
  }
}

const sameWallet = (a: WagmiWallet, b: WagmiWallet) =>
  a.chainId === b.chainId &&
  a.walletName === b.walletName &&
  a.connecting === b.connecting &&
  a.accounts.length === b.accounts.length &&
  a.accounts.every((x, i) => x === b.accounts[i])

const sameView = (a: L1WalletView, b: L1WalletView) =>
  a.account === b.account &&
  a.chainId === b.chainId &&
  a.walletName === b.walletName &&
  a.connecting === b.connecting &&
  a.pickerOpen === b.pickerOpen &&
  a.reopen === b.reopen &&
  a.accounts.length === b.accounts.length &&
  a.accounts.every((x, i) => x === b.accounts[i])

export interface L1WalletOwn {
  pin: Pin | null
  ask?: { id: number; seen: boolean }
  shown: boolean
  switching: number
}

export type L1WalletEvent =
  | { type: "listed"; accounts: readonly Hex[] }
  | { type: "pinned"; pin: Pin }
  | { type: "dropped" }
  | { type: "asked"; id: number }
  | { type: "seen"; open: boolean }
  | { type: "ended"; id: number }
  | { type: "switching" }
  | { type: "switched" }

export function l1WalletTransition(s: L1WalletOwn, e: L1WalletEvent): L1WalletOwn {
  switch (e.type) {
    case "listed": {
      const pin = followedPin(s.pin, e.accounts)
      return pin === s.pin ? s : { ...s, pin }
    }
    case "pinned":
      return { ...s, pin: e.pin }
    case "dropped":
      return s.pin ? { ...s, pin: null } : s
    case "asked":
      return { ...s, ask: { id: e.id, seen: s.shown } }
    case "seen": {
      const ask = e.open && s.ask && !s.ask.seen ? { ...s.ask, seen: true } : s.ask
      return s.shown === e.open && ask === s.ask ? s : { ...s, shown: e.open, ask }
    }
    case "ended":
      return s.ask?.id === e.id ? { ...s, ask: undefined } : s
    case "switching":
      return { ...s, switching: s.switching + 1 }
    case "switched":
      return { ...s, switching: s.switching - 1 }
  }
}

export function openL1Wallet({
  wagmi,
  report,
}: {
  wagmi: Config
  report: PlatformErrors["report"]
}): L1Wallet {
  const own = memoryStore<L1WalletOwn>({ pin: null, shown: false, switching: 0 })
  const dispatch = (event: L1WalletEvent) => own.update((s) => l1WalletTransition(s, event))
  const wallet = liveStore<WagmiWallet>(wagmiWallet(wagmi), {
    whileSubscribed(set) {
      let last: WagmiWallet | undefined
      const follow = () => {
        const next = wagmiWallet(wagmi)
        if (last && sameWallet(last, next)) return
        last = next
        batch(() => {
          dispatch({ type: "listed", accounts: next.accounts })
          set(next)
        })
      }
      follow()
      return watchAccount(wagmi, { onChange: follow })
    },
  })
  const state = derived([wallet, own.readonly], (w, s) => ({ ...w, ...s }))
  const view = derived(
    [state],
    (s): L1WalletView => ({
      account: pickedAccount(s.pin, s.accounts),
      accounts: s.accounts,
      chainId: s.chainId,
      walletName: s.walletName,
      connecting: s.connecting || s.switching > 0,
      pickerOpen: s.shown || (!!s.ask && !s.ask.seen),
      reopen: s.ask && !s.ask.seen ? s.ask.id : undefined,
    }),
    sameView,
  )
  let attempts = 0

  const switching = async <T>(work: () => Promise<T>): Promise<T> => {
    dispatch({ type: "switching" })
    try {
      return await work()
    } finally {
      dispatch({ type: "switched" })
    }
  }

  const disconnect = () => {
    dispatch({ type: "dropped" })
    const connector = liveConnector(wagmi)
    if (connector) void bestEffort("unknown", wagmiDisconnect(wagmi, { connector }))
    wagmi.setState({
      ...wagmi.state,
      connections: new Map(),
      current: null,
      status: "disconnected",
    })
  }

  return {
    view,
    async connectAnother(signal) {
      const id = ++attempts
      disconnect()
      dispatch({ type: "asked", id })
      const connected = await until(
        state,
        (s): ConnectedWallet | null | undefined => {
          if (s.ask?.id !== id) return null
          const account = s.accounts[0]
          if (account) return { account, chainId: s.chainId, walletName: s.walletName }
          return s.ask.seen && !s.shown && !s.connecting ? null : undefined
        },
        signal,
      )
      dispatch({ type: "ended", id })
      return connected ?? undefined
    },
    pickerSeen: (open) => dispatch({ type: "seen", open }),
    disconnect,
    switchNetwork: (chainId) =>
      switching(async () => {
        try {
          await wagmiSwitchChain(wagmi, { chainId })
          return true
        } catch (e) {
          if (!isWalletRejection(e)) report(e, "l1-wallet:network-switch")
          return false
        }
      }),
    selectAccount(account) {
      const first = getAccount(wagmi).addresses?.[0]?.toLowerCase()
      dispatch({ type: "pinned", pin: { account, first } })
    },
    switchAccount: (prefer) =>
      switching(async () => {
        try {
          const permitted = await requestAccountPermissions(wagmi)
          const account = (prefer && permittedAccount(permitted, prefer)) || permitted[0]
          dispatch({ type: "pinned", pin: { account } })
          return true
        } catch (e) {
          if (!isWalletRejection(e)) report(e, "l1-wallet:account-switch")
          return false
        }
      }),
    clients: (chainId, from) => getL1Clients(wagmi, chainId, from),
  }
}

export function pickAccount(
  l1: {
    accounts: readonly Hex[]
    selectAccount: (account: Hex) => void
    switchAccount: (prefer?: Hex) => Promise<unknown>
  },
  address: Hex,
): boolean {
  const permitted = permittedAccount(l1.accounts, address)
  if (permitted) {
    l1.selectAccount(permitted)
    return true
  }
  void l1.switchAccount(address)
  return false
}

export function savedInWallet(entry: Contact, walletName: string | null): boolean {
  const saved = entry.l1Wallet
  const from = saved?.provenance === "deposit-attested" && !saved.userLabeled && saved.walletName
  if (!from || from === UNLABELED_L1_NAME || !walletName) return true
  return from.trim().toLowerCase() === walletName.trim().toLowerCase()
}
