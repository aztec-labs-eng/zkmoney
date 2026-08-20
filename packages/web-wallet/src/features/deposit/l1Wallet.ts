/**
 * Minimal injected-L1-wallet connection (MetaMask et al.) over viem's
 * `custom(window.ethereum)` transport — no wagmi/RainbowKit: connect via
 * EIP-1193 requests, build a walletClient for the ERC-20 transfer that funds
 * a SIPA deposit address.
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
import { useCallback, useEffect, useState } from "react"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import { showReportableError } from "../../errors/errorModal"
import { l1ChainFor } from "../../config/env"

declare global {
  interface Window {
    ethereum?: import("viem").EIP1193Provider & {
      on?: (event: string, handler: (...args: unknown[]) => void) => void
      removeListener?: (event: string, handler: (...args: unknown[]) => void) => void
    }
  }
}

async function connectWallet(): Promise<Hex[]> {
  if (!window.ethereum) throw new Error("No EVM wallet found — install MetaMask (or similar)")
  const accounts = (await window.ethereum.request({ method: "eth_requestAccounts" })) as Hex[]
  if (!accounts[0]) throw new Error("No account returned")
  return accounts
}

async function getConnectedAccounts(): Promise<Hex[]> {
  if (!window.ethereum) return []
  try {
    return (await window.ethereum.request({ method: "eth_accounts" })) as Hex[]
  } catch {
    return []
  }
}

/** Re-open the wallet's account permission picker (EIP-2255) and return the permitted set. */
async function requestAccountPermissions(): Promise<Hex[]> {
  if (!window.ethereum) throw new Error("No EVM wallet found")
  await window.ethereum.request({
    method: "wallet_requestPermissions",
    params: [{ eth_accounts: {} }],
  })
  const accounts = (await window.ethereum.request({ method: "eth_accounts" })) as Hex[]
  if (!accounts[0]) throw new Error("No account selected")
  return accounts
}

async function getWalletChainId(): Promise<number | null> {
  if (!window.ethereum) return null
  try {
    const hex = (await window.ethereum.request({ method: "eth_chainId" })) as string
    return parseInt(hex, 16)
  } catch {
    return null
  }
}

/** Add the local anvil network to the wallet (so `switchChain` stops 4902-ing). */
async function addLocalChain(chainId: number, rpcUrl: string): Promise<void> {
  if (!window.ethereum) throw new Error("No wallet found")
  await window.ethereum.request({
    method: "wallet_addEthereumChain",
    params: [
      {
        chainId: `0x${chainId.toString(16)}`,
        chainName: `Aztec Sandbox (${chainId})`,
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: [rpcUrl],
      },
    ],
  })
}

/**
 * Switch to `chainId`; for the local anvil chain, add it first if the wallet lacks it (4902).
 *
 * Auto-add is scoped to the local chain because it is the only one no wallet can be expected to
 * know. A public chain the wallet doesn't offer is the user's own wallet setup to fix — injecting
 * our own entry for it would register a duplicate Sepolia/mainnet pointed at whichever RPC this
 * build happens to carry, under the sandbox's name.
 */
async function switchChain(chainId: number, rpcUrl?: string): Promise<void> {
  if (!window.ethereum) throw new Error("No wallet found")
  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: `0x${chainId.toString(16)}` }],
    })
  } catch (err: unknown) {
    if ((err as { code?: number }).code !== 4902) throw err
    if (rpcUrl && chainId === L1_CHAIN_ID.LOCAL) {
      await addLocalChain(chainId, rpcUrl)
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: `0x${chainId.toString(16)}` }],
      })
      return
    }
    throw new Error(
      `Chain ${chainId} isn't in your wallet. Add the network${
        rpcUrl ? ` (RPC ${rpcUrl})` : ""
      } and retry.`,
    )
  }
}

interface L1Clients {
  publicClient: PublicClient
  walletClient: WalletClient
  account: Hex
  chain: Chain
}

