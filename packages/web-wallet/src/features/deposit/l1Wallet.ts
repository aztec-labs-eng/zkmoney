/**
 * Minimal L1-wallet connection for the ERC-20 transfer that funds a SIPA
 * deposit address — no wagmi/RainbowKit: EIP-1193 requests over viem's
 * `custom(provider)` transport. Two connection kinds: the injected provider
 * (MetaMask et al.) and a WalletConnect session to a phone wallet
 * (`connectMobile`, QR pairing).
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
import { useCallback, useEffect, useRef, useState } from "react"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import { showReportableError } from "../../errors/errorModal"
import { l1ChainFor } from "../../config/env"
import { getWalletConnectProvider } from "./walletConnect"

declare global {
  interface Window {
    ethereum?: import("viem").EIP1193Provider & {
      on?: (event: string, handler: (...args: unknown[]) => void) => void
      removeListener?: (event: string, handler: (...args: unknown[]) => void) => void
    }
  }
}

type Eip1193 = NonNullable<Window["ethereum"]>

// A WalletConnect session swaps its provider in here; null = injected.
let activeProvider: Eip1193 | null = null

function getProvider(): Eip1193 | undefined {
  return activeProvider ?? window.ethereum
}

// Injected wallets answer eth_chainId (and chainChanged) with hex; WalletConnect
// answers eth_chainId with a decimal number.
const toChainId = (raw: unknown): number =>
  typeof raw === "number" ? raw : parseInt(raw as string, 16)

export async function connectWallet(): Promise<Hex[]> {
  const p = getProvider()
  if (!p) throw new Error("No EVM wallet found — install MetaMask (or similar)")
  const accounts = (await p.request({ method: "eth_requestAccounts" })) as Hex[]
  if (!accounts[0]) throw new Error("No account returned")
  return accounts
}

export async function getConnectedAccounts(): Promise<Hex[]> {
  const p = getProvider()
  if (!p) return []
  try {
    return (await p.request({ method: "eth_accounts" })) as Hex[]
  } catch {
    return []
  }
}

/** Re-open the wallet's account permission picker (EIP-2255) and return the permitted set. */
export async function requestAccountPermissions(): Promise<Hex[]> {
  const p = getProvider()
  if (!p) throw new Error("No EVM wallet found")
  await p.request({
    method: "wallet_requestPermissions",
    params: [{ eth_accounts: {} }],
  })
  const accounts = (await p.request({ method: "eth_accounts" })) as Hex[]
  if (!accounts[0]) throw new Error("No account selected")
  return accounts
}

export async function getWalletChainId(): Promise<number | null> {
  const p = getProvider()
  if (!p) return null
  try {
    return toChainId(await p.request({ method: "eth_chainId" }))
  } catch {
    return null
  }
}

