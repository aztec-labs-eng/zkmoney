import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
} from "react"
import { useSnapshot } from "valtio"
import {
  createPublicClient,
  createWalletClient,
  custom,
  encodeFunctionData,
  formatUnits,
  http,
  parseUnits,
  type Address,
  type Hash,
} from "viem"

import type { WcWallet } from "@reown/appkit-common-react-native"
import { CoreHelperUtil, StorageUtil, WcController } from "@reown/appkit-core-react-native"

import {
  appKit,
  ConnectionsController,
  useAppKit,
  useProvider,
} from "../wallet/appkit"
import {
  MOCK_ERC20_ADDRESS,
  SEPOLIA_RPC_URL,
  TARGET_CHAIN,
  TOKEN_DECIMALS,
  TX_CONFIRMATIONS,
  TX_POLL_INTERVAL_MS,
} from "../wallet/config"
import { DepositAddressService } from "../backend/DepositAddressService"
import { ENS_GATEWAY_URL } from "../config"

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface DepositAddress {
  address: Address
}

interface WalletConnectState {
  connectionStatus: "disconnected" | "connecting" | "connected"
  connectedAddress: Address | null
  connectedWalletId: string | null
  connectedWalletName: string | null
  balance: string | null
  balanceStatus: "idle" | "loading" | "error"
  depositAddress: DepositAddress | null
  txHash: Hash | null
  txStatus: "idle" | "awaiting_signature" | "pending" | "confirmed" | "failed"
  txError: string | null
}