/**
 * Wallet + public clients over the injected provider, switching to `chainId`
 * first. `from` pins the sending account to the app's selection — the wallet's
 * own "active" account ordering is not authoritative for the deposit.
 *
 * A `from` the wallet no longer permits is refused rather than substituted. On the recovery and
 * sweep exits that address is who gets paid, so quietly using another one sends the funds to the
 * wrong place.
 */
export async function getL1Clients(
  chainId: number,
  rpcUrl?: string,
  from?: Hex,
): Promise<L1Clients> {
  if (!window.ethereum) throw new Error("No EVM wallet found")
  if ((await getWalletChainId()) !== chainId) await switchChain(chainId, rpcUrl)
  const chain = l1ChainFor(chainId)
  const transport = custom(window.ethereum)
  const publicClient = createPublicClient({ chain, transport })
  const walletClient = createWalletClient({ chain, transport })
  const addresses = await walletClient.requestAddresses()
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
  connecting: boolean
  /** True when connected but on the wrong chain for the active network. */
  wrongChain: boolean
  connect: () => Promise<void>
  /** Switch (adding the local chain if the wallet lacks it) to the expected chain. */
  switchNetwork: () => Promise<void>
  /** Pick the sending account among the permitted ones. */
  selectAccount: (account: Hex) => void
  /** Re-open the wallet's permission picker to grant more accounts. */
  switchAccount: () => Promise<void>
}

/** React state for the connected injected wallet, tracking account/chain changes. */
export function useL1Wallet(opts?: { expectedChainId?: number; rpcUrl?: string }): L1WalletState {
  const [accounts, setAccounts] = useState<Hex[]>([])
  const [account, setAccount] = useState<Hex | null>(null)
  const [chainId, setChainId] = useState<number | null>(null)
  const [connecting, setConnecting] = useState(false)

  // A new permitted set keeps the current selection when still granted.
  const adopt = useCallback((list: Hex[]) => {
    setAccounts(list)
    setAccount((prev) =>
      prev && list.some((a) => a.toLowerCase() === prev.toLowerCase()) ? prev : list[0] ?? null,
    )
  }, [])

  useEffect(() => {
    getConnectedAccounts().then((list) => list.length && adopt(list))
    getWalletChainId().then((c) => c != null && setChainId(c))
    if (!window.ethereum?.on) return
    const onAccounts = (...a: unknown[]) => adopt(a[0] as Hex[])
    const onChain = (...a: unknown[]) => setChainId(parseInt(a[0] as string, 16))
    window.ethereum.on("accountsChanged", onAccounts)
    window.ethereum.on("chainChanged", onChain)
    return () => {
      window.ethereum?.removeListener?.("accountsChanged", onAccounts)
      window.ethereum?.removeListener?.("chainChanged", onChain)
    }
  }, [adopt])

  const connect = useCallback(async () => {
    setConnecting(true)
    try {
      adopt(await connectWallet())
      setChainId(await getWalletChainId())
    } catch (e) {
      showReportableError(e, "l1-wallet:connect")
    } finally {
      setConnecting(false)
    }
  }, [adopt])

  const expectedChainId = opts?.expectedChainId
  const rpcUrl = opts?.rpcUrl
  const wrongChain = expectedChainId != null && chainId != null && chainId !== expectedChainId

  const switchNetwork = useCallback(async () => {
    if (expectedChainId == null) return
    setConnecting(true)
    try {
      await switchChain(expectedChainId, rpcUrl)
      setChainId(await getWalletChainId())
    } catch (e) {
      showReportableError(e, "l1-wallet:network-switch")
    } finally {
      setConnecting(false)
    }
  }, [expectedChainId, rpcUrl])

  const switchAccount = useCallback(async () => {
    setConnecting(true)
    try {
      adopt(await requestAccountPermissions())
    } catch (e) {
      showReportableError(e, "l1-wallet:account-switch")
    } finally {
      setConnecting(false)
    }
  }, [adopt])

  const selectAccount = useCallback((a: Hex) => setAccount(a), [])

  return {
    account,
    accounts,
    chainId,
    connecting,
    wrongChain,
    connect,
    switchNetwork,
    selectAccount,
    switchAccount,
  }
}
