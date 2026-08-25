/**
 * L1 wallet connection over wagmi/RainbowKit: exposes the connected account and a viem
 * walletClient for the ERC-20 transfer that funds a SIPA deposit address.
 */
import { createWalletClient, custom, type Chain, type Hex, type WalletClient } from "viem"
import { useCallback, useState } from "react"
import { useAccount, useSwitchChain } from "wagmi"
import { useAccountModal, useConnectModal } from "@rainbow-me/rainbowkit"
import { getAccount, switchChain as wagmiSwitchChain } from "wagmi/actions"
import { showReportableError } from "../../errors/errorModal"
import { l1ChainFor } from "../../config/env"
import { wagmiConfig } from "./wagmi"

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> }

/**
 * The connected wallet, but only if it can actually be called: wagmi will hand back a
 * method-less stub rehydrated from storage, which reads as connected and answers nothing.
 */
function liveConnector() {
  const { connector } = getAccount(wagmiConfig())
  return typeof connector?.getProvider === "function" ? connector : undefined
}

/** The wagmi-connected wallet's provider, else the injected one (demo mode installs a fake). */
async function connectorProvider(): Promise<Eip1193> {
  const connector = liveConnector()
  if (connector) return (await connector.getProvider()) as Eip1193
  if (window.ethereum) return window.ethereum as Eip1193
  throw new Error("No wallet connected")
}

async function ensureChain(provider: Eip1193, chainId: number): Promise<void> {
  const config = wagmiConfig()
  const { chainId: current } = getAccount(config)
  if (liveConnector()) {
    if (current !== chainId) await wagmiSwitchChain(config, { chainId })
    return
  }
  const hex = `0x${chainId.toString(16)}`
  if ((await provider.request({ method: "eth_chainId" })) !== hex) {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] })
  }
}

/** Re-open the wallet's account permission picker (EIP-2255) and return the permitted set. */
async function requestAccountPermissions(): Promise<Hex[]> {
  const provider = await connectorProvider()
  await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] })
  const accounts = (await provider.request({ method: "eth_accounts" })) as Hex[]
  if (!accounts[0]) throw new Error("No account selected")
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
export async function getL1Clients(chainId: number, from?: Hex): Promise<L1Clients> {
  const provider = await connectorProvider()
  await ensureChain(provider, chainId)
  const chain = l1ChainFor(chainId)
  const walletClient = createWalletClient({ chain, transport: custom(provider) })
  // A wagmi connector already holds permission; the bare injected fallback must still prompt.
  const addresses = liveConnector()
    ? await walletClient.getAddresses()
    : await walletClient.requestAddresses()
  const account = from
    ? addresses.find((a) => a.toLowerCase() === from.toLowerCase())
    : addresses[0]
  if (!account) {
    throw new Error(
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
  /** Drop the wagmi session. The wallet itself stays permitted until the user revokes it. */
  disconnect: () => void
  /** Switch to the expected chain (the connector adds it when the wallet lacks it). */
  switchNetwork: () => Promise<void>
  /** Pick the sending account among the permitted ones. */
  selectAccount: (account: Hex) => void
  /** Re-open the wallet's permission picker to grant more accounts. */
  switchAccount: () => Promise<void>
}

/** React state for the wagmi-connected wallet. */
export function useL1Wallet(opts?: { expectedChainId?: number; rpcUrl?: string }): L1WalletState {
  const { addresses, chainId, connector, isConnecting, isReconnecting } = useAccount()
  const { switchChainAsync, isPending: switching } = useSwitchChain()
  const { openConnectModal } = useConnectModal()
  const { openAccountModal } = useAccountModal()
  const [selected, setSelected] = useState<Hex | null>(null)
  const [busy, setBusy] = useState(false)

  const accounts = (addresses ?? []) as Hex[]
  const account =
    selected && accounts.some((a) => a.toLowerCase() === selected.toLowerCase())
      ? selected
      : accounts[0] ?? null

  const expectedChainId = opts?.expectedChainId
  const wrongChain = expectedChainId != null && chainId != null && chainId !== expectedChainId

  const switchNetwork = useCallback(async () => {
    if (expectedChainId == null) return
    try {
      await switchChainAsync({ chainId: expectedChainId })
    } catch (e) {
      showReportableError(e, "l1-wallet:network-switch")
    }
  }, [expectedChainId, switchChainAsync])

  const switchAccount = useCallback(async () => {
    setBusy(true)
    try {
      const [first] = await requestAccountPermissions()
      setSelected(first)
    } catch (e) {
      showReportableError(e, "l1-wallet:account-switch")
    } finally {
      setBusy(false)
    }
  }, [])

  const connect = useCallback(async () => {
    ;(openAccountModal ?? openConnectModal)?.()
  }, [openAccountModal, openConnectModal])

  const disconnect = useCallback(() => {
    setSelected(null)
    const config = wagmiConfig()
    // Tear the wallet's session down best-effort, then drop ours regardless. A phone that dropped
    // the session answers a disconnect no sooner than it answers anything else — the button has to
    // work anyway. wagmi's own disconnect action is unusable for that: it snapshots the connections
    // map before awaiting the wallet and writes it back after, so a late answer wipes a reconnect
    // made in between.
    const connector = liveConnector()
    if (connector) {
      // Detach the connection listeners here too — wagmi only unwires them inside that action.
      const { change, disconnect: onDisconnect, connect } = config._internal.events
      connector.emitter.off("change", change)
      connector.emitter.off("disconnect", onDisconnect)
      connector.emitter.on("connect", connect)
      void Promise.resolve()
        .then(() => connector.disconnect())
        .catch(() => {})
    }
    config.setState({
      ...config.state,
      connections: new Map(),
      current: null,
      status: "disconnected",
    })
  }, [])

  return {
    account,
    accounts,
    chainId: chainId ?? null,
    walletName: connector?.name ?? null,
    connecting: isConnecting || isReconnecting || switching || busy,
    wrongChain,
    connect,
    disconnect,
    switchNetwork,
    selectAccount: setSelected,
    switchAccount,
  }
}
