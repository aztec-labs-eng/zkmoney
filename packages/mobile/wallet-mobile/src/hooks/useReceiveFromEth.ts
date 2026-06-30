/**
 * useReceiveFromEth — owns the "Receive from an Ethereum address" flow (the new
 * Figma redesign), an ADDITIVE sibling of `useDepositFlow`. It reuses the real
 * backend wholesale (`useWalletConnect` for the one-time stealth address,
 * WalletConnect connect, and `sendDeposit`; `registerAwaitingFundsDeposit` +
 * `DepositStorage`/`DepositTrackingService` for lifecycle tracking) but drives
 * the NEW native screens in an address-first order:
 *
 *   address → (Connect) picker → (external wallet) → amount → (Confirm & Send)
 *           → detail (in-progress → completed)
 *
 * Unlike `useDepositFlow` this does NOT register a BottomSheet start handler —
 * its only entry is the Receive page's "From an Ethereum address" card, which
 * mounts `ReceiveFromEthNative` with a `visible` prop. The legacy Home deposit
 * flow is left untouched.
 *
 * No 5s undo window: "Confirm & Send" hands off to the external wallet
 * immediately (an L1 transfer can't be aborted once signed).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert, Share } from "react-native"
import * as Clipboard from "expo-clipboard"
import type { Address } from "viem"

import { useWalletConnect } from "../contexts/WalletConnectContext"
import { WALLETS, type ListedWallet } from "../wallet/wallets"
import {
  clearReceiveEthReturnPending,
  markReceiveEthReturnPending,
} from "../wallet/pendingReceiveEthReturn"
import { getL1TokenAddress, TARGET_CHAIN } from "../wallet/config"
import { buildErc20TransferUriWithoutAmount } from "../wallet/eip681"
import { NETWORK } from "../config"
import { asyncStorageAdapter } from "../platform"
import {
  DepositStorage,
  DepositTrackingService,
  registerAwaitingFundsDeposit,
  type DepositRecord,
} from "@obsidion/front-core"
import type { WalletItemData } from "../../modules/native-ui"
import { COINBASE_WALLET_ID, truncateAddress } from "../utils/deposit/depositFlowHelpers"
import { useDepositViaEip681 } from "./useDepositViaEip681"
import { Network } from "@obsidion/sdk"

export type ReceiveEthStep = "address" | "picker" | "amount" | "detail"

interface UseReceiveFromEthArgs {
  /** Display tag from the current-wallet identity source (for address generation). */
  userTag: string
  /** Whether the flow is mounted/visible — drives the open/reset lifecycle. */
  visible: boolean
  /** Close the whole flow (dismiss back to the Receive page). */
  onClose: () => void
  /** Called when a deposit reaches `done` (trigger balance refresh). */
  onDepositComplete?: () => void
}

const networkName = NETWORK === Network.SANDBOX ? "Anvil (Local)" : "Ethereum (ERC20)"

/** Trust Wallet — excluded from this picker (Figma lists a generic Wallet Connect row instead). */
const TRUST_WALLET_ID = "4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0"
/** Synthetic picker row that opens the generic WalletConnect modal (connect() with no wallet). */
const WALLETCONNECT_ROW_ID = "walletconnect"