/** Add the local anvil network to the wallet (so `switchChain` stops 4902-ing). */
export async function addLocalChain(chainId: number, rpcUrl: string): Promise<void> {
  const p = getProvider()
  if (!p) throw new Error("No wallet found")
  await p.request({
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
export async function switchChain(chainId: number, rpcUrl?: string): Promise<void> {
  const p = getProvider()
  if (!p) throw new Error("No wallet found")
  try {
    await p.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: `0x${chainId.toString(16)}` }],
    })
  } catch (err: unknown) {
    if ((err as { code?: number }).code !== 4902) throw err
    if (rpcUrl && chainId === L1_CHAIN_ID.LOCAL) {
      await addLocalChain(chainId, rpcUrl)
      await p.request({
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

export interface L1Clients {
  publicClient: PublicClient
  walletClient: WalletClient
  account: Hex
  chain: Chain
}

/**
 * Wallet + public clients over the active provider, switching to `chainId`
 * first. `from` pins the sending account to the app's selection — the wallet's
 * own "active" account ordering is not authoritative for the deposit.
 */
export async function getL1Clients(
  chainId: number,
  rpcUrl?: string,
  from?: Hex,
): Promise<L1Clients> {
  const p = getProvider()
  if (!p) throw new Error("No EVM wallet found")
  if ((await getWalletChainId()) !== chainId) await switchChain(chainId, rpcUrl)
  const chain = l1ChainFor(chainId)
  const transport = custom(p)
  const publicClient = createPublicClient({ chain, transport })
  const walletClient = createWalletClient({ chain, transport })
  const addresses = await walletClient.requestAddresses()
  const account =
    (from && addresses.find((a) => a.toLowerCase() === from.toLowerCase())) ?? addresses[0]
  if (!account) throw new Error("No account connected")
  return { publicClient, walletClient, account, chain }
}

export interface L1WalletState {
  /** The account deposits send from — the app's selection, not the wallet's. */
  account: Hex | null
  /** Every account the wallet has permitted for this origin. */
  accounts: Hex[]
  chainId: number | null
  connecting: boolean
  /** True when connected but on the wrong chain for the active network. */
  wrongChain: boolean
  /** Which provider backs the connection — WC hides injected-only affordances. */
  kind: "injected" | "walletconnect"
  /** Pairing URI while a mobile connect awaits scan + approval; null otherwise. */
  wcUri: string | null
  connect: () => Promise<void>
  /** Pair a phone wallet over WalletConnect; a persisted session reconnects without a QR. */
  connectMobile: () => Promise<void>
  /** Abandon an in-flight pairing (hides the QR). */
  cancelMobile: () => void
  /** End the WalletConnect session. */
  disconnectMobile: () => Promise<void>
  /** Switch (adding the local chain if the wallet lacks it) to the expected chain. */
  switchNetwork: () => Promise<void>
  /** Pick the sending account among the permitted ones. */
  selectAccount: (account: Hex) => void
  /** Re-open the wallet's permission picker to grant more accounts. */
  switchAccount: () => Promise<void>
}

/** React state for the connected L1 wallet, tracking account/chain changes. */
export function useL1Wallet(opts?: { expectedChainId?: number; rpcUrl?: string }): L1WalletState {
  const [accounts, setAccounts] = useState<Hex[]>([])
  const [account, setAccount] = useState<Hex | null>(null)
  const [chainId, setChainId] = useState<number | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [kind, setKind] = useState<"injected" | "walletconnect">("injected")
  const [wcUri, setWcUri] = useState<string | null>(null)
  const wcCancelled = useRef(false)

  // A new permitted set keeps the current selection when still granted.
  const adopt = useCallback((list: Hex[]) => {
    setAccounts(list)
    setAccount((prev) =>
      prev && list.some((a) => a.toLowerCase() === prev.toLowerCase()) ? prev : list[0] ?? null,
    )
  }, [])

  // Session death (disconnect from either side, expiry) falls back to injected.
  const dropWcSession = useCallback(() => {
    activeProvider = null
    setKind("injected")
    adopt([])
    setChainId(null)
  }, [adopt])

  useEffect(() => {
    getConnectedAccounts().then((list) => list.length && adopt(list))
    getWalletChainId().then((c) => c != null && setChainId(c))
    // Captured once per run so cleanup unsubscribes the provider it subscribed to.
    const p = getProvider()
    if (!p?.on) return
    const onAccounts = (...a: unknown[]) => adopt(a[0] as Hex[])
    const onChain = (...a: unknown[]) => setChainId(toChainId(a[0]))
    const onDisconnect = () => dropWcSession()
    p.on("accountsChanged", onAccounts)
    p.on("chainChanged", onChain)
    if (kind === "walletconnect") p.on("disconnect", onDisconnect)
    return () => {
      p.removeListener?.("accountsChanged", onAccounts)
      p.removeListener?.("chainChanged", onChain)
      p.removeListener?.("disconnect", onDisconnect)
    }
  }, [adopt, dropWcSession, kind])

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

  const connectMobile = useCallback(async () => {
    setConnecting(true)
    wcCancelled.current = false
    try {
      const provider = await getWalletConnectProvider()
      const onUri = (uri: string) => setWcUri(uri)
      provider.on("display_uri", onUri)
      try {
        // A session persisted from an earlier visit restores at init — reuse it, no QR.
        if (!provider.session) await provider.connect()
      } finally {
        provider.removeListener("display_uri", onUri)
        setWcUri(null)
      }
      activeProvider = provider as unknown as Eip1193
      setKind("walletconnect")
      adopt(provider.accounts as Hex[])
      setChainId(provider.chainId)
    } catch (e) {
      if (!wcCancelled.current) showReportableError(e, "l1-wallet:wc-connect")
    } finally {
      setConnecting(false)
    }
  }, [adopt])

  const cancelMobile = useCallback(() => {
    wcCancelled.current = true
    setWcUri(null)
    setConnecting(false)
    // Rejects the pending connect(); the cancelled flag silences the resulting error.
    void getWalletConnectProvider()
      .then((p) => p.signer.abortPairingAttempt())
      .catch(() => {})
  }, [])

  const disconnectMobile = useCallback(async () => {
    if (kind !== "walletconnect") return
    setConnecting(true)
    try {
      await (await getWalletConnectProvider()).disconnect()
    } catch (e) {
      showReportableError(e, "l1-wallet:wc-disconnect")
    } finally {
      // Reset locally even if the relay round-trip failed — the session is unusable either way.
      dropWcSession()
      setConnecting(false)
    }
  }, [dropWcSession, kind])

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
    kind,
    wcUri,
    connect,
    connectMobile,
    cancelMobile,
    disconnectMobile,
    switchNetwork,
    selectAccount,
    switchAccount,
  }
}
