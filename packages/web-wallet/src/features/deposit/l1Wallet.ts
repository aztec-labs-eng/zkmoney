/**
 * Minimal injected-L1-wallet connection (MetaMask et al.) over viem's
 * `custom(window.ethereum)` transport — no wagmi/RainbowKit. Mirrors the
 * pattern in `aztec-kit/apps/bridge` (`services/l1/{wallet,clients}.ts`):
 * connect via EIP-1193 requests, build a walletClient for the ERC-20 transfer
 * that funds a SIPA deposit address.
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
import { foundry, mainnet, sepolia } from "viem/chains"
import { useCallback, useEffect, useState } from "react"

declare global {
  interface Window {
    ethereum?: import("viem").EIP1193Provider & {
      on?: (event: string, handler: (...args: unknown[]) => void) => void
      removeListener?: (event: string, handler: (...args: unknown[]) => void) => void
    }
  }
}

const CHAIN_MAP: Record<number, Chain> = { 31337: foundry, 11155111: sepolia, 1: mainnet }

export function getChain(chainId: number): Chain {
  return CHAIN_MAP[chainId] ?? { ...foundry, id: chainId, name: `Chain ${chainId}` }
}

export async function connectWallet(): Promise<Hex> {
  if (!window.ethereum) throw new Error("No EVM wallet found — install MetaMask (or similar)")
  const accounts = (await window.ethereum.request({ method: "eth_requestAccounts" })) as Hex[]
  if (!accounts[0]) throw new Error("No account returned")
  return accounts[0]
}

export async function getConnectedAccount(): Promise<Hex | null> {
  if (!window.ethereum) return null
  try {
    const accounts = (await window.ethereum.request({ method: "eth_accounts" })) as Hex[]
    return accounts[0] ?? null
  } catch {
    return null
  }
}

/** Open the wallet's account picker (EIP-2255) and return the newly selected account. */
export async function requestAccountSwitch(): Promise<Hex> {
  if (!window.ethereum) throw new Error("No EVM wallet found")
  await window.ethereum.request({
    method: "wallet_requestPermissions",
    params: [{ eth_accounts: {} }],
  })
  const accounts = (await window.ethereum.request({ method: "eth_accounts" })) as Hex[]
  if (!accounts[0]) throw new Error("No account selected")
  return accounts[0]
}

export async function getWalletChainId(): Promise<number | null> {
  if (!window.ethereum) return null
  try {
    const hex = (await window.ethereum.request({ method: "eth_chainId" })) as string
    return parseInt(hex, 16)
  } catch {
    return null
  }
}

/** Add the local anvil network to the wallet (so `switchChain` stops 4902-ing). */
export async function addLocalChain(chainId: number, rpcUrl: string): Promise<void> {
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

/** Switch to `chainId`; for the local anvil chain, add it first if the wallet lacks it (4902). */
export async function switchChain(chainId: number, rpcUrl?: string): Promise<void> {
  if (!window.ethereum) throw new Error("No wallet found")
  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: `0x${chainId.toString(16)}` }],
    })
  } catch (err: unknown) {
    if ((err as { code?: number }).code === 4902 && rpcUrl) {
      await addLocalChain(chainId, rpcUrl)
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: `0x${chainId.toString(16)}` }],
      })
      return
    }
    if ((err as { code?: number }).code === 4902) {
      throw new Error(
        `Chain ${chainId} isn't in your wallet. Add the local network (RPC ${rpcUrl ?? "http://localhost:8545"}, chain id ${chainId}) and retry.`,
      )
    }
    throw err
  }
}

export interface L1Clients {
  publicClient: PublicClient
  walletClient: WalletClient
  account: Hex
  chain: Chain
}

/** Wallet + public clients over the injected provider, switching to `chainId` first. */
export async function getL1Clients(chainId: number, rpcUrl?: string): Promise<L1Clients> {
  if (!window.ethereum) throw new Error("No EVM wallet found")
  if ((await getWalletChainId()) !== chainId) await switchChain(chainId, rpcUrl)
  const chain = getChain(chainId)
  const transport = custom(window.ethereum)
  const publicClient = createPublicClient({ chain, transport })
  const walletClient = createWalletClient({ chain, transport })
  const [account] = await walletClient.requestAddresses()
  if (!account) throw new Error("No account connected")
  return { publicClient, walletClient, account, chain }
}

export interface L1WalletState {
  account: Hex | null
  chainId: number | null
  connecting: boolean
  error?: string
  /** True when connected but on the wrong chain for the active network. */
  wrongChain: boolean
  connect: () => Promise<void>
  /** Switch (adding the local chain if the wallet lacks it) to the expected chain. */
  switchNetwork: () => Promise<void>
  /** Open the wallet's account picker to switch the active L1 address. */
  switchAccount: () => Promise<void>
}

/** React state for the connected injected wallet, tracking account/chain changes. */
export function useL1Wallet(opts?: { expectedChainId?: number; rpcUrl?: string }): L1WalletState {
  const [account, setAccount] = useState<Hex | null>(null)
  const [chainId, setChainId] = useState<number | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    getConnectedAccount().then((a) => a && setAccount(a))
    getWalletChainId().then((c) => c != null && setChainId(c))
    if (!window.ethereum?.on) return
    const onAccounts = (...a: unknown[]) => setAccount(((a[0] as string[])[0] as Hex) ?? null)
    const onChain = (...a: unknown[]) => setChainId(parseInt(a[0] as string, 16))
    window.ethereum.on("accountsChanged", onAccounts)
    window.ethereum.on("chainChanged", onChain)
    return () => {
      window.ethereum?.removeListener?.("accountsChanged", onAccounts)
      window.ethereum?.removeListener?.("chainChanged", onChain)
    }
  }, [])

  const connect = useCallback(async () => {
    setConnecting(true)
    setError(undefined)
    try {
      setAccount(await connectWallet())
      setChainId(await getWalletChainId())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setConnecting(false)
    }
  }, [])

  const expectedChainId = opts?.expectedChainId
  const rpcUrl = opts?.rpcUrl
  const wrongChain = expectedChainId != null && chainId != null && chainId !== expectedChainId

  const switchNetwork = useCallback(async () => {
    if (expectedChainId == null) return
    setConnecting(true)
    setError(undefined)
    try {
      await switchChain(expectedChainId, rpcUrl)
      setChainId(await getWalletChainId())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setConnecting(false)
    }
  }, [expectedChainId, rpcUrl])

  const switchAccount = useCallback(async () => {
    setConnecting(true)
    setError(undefined)
    try {
      setAccount(await requestAccountSwitch())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setConnecting(false)
    }
  }, [])

  return { account, chainId, connecting, error, wrongChain, connect, switchNetwork, switchAccount }
}
