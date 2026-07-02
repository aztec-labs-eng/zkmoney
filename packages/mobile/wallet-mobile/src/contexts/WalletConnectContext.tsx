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
  type Hex,
} from "viem"

// The Reown AppKit types and modules trip Metro's type resolver in React Native/Expo
// due to their package boundary config and native code. Suppress errors with @ts-ignore;
// this is safe here because runtime resolution is guaranteed by Metro config, and
// live usage is entirely within guarded invocations.
import type { WcWallet } from "../wallet/wallets"
// All @reown imports go through appkit.ts which guarantees
// @walletconnect/react-native-compat polyfills load first.
import {
  appKit,
  ConnectionsController,
  CoreHelperUtil,
  StorageUtil,
  WcController,
  useAppKit,
  useProvider,
} from "../wallet/appkit"
import {
  getL1FactoryAddress,
  getL1PortalAddress,
  getL1TokenAddress,
  L1_RPC_URL,
  TARGET_CHAIN,
  TOKEN_DECIMALS,
} from "../wallet/config"
import { getOwnerDepositAddress } from "../platform/ownerDepositAddress"
import { asyncStorageAdapter } from "../platform"
import {
  DepositStorage,
  DepositTrackingService,
  useAccountContext,
  useAztecContext,
} from "@obsidion/front-core"
import { upsertDepositL1WalletContact } from "../platform/bridge"
import {
  stallL1PendingDepositAfterReceiptFailure,
  waitForDepositL1Receipt,
} from "@obsidion/front-core"
import { ENS_GATEWAY_URL, NETWORK } from "../config"
import { WALLETS, walletProviderSlug } from "../wallet/wallets"
import { Network } from "@obsidion/sdk"

