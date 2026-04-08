import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
} from "react"
import { Linking } from "react-native"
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

import { appKit, ConnectionsController, useAppKit, useProvider } from "../wallet/appkit"
import {
  MOCK_ERC20_ADDRESS,
  SEPOLIA_RPC_URL,
  TARGET_CHAIN,
  TOKEN_DECIMALS,
  TX_CONFIRMATIONS,
  TX_POLL_INTERVAL_MS,
} from "../wallet/config"
import { DepositAddressService } from "../backend/DepositAddressService"
import { asyncStorageAdapter, DepositStore, DepositTrackingService } from "../backend"
import { ENS_GATEWAY_URL } from "../config"
import { WALLETS } from "../wallet/wallets"
import { buildErc20TransferUri } from "../wallet/eip681"

// Lazily-instantiated singletons. We initialize them at import time so the
// store/tracker exist before WalletConnectProvider mounts — that way the
// activity tab can read existing deposits even if the user hasn't opened
// the deposit flow yet this session.
const depositStore = DepositStore.get(asyncStorageAdapter)
const depositTracker = DepositTrackingService.get(depositStore, ENS_GATEWAY_URL)
// Resume polling for any non-terminal deposits left over from a previous
// app session (e.g. user killed the app while a sweep was in flight).
void depositTracker.resumeAll()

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
  /** Decimal amount the user is currently depositing — needed to record the deposit after L1 confirms. */
  pendingDepositAmount: string | null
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
  pendingDepositAmount: null,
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
  | { type: "SET_TX_AWAITING_SIGNATURE"; amount: string }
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
      return {
        ...state,
        txStatus: "awaiting_signature",
        txError: null,
        pendingDepositAmount: action.amount,
      }
    case "SET_TX_PENDING":
      return { ...state, txStatus: "pending", txHash: action.hash }
    case "SET_TX_CONFIRMED":
      return { ...state, txStatus: "confirmed" }
    case "SET_TX_FAILED":
      return { ...state, txStatus: "failed", txError: action.error }
    case "RESET_TX":
      return {
        ...state,
        txHash: null,
        txStatus: "idle",
        txError: null,
        pendingDepositAmount: null,
      }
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
  /**
   * Hand the deposit off to a wallet via an EIP-681 deeplink. Used for
   * wallets that don't speak WalletConnect v2 (notably Coinbase Wallet,
   * which uses MWP and requires a Universal Link callback we don't have).
   * No tx hash comes back — the deposit is tracked address-side via the
   * gateway's SweepPoller as soon as funds land at the stealth address.
   */
  sendDepositViaEip681: (amount: string) => Promise<void>
  /**
   * Start tracking a manually-funded stealth address. Writes an
   * `awaiting_funds` DepositRecord and kicks the gateway poller. The record
   * stays hidden from the WalletHistory / Activity UIs until the gateway
   * sees the on-chain Transfer and reports `fundingTxHash`, at which point
   * the tracker promotes it to `detecting` and the row appears.
   *
   * Used by the manual-transfer flow (user shares the QR / address with an
   * external wallet, no WC session, no EIP-681 deeplink). Caller passes the
   * stealth address explicitly to avoid the React-closure race where the
   * reducer state hasn't propagated yet (this is called immediately after
   * `generateDepositAddress` in the same async function). Idempotent.
   */
  trackManualDeposit: (stealthAddress: Address) => Promise<void>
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
    if (!appKitConnected || !activeNamespace) return { appKitAddress: null, appKitWalletName: null }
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
    console.log("[WalletConnect] snapshot state:", {
      appKitConnected,
      appKitAddress,
      appKitWalletName,
    })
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
  }, [
    appKitConnected,
    appKitAddress,
    appKitWalletName,
    state.connectionStatus,
    state.connectedAddress,
  ])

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

      dispatch({ type: "SET_TX_AWAITING_SIGNATURE", amount })

      try {
        // Best-effort: nudge the wallet's UI onto the target chain. We don't
        // depend on this succeeding — viem's `sendTransaction` below passes
        // `chain: TARGET_CHAIN`, so the chainId is included in every request
        // and the wallet routes to Sepolia regardless of which chain it's
        // currently displaying. Some wallets (notably Rainbow over WC v2)
        // reject `wallet_switchEthereumChain` even when the chain is in the
        // approved session — swallowing the error here lets the deposit
        // proceed. If the wallet really can't sign on Sepolia, the eventual
        // `sendTransaction` call will surface a clear error.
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
            try {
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
            } catch (addErr) {
              console.warn("[WalletConnect] wallet_addEthereumChain failed (non-fatal):", addErr)
            }
          } else {
            // Method not supported / not approved / user rejected — log and
            // proceed. The transaction itself will use viem's per-request
            // chainId.
            console.warn(
              "[WalletConnect] wallet_switchEthereumChain failed (non-fatal):",
              switchErr,
            )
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

        // Persist an l1_pending record immediately so the deposit shows up in
        // the Activity tab even if the user closes the WalletHistory screen
        // before the receipt confirms. The bridge tracker will upgrade the
        // phase as the deposit progresses.
        if (state.depositAddress) {
          console.log("[WalletConnect] Persisting l1_pending deposit record:", {
            depositAddress: state.depositAddress.address,
            l1TxHash: hash,
            amount,
          })
          try {
            const walletImageUrl = state.connectedWalletId
              ? WALLETS.find((w) => w.id === state.connectedWalletId)?.image_url
              : undefined
            await depositStore.upsert(
              state.depositAddress.address,
              { phase: "l1_pending" },
              {
                l1TxHash: hash,
                l1ChainId: TARGET_CHAIN.id,
                amount,
                tokenSymbol: "USDC",
                startTime: Date.now(),
                walletName: state.connectedWalletName ?? undefined,
                // Default to "unknown" rather than undefined so the deposit
                // groups deterministically (DepositRecord.walletAddress is a
                // required string and groupDeposits keys on it).
                walletAddress: state.connectedAddress ?? "unknown",
                walletImageUrl,
              },
            )
          } catch (err) {
            console.warn("[WalletConnect] Failed to persist l1_pending record:", err)
          }
        }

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
  // EIP-681 deeplink path (Coinbase Wallet etc.)
  // ---------------------------------------------------------------------------

  /**
   * Hand the deposit off to a wallet via an EIP-681 `ethereum:` URL. iOS
   * routes the URL to whichever wallet has registered the scheme — Coinbase
   * Wallet, MetaMask, Rainbow, Trust, etc. — and the wallet opens pre-filled
   * with the ERC-20 transfer to our stealth address.
   *
   * There is NO callback to the dapp. The user signs in the wallet, the
   * wallet broadcasts via its own RPC, and the user manually returns to our
   * app. We learn that funds arrived purely by polling the gateway's
   * `/deposit-status/:addr` endpoint, which is driven by the gateway's
   * SweepPoller monitoring the stealth address balance on-chain.
   *
   * Because there's no L1 tx hash to wait on, we skip the `l1_pending`
   * phase entirely and write the DepositRecord directly at `detecting`.
   * `DepositTrackingService.resumeAll()` then picks it up across restarts.
   */
  const sendDepositViaEip681 = useCallback(
    async (amount: string): Promise<void> => {
      if (!state.depositAddress) throw new Error("No deposit address generated")

      const stealthAddress = state.depositAddress.address

      // Build the EIP-681 URI targeting our stealth address.
      const uri = buildErc20TransferUri({
        token: MOCK_ERC20_ADDRESS,
        chainId: TARGET_CHAIN.id,
        to: stealthAddress,
        amount,
        decimals: TOKEN_DECIMALS,
      })
      console.log("[WalletConnect] EIP-681 URI:", uri)

      // We never get a tx hash from the EIP-681 path, so synthesise an
      // obvious placeholder. The tracker stores it but never queries the
      // gateway by hash.
      const placeholderHash =
        "0x0000000000000000000000000000000000000000000000000000000000000000" as Hash
      const walletImageUrl = WALLETS.find((w) => w.id === state.connectedWalletId)?.image_url

      // Persist the deposit record at phase "awaiting_funds" — a hidden
      // state that's filtered out of the WalletHistory and Activity UIs.
      // The DepositTrackingService will poll the gateway and promote the
      // record to "detecting" once the gateway captures the funding
      // Transfer event (proving the user signed in Coinbase). If the user
      // rejects in Coinbase, no funds arrive, the gateway never reports
      // fundingTxHash, and the record stays invisible — no zombie row.
      //
      // amount and walletAddress are intentionally empty here. They get
      // overwritten by the gateway-reported fundingAmount / fundingFromAddress
      // on the first successful poll, since the user can change the amount
      // inside Coinbase (the EIP-681 uint256 hint isn't binding) and we
      // don't know the actual L1 sender address until on-chain detection.
      await depositStore.upsert(
        stealthAddress,
        { phase: "awaiting_funds" },
        {
          l1TxHash: placeholderHash,
          l1ChainId: TARGET_CHAIN.id,
          amount: "",
          tokenSymbol: "USDC",
          startTime: Date.now(),
          walletName: state.connectedWalletName ?? "Coinbase",
          walletAddress: "",
          walletImageUrl,
        },
      )

      // Kick the tracker so the next foreground tick (and every subsequent
      // poll) hits /deposit-status and surfaces phase changes in the UI.
      void depositTracker.track(stealthAddress, {
        l1TxHash: placeholderHash,
        l1ChainId: TARGET_CHAIN.id,
        amount,
        tokenSymbol: "USDC",
      })

      // Optimistic UI flag — we're handing off to the wallet now.
      dispatch({ type: "SET_TX_AWAITING_SIGNATURE", amount })

      // Hand off to the wallet via the system URL handler. iOS will route
      // this to whichever wallet claims `ethereum:`.
      const canOpen = await Linking.canOpenURL(uri)
      if (!canOpen) {
        dispatch({
          type: "SET_TX_FAILED",
          error: "No wallet installed that can open ethereum: URLs",
        })
        throw new Error("No EIP-681 handler installed")
      }
      await Linking.openURL(uri)

      // We don't await the user's signature — there's no callback. The
      // deposit tracker will reflect the eventual result via DepositStore
      // subscriptions once the gateway sees funds arrive.
    },
    [
      state.depositAddress,
      state.connectedWalletId,
      state.connectedWalletName,
      state.connectedAddress,
    ],
  )

  /**
   * Manual-transfer path: user generated a stealth address via the manual
   * flow and is going to fund it from any external wallet (CEX withdrawal,
   * hardware wallet, friend, browser extension). Same on-chain detection
   * pipeline as EIP-681 — write an `awaiting_funds` record (hidden from UI),
   * kick the tracker, let the gateway's SweepPoller observe the funding
   * Transfer event and promote the record to `detecting`.
   */
  const trackManualDeposit = useCallback(
    async (stealthAddress: Address): Promise<void> => {
      const placeholderHash =
        "0x0000000000000000000000000000000000000000000000000000000000000000" as Hash

      await depositStore.upsert(
        stealthAddress,
        { phase: "awaiting_funds" },
        {
          l1TxHash: placeholderHash,
          l1ChainId: TARGET_CHAIN.id,
          amount: "",
          tokenSymbol: "USDC",
          startTime: Date.now(),
          // No wallet identity — manual transfers can come from anywhere.
          // Gateway will fill in walletAddress from fundingFromAddress on
          // the first poll that observes the Transfer.
          walletName: "External Wallet",
          walletAddress: "",
        },
      )

      void depositTracker.track(stealthAddress, {
        l1TxHash: placeholderHash,
        l1ChainId: TARGET_CHAIN.id,
        amount: "",
        tokenSymbol: "USDC",
      })

      console.log("[WalletConnect] trackManualDeposit started for", stealthAddress)
    },
    [],
  )

  // ---------------------------------------------------------------------------
  // Transaction watching
  // ---------------------------------------------------------------------------

  const watchTransaction = useCallback(
    (hash: Hash) => {
      let cancelled = false

      console.log("[WalletConnect] watchTransaction starting for", hash)
      ;(async () => {
        try {
          const receipt = await publicClient.waitForTransactionReceipt({
            hash,
            confirmations: TX_CONFIRMATIONS,
            pollingInterval: TX_POLL_INTERVAL_MS,
          })

          if (cancelled) return

          if (receipt.status !== "success") {
            console.warn("[WalletConnect] L1 tx reverted:", hash)
            dispatch({ type: "SET_TX_FAILED", error: "Transaction reverted" })
            fetchBalance()
            return
          }

          console.log("[WalletConnect] L1 tx confirmed:", hash)
          dispatch({ type: "SET_TX_CONFIRMED" })
          fetchBalance()

          // Look up the deposit record by L1 hash. This is more robust than
          // capturing state.depositAddress/pendingDepositAmount at watch start
          // — those get cleared on RESET_TX or if the user starts a new
          // deposit flow before the receipt confirms.
          await depositStore.load()
          const record = depositStore
            .list()
            .find((r) => r.l1TxHash.toLowerCase() === hash.toLowerCase())

          if (!record) {
            console.warn(
              "[WalletConnect] No DepositRecord found for L1 hash, cannot start tracker:",
              hash,
            )
            return
          }

          console.log("[WalletConnect] Handing off to depositTracker:", record.depositAddress)
          void depositTracker.track(record.depositAddress, {
            l1TxHash: record.l1TxHash,
            l1ChainId: record.l1ChainId,
            amount: record.amount,
            tokenSymbol: record.tokenSymbol,
          })
        } catch (err: any) {
          if (!cancelled) {
            console.warn("[WalletConnect] Receipt polling failed:", err)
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

  // Auto-watch the L1 receipt whenever there's a pending tx hash. This runs at
  // the context level (not bound to any screen) so the watcher survives the
  // user closing the WalletHistory dialog mid-deposit.
  useEffect(() => {
    if (state.txStatus !== "pending" || !state.txHash) return
    console.log("[WalletConnect] Starting receipt watcher for", state.txHash)
    const cleanup = watchTransaction(state.txHash)
    return cleanup
  }, [state.txStatus, state.txHash, watchTransaction])

  // On context mount, find any persisted l1_pending deposits and start
  // watching their L1 receipts. This handles the case where the user closed
  // the dialog (or killed the app) before the L1 confirmation arrived. Once
  // the receipt confirms, watchTransaction calls depositTracker.track() which
  // bumps the phase to "detecting" and starts gateway polling.
  useEffect(() => {
    let cleanups: Array<() => void> = []
    let cancelled = false
    void (async () => {
      await depositStore.load()
      if (cancelled) return
      const l1Pending = depositStore.list().filter((r) => r.phase === "l1_pending")
      if (l1Pending.length === 0) return
      console.log(
        `[WalletConnect] Resuming L1 receipt watch for ${l1Pending.length} l1_pending deposit(s)`,
      )
      for (const record of l1Pending) {
        cleanups.push(watchTransaction(record.l1TxHash))
      }
    })()
    return () => {
      cancelled = true
      for (const cleanup of cleanups) cleanup()
    }
  }, [watchTransaction])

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
      sendDepositViaEip681,
      trackManualDeposit,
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
      sendDepositViaEip681,
      trackManualDeposit,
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
