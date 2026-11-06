/**
 * L1 wallet connection over wagmi/RainbowKit: exposes the connected account and a viem
 * walletClient for the ERC-20 transfer that funds a SIPA deposit address.
 */
import {
  BaseError,
  ChainMismatchError,
  ProviderDisconnectedError,
  UserRejectedRequestError,
  createWalletClient,
  custom,
  type Chain,
  type Hex,
  type WalletClient,
} from "viem"
import { useCallback, useState } from "react"
import { flushSync } from "react-dom"
import { useAccount, useConfig, useSwitchChain, type Config } from "wagmi"
import { useAccountModal, useConnectModal } from "@rainbow-me/rainbowkit"
import { L1_PLACEHOLDER_NAME } from "@obsidion/front-core"
import type { Contact } from "@obsidion/front-core"
import {
  disconnect as wagmiDisconnect,
  getAccount,
  switchChain as wagmiSwitchChain,
  watchAccount,
} from "wagmi/actions"
import { WalletError, bestEffort } from "@obsidion/core/errors"
import { showReportableError } from "../errors/errorModal"
import { useScreenFlow } from "../ui/useScreenFlow"
import { walletChainFor } from "./walletChains"

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> }

// Some wallets behind WalletConnect reject with a generic code and only say so in the message.
const REJECTION_MESSAGE =
  /^(the )?user (has )?(rejected|denied|cancell?ed)\b|\b(rejected|denied|cancell?ed) by (the )?user\b/i

/** True when the user dismissed the wallet's prompt, however deeply viem wrapped it. */
export function isWalletRejection(err: unknown): boolean {
  if (err instanceof BaseError) {
    return (
      err.walk(
        (e) =>
          e instanceof UserRejectedRequestError ||
          (e instanceof BaseError && REJECTION_MESSAGE.test(e.details)),
      ) !== null
    )
  }
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown }
  return (
    code === UserRejectedRequestError.code ||
    (typeof message === "string" && REJECTION_MESSAGE.test(message))
  )
}

const WALLETCONNECT_USER_DISCONNECTED = 6000
const DISCONNECT_MESSAGE = /^user disconnected\.?$/i

export function isWalletDisconnect(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const { code, details, message, cause } = err as Record<string, unknown>
  const text = details ?? message
  return (
    code === ProviderDisconnectedError.code ||
    code === WALLETCONNECT_USER_DISCONNECTED ||
    (typeof text === "string" && DISCONNECT_MESSAGE.test(text)) ||
    isWalletDisconnect(cause)
  )
}

export function isWrongNetwork(err: unknown): boolean {
  return err instanceof BaseError && err.walk((e) => e instanceof ChainMismatchError) !== null
}

/**
 * viem retries a failed eth_sendTransaction as wallet_sendTransaction. WalletConnect forwards that to
 * its public RPC, whose error then replaces the wallet's own, a rejection included. Refusing it here
 * makes viem rethrow the original.
 */
function withoutWalletNamespace(provider: Eip1193): Eip1193 {
  return {
    request: (args) =>
      args.method === "wallet_sendTransaction"
        ? Promise.reject({ code: -32601, message: "Method not found" })
        : provider.request(args),
  }
}

/**
 * The connected wallet, but only if it can actually be called: wagmi will hand back a
 * method-less stub rehydrated from storage, which reads as connected and answers nothing.
 */
function liveConnector(wagmi: Config) {
  const { connector } = getAccount(wagmi)
  return typeof connector?.getProvider === "function" ? connector : undefined
}

/** The wagmi-connected wallet's provider, else the injected one (demo mode installs a fake). */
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

/** Re-open the wallet's account permission picker (EIP-2255) and return the permitted set. */
async function requestAccountPermissions(wagmi: Config): Promise<Hex[]> {
  const provider = await connectorProvider(wagmi)
  await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] })
  const accounts = (await provider.request({ method: "eth_accounts" })) as Hex[]
  if (!accounts[0]) throw new WalletError("unknown", "No account selected")
  return accounts
}

interface L1Clients {
  walletClient: WalletClient
  account: Hex
  chain: Chain
}

/**
 * A signing client over the connected wallet, switching to `chainId` first. Reads belong on the
 * app's own RPC (`l1PublicClient`): connected over a scanned QR the wallet is a phone behind a
 * WalletConnect relay, and plenty of mobile wallets answer no reads at all.
 * `from` pins the sending account to the app's selection — a `from` the wallet no longer permits
 * is refused rather than substituted: on the recovery and sweep exits that address is who gets paid.
 */
