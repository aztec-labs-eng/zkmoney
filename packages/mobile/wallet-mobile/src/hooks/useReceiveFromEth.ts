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
    void (async () => {
      const wc = walletConnectRef.current
      try {
        // Drop any stale WC session so a leftover "connected" state doesn't
        // skip the picker (mirrors openDepositFlow).
        await wc.disconnect()
      } catch (err) {
        console.warn("[ReceiveEth] disconnect before open failed:", err)
      }
      if (cancelled) return
      wc.resetTransaction()
      setSelectedExternalWallet(null)
      setSentAmount("")
      setDetailDate("")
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

  // ── Active stealth address + its lifecycle record. ─────────────────────────
  const stealthAddress = walletConnect.depositAddress?.address ?? ""

  const activeRecord = useMemo(() => {
    const addr = stealthAddress.toLowerCase()
    if (!addr) return null
    return storeRecords.find((r) => r.depositAddress.toLowerCase() === addr) ?? null
  }, [stealthAddress, storeRecords])

  const detailStatus: "pending" | "completed" =
    activeRecord?.phase === "done" ? "completed" : "pending"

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
  const walletsForUI: WalletItemData[] = useMemo(
    () =>
      WALLETS.map((w) => ({
        id: w.id,
        name: w.name,
        imageUrl: w.image_url,
        isConnected:
          walletConnect.connectionStatus === "connected" &&
          walletConnect.connectedWalletId === w.id,
        isRecent: false,
      })),
    [walletConnect.connectionStatus, walletConnect.connectedWalletId],
  )

  const handleWalletTap = useCallback(
    async (event: { nativeEvent: { id: string } }) => {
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
      try {
        if (selectedExternalWallet) {
          // EIP-681 deeplink path (Coinbase). No tx hash returns; the deposit
          // tracker polls /deposit-status by stealth address.
          await sendDepositViaEip681(amount)
        } else {
          await walletConnect.sendDeposit(amount)
        }
        setSentAmount(amount)
        setDetailDate(formatTodayTime())
        setStep("detail")
      } catch (err: any) {
        const message = err?.shortMessage ?? err?.message ?? "Transaction failed"
        Alert.alert("Transaction Error", message)
      }
    },
    [walletConnect, selectedExternalWallet, sendDepositViaEip681],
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
    amount: sentAmount ? `$${sentAmount}` : "$0",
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
