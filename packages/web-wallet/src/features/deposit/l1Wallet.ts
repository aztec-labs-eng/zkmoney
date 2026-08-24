/**
 * L1 wallet connection over wagmi/RainbowKit: exposes the connected account and a viem
 * walletClient for the ERC-20 transfer that funds a SIPA deposit address.
 */
import {
  createPublicClient,
  createWalletClient,
  custom,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem"
import { useCallback, useState } from "react"
import { useAccount, useDisconnect, useSwitchChain } from "wagmi"
import { useAccountModal, useConnectModal } from "@rainbow-me/rainbowkit"
import { getAccount, switchChain as wagmiSwitchChain } from "wagmi/actions"
import { showReportableError } from "../../errors/errorModal"
import { l1ChainFor } from "../../config/env"
import { wagmiConfig } from "./wagmi"

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> }

/** The wagmi-connected wallet's provider, else the injected one (demo mode installs a fake). */
async function connectorProvider(): Promise<Eip1193> {
  const { connector } = getAccount(wagmiConfig())
  if (connector) return (await connector.getProvider()) as Eip1193
  if (window.ethereum) return window.ethereum as Eip1193
  throw new Error("No wallet connected")
}

async function ensureChain(provider: Eip1193, chainId: number): Promise<void> {
  const config = wagmiConfig()
  const { connector, chainId: current } = getAccount(config)
  if (connector) {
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
  publicClient: PublicClient
  walletClient: WalletClient
  account: Hex
  chain: Chain
}

/**
 * Wallet + public clients over the connected wallet, switching to `chainId` first.
 * `from` pins the sending account to the app's selection — a `from` the wallet no longer permits
 * is refused rather than substituted: on the recovery and sweep exits that address is who gets paid.
 */
export async function getL1Clients(
  chainId: number,
  _rpcUrl?: string,
  from?: Hex,
): Promise<L1Clients> {
  const provider = await connectorProvider()
  await ensureChain(provider, chainId)
  const chain = l1ChainFor(chainId)
  const transport = custom(provider)
  const publicClient = createPublicClient({ chain, transport })
  const walletClient = createWalletClient({ chain, transport })
  // A wagmi connector already holds permission; the bare injected fallback must still prompt.
  const addresses = getAccount(wagmiConfig()).connector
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
  return { publicClient, walletClient, account, chain }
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
  const { disconnect: wagmiDisconnect } = useDisconnect()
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
    wagmiDisconnect()
  }, [wagmiDisconnect])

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