function formatBalanceDisplay(balance: string | null): string {
  if (balance === null) return "—"
  const n = parseFloat(balance)
  if (!Number.isFinite(n)) return "—"
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`
}

function formatTodayTime(): string {
  const d = new Date()
  const hh = String(d.getHours()).padStart(2, "0")
  const mm = String(d.getMinutes()).padStart(2, "0")
  return `Today, ${hh}:${mm}`
}

export function useReceiveFromEth({
  userTag,
  visible,
  onClose,
  onDepositComplete,
}: UseReceiveFromEthArgs) {
  const walletConnect = useWalletConnect()
  const sendDepositViaEip681 = useDepositViaEip681()

  // Refs keep the latest values so the one-shot open effect (deps: [visible])
  // never reads a stale closure and never re-runs on connection changes.
  const userTagRef = useRef(userTag)
  const walletConnectRef = useRef(walletConnect)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    userTagRef.current = userTag
    walletConnectRef.current = walletConnect
    onCloseRef.current = onClose
  }, [userTag, walletConnect, onClose])

  const [step, setStep] = useState<ReceiveEthStep>("address")
  const [isGenerating, setIsGenerating] = useState(false)
  /**
   * The one-time stealth address, held LOCALLY so display + tracking survive
   * events that mutate the shared WC reducer's `depositAddress`: a `disconnect()`
   * (resets it to null) or the concurrently-mounted Home deposit flow generating
   * its own address. The send path passes this address explicitly as the recipient
   * override to `sendDeposit` / EIP-681 (never writing the reducer) so funds always go to the address shown on Screen A.
   */
  const [stealthAddress, setStealthAddress] = useState("")
  const stealthAddressRef = useRef("")
  /** Set when the user picks a non-WC wallet (Coinbase) — routes the send
   *  through the EIP-681 deeplink and supplies the amount-screen identity. */
  const [selectedExternalWallet, setSelectedExternalWallet] = useState<ListedWallet | null>(null)
  const [sentAmount, setSentAmount] = useState("")
  const [detailDate, setDetailDate] = useState("")
  const [storeRecords, setStoreRecords] = useState<DepositRecord[]>(() =>
    DepositStorage.get(asyncStorageAdapter).list(),
  )

  // Keep a snapshot of DepositStorage so the detail step can read the active
  // record's phase (in-progress → done).
  useEffect(() => {
    const store = DepositStorage.get(asyncStorageAdapter)
    let cancelled = false
    void store.load().then(() => {
      if (!cancelled) setStoreRecords(store.list())
    })
    const unsubscribe = store.onListChanged((records) => {
      if (!cancelled) setStoreRecords(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  // ── Open / reset lifecycle. Fires only on the `visible` toggle. ────────────
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    // Fresh open — drop any return-redirect armed by a previous, abandoned launch.
    clearReceiveEthReturnPending()
    void (async () => {
      const wc = walletConnectRef.current
      // Don't tear down a live deposit tx owned by the concurrently-mounted Home
      // deposit flow — both share one global WC reducer. Only drop the session /
      // reset tx state when nothing is in flight.
      const txBusy =
        wc.txStatus === "awaiting_signature" ||
        wc.txStatus === "pending" ||
        wc.txStatus === "confirmed"
      if (!txBusy) {
        try {
          // Drop any stale WC session so a leftover "connected" state doesn't
          // skip the picker (mirrors openDepositFlow).
          await wc.disconnect()
        } catch (err) {
          console.warn("[ReceiveEth] disconnect before open failed:", err)
        }
        if (cancelled) return
        wc.resetTransaction()
      }
      setSelectedExternalWallet(null)
      setSentAmount("")
      setDetailDate("")
      setStealthAddress("")
      stealthAddressRef.current = ""
      setStep("address")

      const tag = userTagRef.current
      if (!tag) {
        Alert.alert(
          "Error",
          "Tag not ready yet. Please wait for account setup to complete and try again.",
        )
        return
      }
      setIsGenerating(true)
      try {
        const deposit = await wc.generateDepositAddress(tag)
        if (cancelled) return
        setStealthAddress(deposit.address)
        stealthAddressRef.current = deposit.address
        try {
          await registerAwaitingFundsDeposit({
            stealthAddress: deposit.address,
            l1ChainId: TARGET_CHAIN.id,
            storage: DepositStorage.get(asyncStorageAdapter),
            tracker: DepositTrackingService.get(),
          })
        } catch (trackErr) {
          console.warn("[ReceiveEth] registerAwaitingFundsDeposit failed:", trackErr)
        }
      } catch (err) {
        console.error("[ReceiveEth] Failed to generate deposit address:", err)
        Alert.alert(
          "Error",
          "Failed to get deposit address. Make sure the ENS gateway is running.",
        )
      } finally {
        if (!cancelled) setIsGenerating(false)
      }
    })()
    return () => {
      cancelled = true
      // Flow dismissed/unmounted — disarm any pending return redirect so it can't
      // hijack a later, unrelated `wallet-mobile://` return (e.g. the Home flow).
      clearReceiveEthReturnPending()
    }
  }, [visible])

  // ── Auto-navigate picker → amount once the WC handshake completes. ─────────
  const prevConnectionStatus = useRef(walletConnect.connectionStatus)
  useEffect(() => {
    const wasConnected = prevConnectionStatus.current === "connected"
    prevConnectionStatus.current = walletConnect.connectionStatus
    if (
      visible &&
      step === "picker" &&
      !wasConnected &&
      walletConnect.connectionStatus === "connected" &&
      walletConnect.connectedAddress
    ) {
      setStep("amount")
    }
  }, [visible, step, walletConnect.connectionStatus, walletConnect.connectedAddress])

  // ── Trigger balance refresh once a deposit completes. ──────────────────────
  const completedRef = useRef(new Set<string>())
  useEffect(() => {
    if (!onDepositComplete) return
    for (const record of storeRecords) {
      if (record.phase === "done" && !completedRef.current.has(record.depositAddress)) {
        completedRef.current.add(record.depositAddress)
        onDepositComplete()
      }
    }
  }, [storeRecords, onDepositComplete])

  // ── Active stealth-address lifecycle record (lookup by the locally-held addr). ──
  const activeRecord = useMemo(() => {
    const addr = stealthAddress.toLowerCase()
    if (!addr) return null
    return storeRecords.find((r) => r.depositAddress.toLowerCase() === addr) ?? null
  }, [stealthAddress, storeRecords])

  // 'done' → completed (green); terminal failures ('failed'/'expired') → failed
  // (red); everything else, incl. the recoverable 'stalled', stays pending (gold
  // spinner) so a transient hiccup doesn't read as a permanent failure.
  const detailStatus: "pending" | "completed" | "failed" = !activeRecord
    ? "pending"
    : activeRecord.phase === "done"
      ? "completed"
      : activeRecord.phase === "failed" || activeRecord.phase === "expired"
        ? "failed"
        : "pending"

  // ── Share payload (EIP-681), shared by Share + (future) QR. ────────────────
  const sharePayload = useMemo(() => {
    if (!stealthAddress) return ""
    return buildErc20TransferUriWithoutAmount({
      token: getL1TokenAddress(),
      chainId: TARGET_CHAIN.id,
      to: stealthAddress as Address,
    })
  }, [stealthAddress])

  // ── Screen A handlers ──────────────────────────────────────────────────────
  const handleCopy = useCallback(async () => {
    if (!stealthAddress) return
    try {
      await Clipboard.setStringAsync(stealthAddress)
    } catch (err) {
      console.warn("[ReceiveEth] Clipboard copy failed:", err)
    }
  }, [stealthAddress])

  const handleShare = useCallback(async () => {
    if (!sharePayload) return
    try {
      await Share.share({ message: sharePayload })
    } catch (err) {
      console.warn("[ReceiveEth] Share failed:", err)
    }
  }, [sharePayload])

  const handleConnectWallet = useCallback(() => {
    setStep("picker")
  }, [])

  // ── Screen B (picker) handler ───────────────────────────────────────────────
  // Figma's picker = Rainbow / MetaMask / Coinbase + a generic "Wallet Connect"
  // row (Trust Wallet is dropped). The WC row opens the generic WalletConnect modal.
  const walletsForUI: WalletItemData[] = useMemo(() => {
    const named = WALLETS.filter((w) => w.id !== TRUST_WALLET_ID).map((w) => ({
      id: w.id,
      name: w.name,
      imageUrl: w.image_url,
      isConnected:
        walletConnect.connectionStatus === "connected" &&
        walletConnect.connectedWalletId === w.id,
      isRecent: false,
      // Coinbase's WalletConnect-CDN logo is a solid-blue placeholder square, so
      // render the bundled Figma Coinbase mark instead.
      ...(w.id === COINBASE_WALLET_ID ? { logoName: "wallet-coinbase" } : {}),
    }))
    return [
      ...named,
      {
        id: WALLETCONNECT_ROW_ID,
        name: "Wallet Connect",
        isRecent: false,
        isConnected: false,
        logoName: "wallet-walletconnect",
      },
    ]
  }, [walletConnect.connectionStatus, walletConnect.connectedWalletId])

  const handleWalletTap = useCallback(
    async (event: { nativeEvent: { id: string } }) => {
      // Generic "Wallet Connect" row — open the WC modal (no specific wallet).
      if (event.nativeEvent.id === WALLETCONNECT_ROW_ID) {
        if (walletConnect.connectionStatus === "connected") {
          await walletConnect.disconnect()
        }
        setSelectedExternalWallet(null)
        // Arm the deep-link interceptor to route the wallet's return back to the
        // Receive tab (this flow lives off the default Home tab).
        markReceiveEthReturnPending()
        walletConnect.connect()
        return
      }

      const wallet = WALLETS.find((w) => w.id === event.nativeEvent.id)
      if (!wallet) return

      // Coinbase doesn't speak WC v2 — route through the EIP-681 deeplink. No
      // handshake fires, so advance to the amount screen directly.
      if (wallet.id === COINBASE_WALLET_ID) {
        if (walletConnect.connectionStatus === "connected") {
          await walletConnect.disconnect()
        }
        setSelectedExternalWallet(wallet)
        setStep("amount")
        return
      }

      if (
        walletConnect.connectionStatus === "connected" &&
        walletConnect.connectedWalletId === wallet.id
      ) {
        // Same wallet already connected — go straight to amount.
        setSelectedExternalWallet(null)
        setStep("amount")
      } else {
        if (walletConnect.connectionStatus === "connected") {
          await walletConnect.disconnect()
        }
        setSelectedExternalWallet(null)
        // Arm the deep-link interceptor to route the wallet's return back to the
        // Receive tab (this flow lives off the default Home tab).
        markReceiveEthReturnPending()
        walletConnect.connect(wallet)
        // The auto-navigate effect advances to "amount" on connection.
      }
    },
    [walletConnect],
  )

  // ── Screen C (amount) → Confirm & Send ──────────────────────────────────────
  const handleSendMoney = useCallback(
    async (event: { nativeEvent: { amount: string } }) => {
      // Capture synchronously — the synthetic event is recycled after await.
      const amount = event.nativeEvent.amount
      const target = stealthAddressRef.current
      if (!target) {
        Alert.alert("Error", "No deposit address yet. Please reopen and try again.")
        return
      }
      try {
        // Pass OUR one-time address explicitly as the recipient. The shared WC
        // reducer's `depositAddress` can be nulled by a disconnect (the connect
        // round-trip churns it) or overwritten by the concurrent Home deposit
        // flow, so we never read it here — funds always go to the address shown
        // on Screen A. This replaces a heavyweight re-generate (a second
        // on-chain + gateway round-trip run inside the click handler) that could
        // throw before the send completed — the regression behind the Rainbow
        // "connects but send fails" report.
        if (selectedExternalWallet) {
          // EIP-681 deeplink path (Coinbase). No tx hash returns; the deposit
          // tracker polls /deposit-status by stealth address.
          await sendDepositViaEip681(amount, target as Address)
        } else {
          // The send re-foregrounds the wallet again (chain switch + signing), so
          // re-arm the interceptor to route those returns back to the Receive tab.
          markReceiveEthReturnPending()
          await walletConnect.sendDeposit(amount, target as Address)
        }
        setSentAmount(amount)
        setDetailDate(formatTodayTime())
        setStep("detail")
      } catch (err: any) {
        const message = err?.shortMessage ?? err?.message ?? "Transaction failed"
        Alert.alert("Transaction Error", message)
      }
    },
    [selectedExternalWallet, sendDepositViaEip681, walletConnect],
  )

  // ── Connected-wallet identity for the amount + confirm + detail screens. ────
  const connectedWalletName =
    selectedExternalWallet?.name ?? walletConnect.connectedWalletName ?? "Wallet"
  const connectedAddressDisplay = selectedExternalWallet
    ? "" // EIP-681 path: the user's address is unknown until they sign.
    : truncateAddress(walletConnect.connectedAddress ?? "")

  // ── Grouped props for the four native screens ───────────────────────────────
  const addressProps = {
    depositAddress: stealthAddress,
    tokenSymbol: "USDC",
    networkName,
    isGenerating,
    onCopyTap: handleCopy,
    onShareTap: handleShare,
    onConnectWalletTap: handleConnectWallet,
    onBack: () => onClose(),
  }

  const pickerProps = {
    wallets: walletsForUI,
    onWalletTap: handleWalletTap,
    onBack: () => setStep("address"),
  }

  const amountProps = {
    walletName: connectedWalletName,
    walletAddress: connectedAddressDisplay,
    balance: formatBalanceDisplay(walletConnect.balance),
    currency: "USDC",
    networkName,
    txStatus: walletConnect.txStatus,
    onSendMoney: handleSendMoney,
    onBack: () => setStep("picker"),
  }

  const detailProps = {
    status: detailStatus,
    // Prefer the gateway-confirmed on-chain amount once observed (authoritative,
    // esp. on the EIP-681 path where the user can edit the amount in their wallet);
    // fall back to the typed hint until the funding Transfer is seen.
    amount: activeRecord?.amount ? `$${activeRecord.amount}` : sentAmount ? `$${sentAmount}` : "$0",
    fromAddress: connectedAddressDisplay,
    dateText: detailDate,
    estimatedTime: "~15 minutes",
    // TODO: derive a live remaining-time from the bridge ETA; placeholder for now.
    statusRemaining: "Processing…",
    currency: "USDC",
    networkName,
    onClose: () => onClose(),
  }

  return { step, addressProps, pickerProps, amountProps, detailProps }
}