const initialState: WalletConnectState = {
  connectionStatus: "disconnected",
  connectedAddress: null,
  connectedWalletId: null,
  connectedWalletName: null,
  balance: null,
  balanceStatus: "idle",
  depositAddress: null,
  txHash: null,
  txStatus: "idle",
  txError: null,
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

type Action =
  | { type: "SET_CONNECTING"; walletId?: string; walletName?: string }
  | { type: "SET_CONNECTED"; address: Address; walletName?: string }
  | { type: "SET_DISCONNECTED" }
  | { type: "SET_BALANCE_LOADING" }
  | { type: "SET_BALANCE"; balance: string }
  | { type: "SET_BALANCE_ERROR" }
  | { type: "SET_DEPOSIT_ADDRESS"; deposit: DepositAddress }
  | { type: "SET_TX_AWAITING_SIGNATURE" }
  | { type: "SET_TX_PENDING"; hash: Hash }
  | { type: "SET_TX_CONFIRMED" }
  | { type: "SET_TX_FAILED"; error: string }
  | { type: "RESET_TX" }

function reducer(state: WalletConnectState, action: Action): WalletConnectState {
  switch (action.type) {
    case "SET_CONNECTING":
      return {
        ...state,
        connectionStatus: "connecting",
        connectedWalletId: action.walletId ?? state.connectedWalletId,
        connectedWalletName: action.walletName ?? state.connectedWalletName,
      }
    case "SET_CONNECTED":
      return {
        ...state,
        connectionStatus: "connected",
        connectedAddress: action.address,
        connectedWalletName: action.walletName ?? state.connectedWalletName,
      }
    case "SET_DISCONNECTED":
      return { ...initialState }
    case "SET_BALANCE_LOADING":
      return { ...state, balanceStatus: "loading" }
    case "SET_BALANCE":
      return { ...state, balance: action.balance, balanceStatus: "idle" }
    case "SET_BALANCE_ERROR":
      return { ...state, balanceStatus: "error" }
    case "SET_DEPOSIT_ADDRESS":
      return { ...state, depositAddress: action.deposit }
    case "SET_TX_AWAITING_SIGNATURE":
      return { ...state, txStatus: "awaiting_signature", txError: null }
    case "SET_TX_PENDING":
      return { ...state, txStatus: "pending", txHash: action.hash }
    case "SET_TX_CONFIRMED":
      return { ...state, txStatus: "confirmed" }
    case "SET_TX_FAILED":
      return { ...state, txStatus: "failed", txError: action.error }
    case "RESET_TX":
      return { ...state, txHash: null, txStatus: "idle", txError: null }
    default:
      return state
  }
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

interface WalletConnectContextValue extends WalletConnectState {
  connect: (wallet?: WcWallet) => void
  disconnect: () => Promise<void>
  refreshBalance: () => Promise<void>
  generateDepositAddress: (tag: string) => Promise<DepositAddress>
  sendDeposit: (amount: string) => Promise<Hash>
  watchTransaction: (hash: Hash) => () => void
  resetTransaction: () => void
}

const WalletConnectContext = createContext<WalletConnectContextValue | null>(null)

// ---------------------------------------------------------------------------
// Public client
// ---------------------------------------------------------------------------

function usePublicClient() {
  return useMemo(
    () =>
      createPublicClient({
        chain: TARGET_CHAIN,
        transport: http(SEPOLIA_RPC_URL, { batch: true }),
      }),
    [],
  )
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function WalletConnectProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState)
  const publicClient = usePublicClient()

  const { open: openModal } = useAppKit()
  const { provider: walletProvider } = useProvider()

  // Read AppKit connection state reactively via valtio snapshot
  // (matches reference app pattern — bypasses broken useAccount hook)
  const {
    isConnected: appKitConnected,
    activeNamespace,
    connections,
  } = useSnapshot(ConnectionsController.state)

  // Extract address + wallet name directly from the connection
  // (bypasses broken findEOAForNetwork chain-ID prefix matching)
  const { appKitAddress, appKitWalletName } = useMemo(() => {
    if (!appKitConnected || !activeNamespace)
      return { appKitAddress: null, appKitWalletName: null }
    const connection = connections.get(activeNamespace)
    const firstAccount = connection?.accounts?.[0]
    if (!firstAccount) return { appKitAddress: null, appKitWalletName: null }
    // CAIP-10 format: "eip155:chainId:0xaddress" — grab last segment
    const parts = firstAccount.split(":")
    const raw = parts[parts.length - 1]
    return {
      appKitAddress: (raw ?? null) as Address | null,
      appKitWalletName: (connection?.wallet?.name as string) ?? null,
    }
  }, [appKitConnected, activeNamespace, connections])

  useEffect(() => {
    console.log("[WalletConnect] snapshot state:", { appKitConnected, appKitAddress, appKitWalletName })
  }, [appKitConnected, appKitAddress, appKitWalletName])

  // Auto-sync AppKit connection state into our reducer
  useEffect(() => {
    if (appKitConnected && appKitAddress) {
      if (state.connectionStatus !== "connected" || state.connectedAddress !== appKitAddress) {
        dispatch({
          type: "SET_CONNECTED",
          address: appKitAddress,
          walletName: appKitWalletName ?? undefined,
        })
      }
    } else if (!appKitConnected && state.connectionStatus === "connected") {
      dispatch({ type: "SET_DISCONNECTED" })
    }
  }, [appKitConnected, appKitAddress, appKitWalletName, state.connectionStatus, state.connectedAddress])

  // ---------------------------------------------------------------------------
  // Balance fetching
  // ---------------------------------------------------------------------------

  const fetchBalance = useCallback(async () => {
    if (!state.connectedAddress) return
    dispatch({ type: "SET_BALANCE_LOADING" })
    try {
      const balance = await publicClient.readContract({
        address: MOCK_ERC20_ADDRESS,
        abi: [
          {
            name: "balanceOf",
            type: "function",
            inputs: [{ name: "account", type: "address" }],
            outputs: [{ name: "", type: "uint256" }],
            stateMutability: "view",
          },
        ] as const,
        functionName: "balanceOf",
        args: [state.connectedAddress],
      })
      dispatch({ type: "SET_BALANCE", balance: formatUnits(balance, TOKEN_DECIMALS) })
    } catch (err) {
      console.warn("[WalletConnect] Failed to fetch ERC20 balance:", err)
      dispatch({ type: "SET_BALANCE_ERROR" })
    }
  }, [publicClient, state.connectedAddress])

  // Auto-fetch when connected
  useEffect(() => {
    if (state.connectionStatus === "connected" && state.connectedAddress) {
      fetchBalance()
    }
  }, [state.connectionStatus, state.connectedAddress, fetchBalance])

  // ---------------------------------------------------------------------------
  // Connection
  // ---------------------------------------------------------------------------

  const connect = useCallback(
    async (wallet?: WcWallet) => {
      dispatch({ type: "SET_CONNECTING", walletId: wallet?.id, walletName: wallet?.name })

      if (wallet) {
        let unsubUri: (() => void) | undefined

        // Subscribe to WC URI to deep-link to the wallet
        if (wallet.mobile_link) {
          unsubUri = WcController.subscribeKey("wcUri", (uri: string | undefined) => {
            if (uri) {
              const { redirect } = CoreHelperUtil.formatNativeUrl(wallet.mobile_link!, uri)
              CoreHelperUtil.openLink(redirect)
              unsubUri?.()
            }
          })
        }

        try {
          console.log("[WalletConnect] Calling appKit.connect()...")
          await appKit.connect({ wallet })
          console.log("[WalletConnect] appKit.connect() resolved successfully")

          // Persist the wallet deep-link for later use (chain switch, signing)
          if (wallet.mobile_link) {
            StorageUtil.setWalletConnectDeepLink({
              href: wallet.mobile_link,
              name: wallet.name ?? "",
            })
          }
        } catch (err: any) {
          console.log("[WalletConnect] appKit.connect() error:", err?.message)
          // Suppress stale WC session topic errors (non-fatal)
          if (err?.message?.includes("No matching key")) {
            console.warn("[WalletConnect] Stale session topic — ignoring:", err.message)
          } else {
            unsubUri?.()
            throw err
          }
        }
      } else {
        openModal()
      }
    },
    [openModal],
  )

  const disconnect = useCallback(async () => {
    try {
      await appKit.disconnect()
    } catch {
      // ignore — may already be disconnected
    }
    dispatch({ type: "SET_DISCONNECTED" })
  }, [])

  // ---------------------------------------------------------------------------
  // Deposit address — fetched from ENS gateway stealth address service
  // ---------------------------------------------------------------------------

  const generateDepositAddress = useCallback(async (tag: string): Promise<DepositAddress> => {
    const service = new DepositAddressService(ENS_GATEWAY_URL)
    const address = await service.getDepositAddress(tag)
    const deposit: DepositAddress = { address }
    dispatch({ type: "SET_DEPOSIT_ADDRESS", deposit })
    return deposit
  }, [])

  // ---------------------------------------------------------------------------
  // Send deposit
  // ---------------------------------------------------------------------------

  const sendDeposit = useCallback(
    async (amount: string): Promise<Hash> => {
      if (!walletProvider) throw new Error("Wallet not connected")
      if (!state.depositAddress) throw new Error("No deposit address generated")

      dispatch({ type: "SET_TX_AWAITING_SIGNATURE" })

      try {
        // Ensure the wallet is on the target chain before sending
        const chainIdHex = `0x${TARGET_CHAIN.id.toString(16)}`
        try {
          const switchPromise = walletProvider.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: chainIdHex }],
          })

          // Open wallet AFTER the request is queued in the WC relay
          const deepLinkForSwitch = await StorageUtil.getWalletConnectDeepLink()
          if (deepLinkForSwitch?.href) {
            CoreHelperUtil.openLink(deepLinkForSwitch.href)
          }

          await switchPromise
        } catch (switchErr: any) {
          // 4902 = chain not added — try adding it first
          if (switchErr?.code === 4902) {
            await walletProvider.request({
              method: "wallet_addEthereumChain",
              params: [
                {
                  chainId: chainIdHex,
                  chainName: TARGET_CHAIN.name,
                  rpcUrls: [SEPOLIA_RPC_URL],
                  nativeCurrency: TARGET_CHAIN.nativeCurrency,
                  blockExplorerUrls: TARGET_CHAIN.blockExplorers
                    ? [TARGET_CHAIN.blockExplorers.default.url]
                    : [],
                },
              ],
            })
          } else {
            throw switchErr
          }
        }

        const walletClient = createWalletClient({
          chain: TARGET_CHAIN,
          transport: custom(walletProvider),
        })

        const [account] = await walletClient.getAddresses()

        // ERC20 transfer() to the stealth deposit address
        const ERC20_TRANSFER_ABI = [
          {
            name: "transfer",
            type: "function",
            inputs: [
              { name: "to", type: "address" },
              { name: "amount", type: "uint256" },
            ],
            outputs: [{ name: "", type: "bool" }],
            stateMutability: "nonpayable",
          },
        ] as const

        const txPromise = walletClient.sendTransaction({
          account,
          to: MOCK_ERC20_ADDRESS,
          data: encodeFunctionData({
            abi: ERC20_TRANSFER_ABI,
            functionName: "transfer",
            args: [state.depositAddress.address, parseUnits(amount, TOKEN_DECIMALS)],
          }),
        })

        // Open wallet AFTER the request is queued in the WC relay
        const deepLink = await StorageUtil.getWalletConnectDeepLink()
        if (deepLink?.href) {
          CoreHelperUtil.openLink(deepLink.href)
        }

        const hash = await txPromise

        dispatch({ type: "SET_TX_PENDING", hash })
        return hash
      } catch (err: any) {
        const message = err?.message ?? "Transaction failed"
        dispatch({ type: "SET_TX_FAILED", error: message })
        throw err
      }
    },
    [walletProvider, state.depositAddress],
  )

  // ---------------------------------------------------------------------------
  // Transaction watching
  // ---------------------------------------------------------------------------

  const watchTransaction = useCallback(
    (hash: Hash) => {
      let cancelled = false

      ;(async () => {
        try {
          const receipt = await publicClient.waitForTransactionReceipt({
            hash,
            confirmations: TX_CONFIRMATIONS,
            pollingInterval: TX_POLL_INTERVAL_MS,
          })

          if (!cancelled) {
            if (receipt.status === "success") {
              dispatch({ type: "SET_TX_CONFIRMED" })
            } else {
              dispatch({ type: "SET_TX_FAILED", error: "Transaction reverted" })
            }
            fetchBalance()
          }
        } catch (err: any) {
          if (!cancelled) {
            dispatch({ type: "SET_TX_FAILED", error: err?.message ?? "Polling failed" })
            fetchBalance()
          }
        }
      })()

      return () => {
        cancelled = true
      }
    },
    [publicClient, fetchBalance],
  )

  const resetTransaction = useCallback(() => {
    dispatch({ type: "RESET_TX" })
  }, [])

  // ---------------------------------------------------------------------------
  // Value
  // ---------------------------------------------------------------------------

  const value = useMemo<WalletConnectContextValue>(
    () => ({
      ...state,
      connect,
      disconnect,
      refreshBalance: fetchBalance,
      generateDepositAddress,
      sendDeposit,
      watchTransaction,
      resetTransaction,
    }),
    [
      state,
      connect,
      disconnect,
      fetchBalance,
      generateDepositAddress,
      sendDeposit,
      watchTransaction,
      resetTransaction,
    ],
  )

  return <WalletConnectContext.Provider value={value}>{children}</WalletConnectContext.Provider>
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useWalletConnect() {
  const ctx = useContext(WalletConnectContext)
  if (!ctx) throw new Error("useWalletConnect must be used within WalletConnectProvider")
  return ctx
}