// Lazily-instantiated singletons used by live WalletConnect deposit flows.
// Cold-start resume/revival is owned by the root bridge bootstrap so app
// notifications are observing before terminal writes can happen.
const depositStore = DepositStorage.get(asyncStorageAdapter)
const depositTracker = DepositTrackingService.get({
  store: depositStore,
  gatewayUrl: ENS_GATEWAY_URL,
  tokenDecimals: TOKEN_DECIMALS,
  onFundingWalletDetected: upsertDepositL1WalletContact,
})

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
  connectedWalletIcon: string | null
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
  connectedWalletIcon: null,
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
  | { type: "SET_CONNECTED"; address: Address; walletName?: string; walletIcon?: string }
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
        connectedWalletIcon: action.walletIcon ?? state.connectedWalletIcon,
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
   * Send a raw L1 transaction (`to` + calldata) through the connected wallet
   * and return the tx hash. Drives the same awaiting-signature/pending/failed
   * txStatus the deposit UI renders, but writes NO deposit record and hands
   * off to NO tracker — record lifecycle belongs to the calling flow. The
   * SIPA path submits self-sweeps and recoverERC20 exits through this.
   */
  sendL1Transaction: (to: Address, data: Hex, statusAmount?: string) => Promise<Hash>
  /**
   * ERC-20 `transfer(to, amount)` sugar over {@link sendL1Transaction}. The
   * SIPA deposit path sends to CCIP-resolved addresses through this.
   */
  sendErc20Transfer: (to: Address, amount: string) => Promise<Hash>
  /**
   * Flip the reducer's txStatus to `awaiting_signature`. Exposed so
   * non-WC deposit hand-off flows (EIP-681 deeplink, etc.) can drive the
   * same confirm-send UI that the WC path drives — without leaking the
   * internal `dispatch` surface.
   */
  beginAwaitingSignature: (amount: string) => void
  /**
   * Flip the reducer's txStatus to `failed`. Same rationale as
   * `beginAwaitingSignature` — gives non-WC deposit flows a minimal
   * surface to signal errors into the WC-driven UI.
   */
  markTxFailed: (error: string) => void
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
        // Pin an explicit timeout so a hung L1 RPC can't stall the (sequential)
        // owner-deposit address scan — each probe fails fast and the allocator
        // fails closed rather than leaving the deposit flow hanging.
        transport: http(L1_RPC_URL, { batch: true, timeout: 10_000 }),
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

  // Owner-path deposit-address generation needs the user's stealth keys (derived
  // from the master secret) + the gateway rollup id.
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { rollupAddress } = useAztecContext()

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
  const { appKitAddress, appKitWalletName, appKitWalletIcon } = useMemo(() => {
    if (!appKitConnected || !activeNamespace)
      return { appKitAddress: null, appKitWalletName: null, appKitWalletIcon: null }
    const connection = connections.get(activeNamespace)
    const firstAccount = connection?.accounts?.[0]
    if (!firstAccount) return { appKitAddress: null, appKitWalletName: null }
    // CAIP-10 format: "eip155:chainId:0xaddress" — grab last segment
    const parts = firstAccount.split(":")
    const raw = parts[parts.length - 1]
    return {
      appKitAddress: (raw ?? null) as Address | null,
      appKitWalletName: (connection?.wallet?.name as string) ?? null,
      appKitWalletIcon: (connection?.wallet?.icon as string) ?? null,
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
          walletIcon: appKitWalletIcon ?? undefined,
        })
      }
    } else if (!appKitConnected && state.connectionStatus === "connected") {
      dispatch({ type: "SET_DISCONNECTED" })
    }
  }, [
    appKitConnected,
    appKitAddress,
    appKitWalletName,
    appKitWalletIcon,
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
        address: getL1TokenAddress(),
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
          await appKit!.connect({ wallet })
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
      await appKit?.disconnect()
    } catch {
      // ignore — may already be disconnected
    }
    dispatch({ type: "SET_DISCONNECTED" })
  }, [])

  // ---------------------------------------------------------------------------
  // Deposit address — fetched from ENS gateway stealth address service
  // ---------------------------------------------------------------------------

  const generateDepositAddress = useCallback(
    async (tag: string): Promise<DepositAddress> => {
      const secretKey = await getSecretKey()
      if (!secretKey) throw new Error("Secret key not available")
      const l2Address = obsidionAccount?.getAddress().toString() ?? ""
      if (!l2Address) throw new Error("Account address not available")
      if (!rollupAddress) throw new Error("Rollup id not available")

      // Owner path: derive locally at the next fresh odd nonce + register with the
      // gateway. Resolves ONLY after the gateway's 2xx ack — so the address is
      // dispatched (and thereby revealable) only once it is being watched. On any
      // failure this throws and no address is set; a retry re-derives the SAME
      // unused nonce (the allocator is deterministic) and idempotently re-registers.
      const address = await getOwnerDepositAddress(tag, {
        secretKey: secretKey.toBigInt(),
        l2Address,
        rollupId: rollupAddress,
        gatewayUrl: ENS_GATEWAY_URL,
        publicClient,
        config: {
          factory: getL1FactoryAddress(),
          token: getL1TokenAddress(),
          portal: getL1PortalAddress(),
          chainId: BigInt(TARGET_CHAIN.id),
        },
        storage: asyncStorageAdapter,
      })

      const deposit: DepositAddress = { address }
      dispatch({ type: "SET_DEPOSIT_ADDRESS", deposit })
      return deposit
    },
    [getSecretKey, obsidionAccount, rollupAddress, publicClient],
  )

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
        const currentChainHex = (await walletProvider.request({ method: "eth_chainId" })) as string
        const alreadyOnTarget = currentChainHex && parseInt(currentChainHex, 16) === TARGET_CHAIN.id

        if (alreadyOnTarget) {
          console.log("[WalletConnect] Already on target chain, skipping switch")
        }

        try {
          if (!alreadyOnTarget) {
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
          }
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
                    rpcUrls: [L1_RPC_URL],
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
          to: getL1TokenAddress(),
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
            const walletProviderValue = walletProviderSlug(state.connectedWalletId)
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
                walletProvider: walletProviderValue,
              },
            )
            if (state.connectedAddress) {
              await upsertDepositL1WalletContact({
                address: state.connectedAddress,
                walletId: state.connectedWalletId,
                walletName: state.connectedWalletName,
                walletImageUrl,
                walletProvider: walletProviderValue,
                lastUsedAt: Date.now(),
              })
            }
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
    [
      walletProvider,
      state.connectedAddress,
      state.connectedWalletId,
      state.connectedWalletName,
      state.depositAddress,
    ],
  )

  /**
   * Raw L1 send through the connected wallet — the SIPA path's submission
   * channel (deposit transfers, self-sweeps, recoverERC20 exits). Same
   * chain-switch + deeplink dance as `sendDeposit` (kept self-contained:
   * `sendDeposit` retires with the legacy stealth stack), but deliberately
   * record-free — the calling flow owns its store.
   */
  const sendL1Transaction = useCallback(
    async (to: Address, data: Hex, statusAmount = ""): Promise<Hash> => {
      if (!walletProvider) throw new Error("Wallet not connected")

      dispatch({ type: "SET_TX_AWAITING_SIGNATURE", amount: statusAmount })

      try {
        // Best-effort chain nudge; the sendTransaction below carries the
        // chainId per-request regardless (see sendDeposit for the full story).
        const chainIdHex = `0x${TARGET_CHAIN.id.toString(16)}`
        const currentChainHex = (await walletProvider.request({ method: "eth_chainId" })) as string
        const alreadyOnTarget = currentChainHex && parseInt(currentChainHex, 16) === TARGET_CHAIN.id
        try {
          if (!alreadyOnTarget) {
            const switchPromise = walletProvider.request({
              method: "wallet_switchEthereumChain",
              params: [{ chainId: chainIdHex }],
            })
            const deepLinkForSwitch = await StorageUtil.getWalletConnectDeepLink()
            if (deepLinkForSwitch?.href) {
              CoreHelperUtil.openLink(deepLinkForSwitch.href)
            }
            await switchPromise
          }
        } catch (switchErr) {
          console.warn("[WalletConnect] chain switch failed (non-fatal):", switchErr)
        }

        const walletClient = createWalletClient({
          chain: TARGET_CHAIN,
          transport: custom(walletProvider),
        })
        const [account] = await walletClient.getAddresses()

        const txPromise = walletClient.sendTransaction({ account, to, data })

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
    [walletProvider],
  )

  const sendErc20Transfer = useCallback(
    async (to: Address, amount: string): Promise<Hash> => {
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
      return sendL1Transaction(
        getL1TokenAddress(),
        encodeFunctionData({
          abi: ERC20_TRANSFER_ABI,
          functionName: "transfer",
          args: [to, parseUnits(amount, TOKEN_DECIMALS)],
        }),
        amount,
      )
    },
    [sendL1Transaction],
  )

  // ---------------------------------------------------------------------------
  // Non-WC deposit hand-off hooks
  // ---------------------------------------------------------------------------

  // Thin dispatch wrappers exposed to non-WC deposit flows (EIP-681, manual)
  // so they can drive the same confirm-send UI the WC path drives without
  // reaching into the internal reducer surface.

  const beginAwaitingSignature = useCallback((amount: string) => {
    dispatch({ type: "SET_TX_AWAITING_SIGNATURE", amount })
  }, [])

  const markTxFailed = useCallback((error: string) => {
    dispatch({ type: "SET_TX_FAILED", error })
  }, [])

  // ---------------------------------------------------------------------------
  // Transaction watching
  // ---------------------------------------------------------------------------

  const watchTransaction = useCallback(
    (hash: Hash) => {
      let cancelled = false

      console.log("[WalletConnect] watchTransaction starting for", hash)
      ;(async () => {
        try {
          const receipt = await waitForDepositL1Receipt(publicClient, hash)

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
            try {
              const stalled = await stallL1PendingDepositAfterReceiptFailure({
                hash,
                error: err,
                depositStore,
                depositTracker,
              })
              if (stalled) {
                console.log(
                  "[WalletConnect] Deposit stalled after receipt polling failure:",
                  stalled.depositAddress,
                )
              }
            } catch (recoveryErr) {
              console.warn(
                "[WalletConnect] Failed to recover l1_pending deposit after receipt polling failure:",
                recoveryErr,
              )
            }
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
      sendL1Transaction,
      sendErc20Transfer,
      beginAwaitingSignature,
      markTxFailed,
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
      sendL1Transaction,
      sendErc20Transfer,
      beginAwaitingSignature,
      markTxFailed,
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