export async function getL1Clients(wagmi: Config, chainId: number, from?: Hex): Promise<L1Clients> {
  const provider = await connectorProvider(wagmi)
  await ensureChain(wagmi, provider, chainId)
  // A fake config may list no chains: the L1 still resolves.
  const chain = walletChainFor(chainId, wagmi.chains ?? [])
  const walletClient = createWalletClient({
    chain,
    transport: custom(withoutWalletNamespace(provider)),
  })
  // A wagmi connector already holds permission; the bare injected fallback must still prompt.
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

interface L1WalletState {
  /** The account deposits send from — the app's selection, not the wallet's. */
  account: Hex | null
  /** Every account the wallet has permitted for this origin. */
  accounts: Hex[]
  chainId: number | null
  /** Connector name for display ("Deposit from Rainbow"). */
  walletName: string | null
  connecting: boolean
  /** True when connected but on the wrong chain for the active network. */
  wrongChain: boolean
  /** Open RainbowKit's connect modal (the account modal once connected). */
  connect: () => Promise<void>
  /**
   * True while a connect is out: RainbowKit's wallet picker is up, the WalletConnect sheet it opens
   * included, or `connectAnother` is opening it.
   */
  pickerOpen: boolean
  /**
   * Drop the connected wallet and open RainbowKit's connect modal for another. `then` runs with the
   * wallet the modal connects; never for a dismissed modal, nor once a later connect of this hook
   * replaced it.
   */
  connectAnother: (then?: (wallet: ConnectedWallet) => void) => void
  /** Drop the wagmi session. The wallet itself stays permitted until the user revokes it. */
  disconnect: () => void
  /** Switch to the expected chain (the connector adds it when the wallet lacks it); true once switched. */
  switchNetwork: () => Promise<boolean>
  /** Pick the sending account among the permitted ones; held until the wallet switches account. */
  selectAccount: (account: Hex) => void
  /**
   * Re-open the wallet's permission picker to grant more accounts, then send from `prefer` when
   * granted, else from the first permitted account. Resolves false when the wallet refused.
   */
  switchAccount: (prefer?: Hex) => Promise<boolean | void>
  /** The page's wagmi config, which the exits sign with. */
  wagmi: Config
}

/** The wallet a `connectAnother` connected. */
export interface ConnectedWallet {
  account: Hex
  chainId: number | null
  walletName: string | null
}

/** The latest render's view of the connect modal. */
interface ConnectInputs {
  wagmi: Config
  openConnectModal?: () => void
  pickerOpen: boolean
  connecting: boolean
  disconnect: () => void
  setReopen: (reopen: boolean) => void
}

/** Opens the connect modal for another wallet and runs its continuation once one connects. */
function openConnectFlow(live: () => ConnectInputs) {
  let drop: (() => void) | undefined
  /** Runs `then` on the next account the modal connects. */
  const waitFor = (wagmi: Config, then: (wallet: ConnectedWallet) => void) => {
    let unwatch = () => {}
    const end = () => {
      unwatch()
      if (drop === end) drop = undefined
    }
    unwatch = watchAccount(wagmi, {
      onChange({ address, chainId, connector }) {
        if (!address) return
        // A modal dismissed earlier left nothing to continue.
        const { pickerOpen, connecting } = live()
        end()
        if (pickerOpen || connecting) {
          then({ account: address, chainId: chainId ?? null, walletName: connector?.name ?? null })
        }
      },
    })
    drop = end
  }
  return {
    start(signal: AbortSignal) {
      signal.addEventListener("abort", () => drop?.())
    },
    connect() {
      drop?.()
    },
    connectAnother(then?: (wallet: ConnectedWallet) => void) {
      const { wagmi, disconnect, setReopen } = live()
      drop?.()
      if (then) waitFor(wagmi, then)
      // RainbowKit offers its connect modal only once a render has seen the wallet disconnected.
      flushSync(() => {
        setReopen(true)
        disconnect()
      })
      live().openConnectModal?.()
      setReopen(false)
    },
  }
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The wallet's spelling of `address`, if the wallet permits it. */
export function permittedAccount(accounts: readonly Hex[], address: string): Hex | undefined {
  return accounts.find((a) => sameAddress(a, address))
}

/**
 * Send from `address`: pinned at once when the wallet permits it, else the wallet's account picker
 * opens and it is pinned once granted. True when pinned at once.
 */
export function pickAccount(
  l1: Pick<L1WalletState, "accounts" | "selectAccount" | "switchAccount">,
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

/**
 * Whether a saved wallet is an account of the connected wallet app. A deposit names its funder
 * after the wallet it came from; a contact without that name counts as the connected wallet's.
 */
export function savedInWallet(entry: Contact, walletName: string | null): boolean {
  const saved = entry.l1Wallet
  const from = saved?.provenance === "deposit-attested" && !saved.userLabeled && saved.walletName
  if (!from || from === L1_PLACEHOLDER_NAME || !walletName) return true
  return from.trim().toLowerCase() === walletName.trim().toLowerCase()
}

/** React state for the wagmi-connected wallet. */
export function useL1Wallet(opts?: { expectedChainId?: number; rpcUrl?: string }): L1WalletState {
  const { addresses, chainId, connector, isConnecting, isReconnecting } = useAccount()
  const { switchChainAsync, isPending: switching } = useSwitchChain()
  const { openConnectModal, connectModalOpen } = useConnectModal()
  const { openAccountModal } = useAccountModal()
  const wagmi = useConfig()
  // The app's pick, and the wallet's active account when it was made: a switch in the wallet drops it.
  const [selected, setPin] = useState<{ account: Hex; first?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  // Set by `connectAnother` while it disconnects, until it opens the connect modal.
  const [reopen, setReopen] = useState(false)

  const accounts = (addresses ?? []) as Hex[]
  const first = accounts[0]?.toLowerCase()
  const listed = selected ? permittedAccount(accounts, selected.account) : undefined
  // A grant reaches wagmi renders after the wallet answers, maybe in another order: its pick shows
  // meanwhile, with `first` unset until wagmi lists it.
  const granting = selected && !selected.first && accounts.length > 0 ? selected.account : undefined
  const pin = !selected
    ? selected
    : !selected.first
    ? listed
      ? { ...selected, first }
      : selected
    : selected.first === first
    ? selected
    : null
  if (pin !== selected) setPin(pin)
  const account = listed ?? granting ?? accounts[0] ?? null
  const selectAccount = useCallback((next: Hex) => setPin({ account: next, first }), [first])

  const expectedChainId = opts?.expectedChainId
  const wrongChain = expectedChainId != null && chainId != null && chainId !== expectedChainId

  const switchNetwork = useCallback(async () => {
    if (expectedChainId == null) return false
    try {
      await switchChainAsync({ chainId: expectedChainId })
      return true
    } catch (e) {
      if (!isWalletRejection(e)) showReportableError(e, "l1-wallet:network-switch")
      return false
    }
  }, [expectedChainId, switchChainAsync])

  const switchAccount = useCallback(
    async (prefer?: Hex) => {
      setBusy(true)
      try {
        const permitted = await requestAccountPermissions(wagmi)
        // Without `prefer`, the active account, which the wallet lists first.
        const next = (prefer && permittedAccount(permitted, prefer)) || permitted[0]
        setPin({ account: next })
        return true
      } catch (e) {
        if (!isWalletRejection(e)) showReportableError(e, "l1-wallet:account-switch")
        return false
      } finally {
        setBusy(false)
      }
    },
    [wagmi],
  )

  const disconnect = useCallback(() => {
    setPin(null)
    // Tear the wallet's session down best-effort, then drop ours regardless. wagmi clears its
    // state only after the wallet answers, and a phone that dropped the session answers a
    // disconnect no sooner than it answers anything else — the button has to work anyway.
    const connector = liveConnector(wagmi)
    if (connector) void bestEffort("unknown", wagmiDisconnect(wagmi, { connector }))
    wagmi.setState({
      ...wagmi.state,
      connections: new Map(),
      current: null,
      status: "disconnected",
    })
  }, [wagmi])

  const connecting = isConnecting || isReconnecting || switching || busy
  const pickerOpen = connectModalOpen || reopen
  const flow = useScreenFlow(
    { wagmi, openConnectModal, pickerOpen, connecting, disconnect, setReopen },
    openConnectFlow,
  )
  const connect = useCallback(async () => {
    flow.connect()
    ;(openAccountModal ?? openConnectModal)?.()
  }, [flow, openAccountModal, openConnectModal])

  return {
    account,
    accounts,
    chainId: chainId ?? null,
    walletName: connector?.name ?? null,
    connecting,
    wrongChain,
    connect,
    pickerOpen,
    connectAnother: flow.connectAnother,
    disconnect,
    switchNetwork,
    selectAccount,
    switchAccount,
    wagmi,
  }
}
