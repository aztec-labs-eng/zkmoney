/**
 * useReceiveFromEth — owns the "Receive from Ethereum" flow, an
 * ADDITIVE sibling of `useSIPADepositFlow`. It drives the NEW native screens in
 * an address-first order:
 *
 *   address → (Connect) picker → (external wallet) → amount → (Confirm & Send)
 *           → detail (in-progress → completed)
 *
 * The deposit address is a fresh single-use SIPA address, CCIP-resolved against
 * the oxide Registry (`resolveSipaAddress`) — the same primitive the Home
 * deposit flow uses. Sends go through the connected wallet
 * (`sendErc20Transfer`) or an EIP-681 deeplink (Coinbase); the record lives in
 * the shared `SIPADepositStore`, and the always-mounted Home `useSIPADepositFlow`
 * runs the discovery→claim sync loop that advances it to `claimed`. This hook
 * therefore owns resolve + send + progress display, but not the sync loop.
 *
 * Unlike the Home flow this registers no BottomSheet start handler — its only
 * entry is the Receive page's "From an Ethereum address" card, which mounts
 * `ReceiveFromEthNative` with a `visible` prop.
 */

import { quotedDepositFee, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Linking, Share } from "react-native"
import * as Clipboard from "expo-clipboard"
import { ccipRequest, createPublicClient, formatUnits, http, type Address, type Hex } from "viem"

import { useWalletConnect } from "../contexts/WalletConnectContext"
import {
  useAccountContext,
  depositSipaImplementation,
  SIPADepositStore,
  depositAmounts,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import {
  WALLETS,
  walletProviderSlug,
  COINBASE_WALLET_ID,
  truncateAddress,
  type ListedWallet,
} from "../wallet/wallets"
import {
  clearReceiveEthReturnPending,
  markReceiveEthReturnPending,
} from "../wallet/pendingReceiveEthReturn"
import { TARGET_CHAIN, TOKEN_DECIMALS } from "../wallet/config"
import { depositFeeProps } from "./depositFeeProps"
import { buildErc20TransferUri, buildErc20TransferUriWithoutAmount } from "../wallet/eip681"
import { L1_RPC_URL, NETWORK, toDeviceUrl } from "../config"
import { showErrorModal } from "../errors/errorModal"
import { depositResolveErrorCopy } from "../onboarding/registrationPendingCopy"
import { asyncStorageAdapter } from "../platform"
import { loadOxideManifestTuple } from "../platform/oxide/loadOxideManifestTuple"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { Network, readDepositFee, readFpcFundingCut, resolveSipaAddress } from "@obsidion/sdk"
import type { WalletItemData } from "../../modules/native-ui"
import { logger } from "@/utils/logger"

export type ReceiveEthStep = "address" | "picker" | "amount" | "detail"

interface UseReceiveFromEthArgs {
  /** Display tag from the current-wallet identity source (for address resolution). */
  userTag: string
  /** Whether the flow is mounted/visible — drives the open/reset lifecycle. */
  visible: boolean
  /** Close the whole flow (dismiss back to the Receive page). */
  onClose: () => void
  /** Called when a deposit reaches `claimed` (trigger balance refresh). */
  onDepositComplete?: () => void
}

/** Hard deadline on the CCIP resolve (the resolver proves per resolution). */
const RESOLVE_TIMEOUT_MS = 60_000

const networkName = NETWORK === Network.SANDBOX ? "Anvil (Local)" : "Ethereum"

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
  const { obsidionAccount } = useAccountContext()

  const publicClient = useMemo(
    () =>
      createPublicClient({
        chain: TARGET_CHAIN,
        transport: http(L1_RPC_URL, { batch: true, timeout: 10_000 }),
        // Sandbox only: the CCIP resolver gateway URL from the on-chain OffchainLookup revert is
        // localhost (the dev Mac) — rewrite to the LAN IP on a physical device, same as
        // useSIPADepositFlow's client.
        ...(NETWORK === Network.SANDBOX
          ? {
              ccipRead: {
                request: (params) => ccipRequest({ ...params, urls: params.urls.map(toDeviceUrl) }),
              },
            }
          : {}),
      }),
    [],
  )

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
   * The fresh single-use SIPA address, held LOCALLY so display + tracking
   * survive events that mutate the shared WC reducer: a `disconnect()` (nulls
   * the connection) or the concurrently-mounted Home deposit flow resolving its
   * own address. The send path passes this address explicitly as the recipient
   * so funds always go to the address shown on Screen A.
   */
  const [sipaAddress, setSipaAddress] = useState<Address | null>(null)
  const sipaAddressRef = useRef<Address | null>(null)
  // Bumped by the regenerate button so the pre-warm effect re-fires even when
  // the address is already null (initial resolve failed).
  const [resolveRetryTick, setResolveRetryTick] = useState(0)
  // Bumped on each open and when a send commits its target. A resolve captures
  // the epoch at start and skips its state side effects if it changed while in
  // flight (CCIP resolves take tens of seconds), so a slow/late/timed-out resolve
  // can never overwrite the address currently shown or funded.
  const openEpochRef = useRef(0)
  const [tuple, setTuple] = useState<OxideEnvTuple | null>(null)
  const [depositFeeFloor, setDepositFeeFloor] = useState<bigint | null>(null)
  const [fpcFundingCut, setFpcFundingCut] = useState<bigint | null>(null)
  // Mirrors of the two fee halves for stamping them onto the record at each
  // gross-`amount` write, without taking them as callback deps (they resolve late).
  const depositFeeFloorRef = useRef<bigint | null>(null)
  const fpcFundingCutRef = useRef<bigint | null>(null)
  /** Set when the user picks a non-WC wallet (Coinbase) — routes the send
   *  through the EIP-681 deeplink and supplies the amount-screen identity. */
  const [selectedExternalWallet, setSelectedExternalWallet] = useState<ListedWallet | null>(null)
  const [sentAmount, setSentAmount] = useState("")
  const [detailDate, setDetailDate] = useState("")
  const [sipaRecords, setSipaRecords] = useState<SIPADepositRecord[]>(() =>
    SIPADepositStore.get(asyncStorageAdapter).list(),
  )

  // Keep a snapshot of the shared SIPADepositStore so the detail step can read
  // the active record's phase (resolved → … → claimed). The Home flow's sync
  // loop is what advances it; here we only observe.
  useEffect(() => {
    const store = SIPADepositStore.get(asyncStorageAdapter)
    let cancelled = false
    void store.load().then(() => {
      if (!cancelled) setSipaRecords(store.list())
    })
    const unsubscribe = store.onListChanged((records) => {
      if (!cancelled) setSipaRecords(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  // ── Env tuple + fee floor (needed to resolve the SIPA address + guard sends). ──
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    void (async () => {
      try {
        const resolved = await loadOxideManifestTuple()
        if (cancelled) return
        setTuple(resolved)
        if (resolved.sipaFactory && resolved.pool && resolved.token) {
          const implementation = await depositSipaImplementation(
            publicClient as never,
            resolved.sipaFactory as Address,
            resolved.pool as Address,
          )
          const [fee, cut] = await Promise.all([
            readDepositFee(publicClient as never, implementation),
            readFpcFundingCut(publicClient as never, resolved.portal as Address),
          ])
          if (!cancelled) {
            setDepositFeeFloor(fee)
            depositFeeFloorRef.current = fee
            setFpcFundingCut(cut)
            fpcFundingCutRef.current = cut
          }
        }
      } catch (err) {
        logger.warn("[ReceiveEth] env tuple resolution failed:", err)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [visible, publicClient])

  /** The whole cost of depositing, for display and the send gate. Null until both reads land. */
  const quotedFee =
    depositFeeFloor != null && fpcFundingCut != null
      ? quotedDepositFee(depositFeeFloor, fpcFundingCut)
      : null

  // Fee patch stamped onto the record wherever the gross `amount` is written: the whole fee, with
  // the portal's cut alongside. Omitted, not cleared, while either read is still pending.
  const depositFeePatch = (): { fee?: string; fpcFundingCut?: string } => {
    const sweepFee = depositFeeFloorRef.current
    const cut = fpcFundingCutRef.current
    return sweepFee != null && cut != null
      ? { fee: quotedDepositFee(sweepFee, cut).toString(), fpcFundingCut: cut.toString() }
      : {}
  }

  // ── Sender-wallet display identity, stamped onto the record so the feed can
  // thread the deposit under the funding wallet. Evaluated at send time. ──────
  const senderWalletIdentity = useCallback(() => {
    const walletImageUrl = walletConnect.connectedWalletId
      ? WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url
      : selectedExternalWallet?.image_url
    return {
      walletName: selectedExternalWallet?.name ?? walletConnect.connectedWalletName ?? undefined,
      walletAddress: walletConnect.connectedAddress ?? undefined,
      walletProvider:
        walletProviderSlug(
          selectedExternalWallet?.id ?? walletConnect.connectedWalletId ?? undefined,
        ) ?? undefined,
      walletImageUrl,
    }
  }, [walletConnect, selectedExternalWallet])

  // ── Resolve a fresh single-use SIPA address for this deposit. ───────────────
  const resolveFreshAddress = useCallback(async (): Promise<Address> => {
    const epoch = openEpochRef.current
    const tag = userTagRef.current
    if (!tag) throw new Error("Tag not ready yet")
    if (!tuple?.sipaResolver || !tuple.ensDomain) throw new Error("oxide manifest not resolved yet")

    const name = `${tag}.${tuple.ensDomain}`
    const address = await resolveSipaAddress(
      publicClient as never,
      tuple.sipaResolver as Address,
      name,
    )
    // A reopen/reset or a committed send bumped the epoch while this resolve was
    // in flight — it lost the race, so skip its side effects rather than clobber
    // the address now shown/funded. Still return the address for the caller.
    if (openEpochRef.current !== epoch) return address
    setSipaAddress(address)
    sipaAddressRef.current = address

    // Record the self-initiated deposit at `resolved` (hidden from threads until
    // something observable happens); discovery fills in the note fields later.
    const store = SIPADepositStore.get(asyncStorageAdapter)
    await store.upsert(
      address,
      { phase: "resolved" },
      {
        recipientL2Address: obsidionAccount?.getAddress().toString() ?? "",
        messageSecret: "",
        recipientHash: "",
        recoveryAddress: "",
        l1ChainId: TARGET_CHAIN.id,
        amount: "0",
        tokenSymbol: WALLET_TOKEN_SYMBOL,
        startTime: Date.now(),
        resolvedName: name,
        tokenAddress: tuple.token as Address | undefined,
        ...senderWalletIdentity(),
      },
    )
    return address
  }, [tuple, publicClient, obsidionAccount, senderWalletIdentity])

  // Deduplicated resolve with a hard deadline. The CCIP resolve is SLOW (the
  // resolver proves per resolution, tens of seconds), so concurrent callers
  // must share one resolution — racing two would fork the flow across two
  // addresses — and a hung fetch must surface as an error, not wedge the flow.
  const resolveInFlightRef = useRef<Promise<Address> | null>(null)
  const ensureResolvedAddress = useCallback((): Promise<Address> => {
    if (resolveInFlightRef.current) return resolveInFlightRef.current
    const deadline = new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("Deposit address resolution timed out")),
        RESOLVE_TIMEOUT_MS,
      ),
    )
    const attempt = Promise.race([resolveFreshAddress(), deadline]).finally(() => {
      resolveInFlightRef.current = null
    })
    resolveInFlightRef.current = attempt
    return attempt
  }, [resolveFreshAddress])

  // ── Open / reset lifecycle. Fires only on the `visible` toggle. ─────────────
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    // Fresh open — drop any return-redirect armed by a previous, abandoned launch.
    clearReceiveEthReturnPending()
    // Synchronous reset in the effect BODY: this effect runs before the pre-warm
    // effect on the same commit, so nulling resolveInFlightRef and bumping the
    // epoch here means the resolve the pre-warm kicks off installs its dedup ref
    // AFTER this reset and isn't clobbered, and any resolve still in flight from a
    // previous open is invalidated by the epoch bump.
    openEpochRef.current += 1
    setSelectedExternalWallet(null)
    setSentAmount("")
    setDetailDate("")
    setSipaAddress(null)
    sipaAddressRef.current = null
    resolveInFlightRef.current = null
    setStep("address")
    // Only the WC teardown is async. Don't tear down a live deposit tx owned by
    // the concurrently-mounted Home deposit flow — both share one global WC
    // reducer — so skip when a tx is in flight.
    void (async () => {
      const wc = walletConnectRef.current
      const txBusy =
        wc.txStatus === "awaiting_signature" ||
        wc.txStatus === "pending" ||
        wc.txStatus === "confirmed"
      if (txBusy || cancelled) return
      try {
        await wc.disconnect()
      } catch (err) {
        logger.warn("[ReceiveEth] disconnect before open failed:", err)
      }
      if (cancelled) return
      wc.resetTransaction()
    })()
    return () => {
      cancelled = true
      // Flow dismissed/unmounted — disarm any pending return redirect so it can't
      // hijack a later, unrelated `zkmoney://` return (e.g. the Home flow).
      clearReceiveEthReturnPending()
    }
  }, [visible])

  // ── Pre-warm the resolve once the flow is open and the manifest is ready.
  // Decoupled from the open effect because the manifest fetch may still be in
  // flight when the flow opens; this re-fires when `tuple` lands. ─────────────
  useEffect(() => {
    if (!visible || !tuple) return
    if (sipaAddress) {
      // The successful resolve re-fires this effect via the `sipaAddress` dep,
      // which marks the previous run cancelled before its `.finally` clears the
      // flag — clear it here so the spinner flips back to the refresh icon.
      setIsGenerating(false)
      return
    }
    let cancelled = false
    setIsGenerating(true)
    void ensureResolvedAddress()
      .catch((err) => {
        logger.error("[ReceiveEth] Failed to resolve deposit address:", err)
        if (!cancelled) {
          showErrorModal({ ...depositResolveErrorCopy(), context: "receive-from-eth:resolve" })
        }
      })
      .finally(() => {
        if (!cancelled) setIsGenerating(false)
      })
    return () => {
      cancelled = true
    }
  }, [visible, tuple, sipaAddress, resolveRetryTick, ensureResolvedAddress])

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

  // ── Trigger balance refresh once a deposit is claimed. ──────────────────────
  const completedRef = useRef(new Set<string>())
  useEffect(() => {
    if (!onDepositComplete) return
    for (const record of sipaRecords) {
      const key = `${record.sipaAddress}:${record.inboxIndex ?? ""}`
      if (record.phase === "claimed" && !completedRef.current.has(key)) {
        completedRef.current.add(key)
        onDepositComplete()
      }
    }
  }, [sipaRecords, onDepositComplete])

  // ── Active deposit record (lookup by the locally-held SIPA address). ────────
  const activeRecord = useMemo(() => {
    const addr = sipaAddress?.toLowerCase()
    if (!addr) return null
    return sipaRecords.find((r) => r.sipaAddress.toLowerCase() === addr) ?? null
  }, [sipaAddress, sipaRecords])

  // 'claimed' → completed (green). 'failed', plus 'recoverable' (funds landed
  // sub-fee and can't be swept) and 'recovered' (funds already returned to L1),
  // → failed (red): none of these complete the receive on their own, so they must
  // not read as a perpetual in-progress spinner. Recovery of a 'recoverable'
  // deposit is offered by the Home/Activity flow, not this sheet. Everything else
  // (resolved/funding/funded/broadcast/sweeping/pendingClaim) stays pending.
  const detailStatus: "pending" | "completed" | "failed" = !activeRecord
    ? "pending"
    : activeRecord.phase === "claimed"
    ? "completed"
    : activeRecord.phase === "failed" ||
      activeRecord.phase === "recoverable" ||
      activeRecord.phase === "recovered"
    ? "failed"
    : "pending"

  // ── Share payload (EIP-681), shared by Share + (future) QR. ────────────────
  const sharePayload = useMemo(() => {
    if (!sipaAddress || !tuple?.token) return ""
    return buildErc20TransferUriWithoutAmount({
      token: tuple.token as Address,
      chainId: TARGET_CHAIN.id,
      to: sipaAddress,
    })
  }, [sipaAddress, tuple])

  // ── Screen A handlers ──────────────────────────────────────────────────────
  const handleCopy = useCallback(async () => {
    if (!sipaAddress) return
    try {
      await Clipboard.setStringAsync(sipaAddress)
    } catch (err) {
      logger.warn("[ReceiveEth] Clipboard copy failed:", err)
    }
  }, [sipaAddress])

  const handleShare = useCallback(async () => {
    if (!sharePayload) return
    try {
      await Share.share({ message: sharePayload })
    } catch (err) {
      logger.warn("[ReceiveEth] Share failed:", err)
    }
  }, [sharePayload])

  const handleConnectWallet = useCallback(() => {
    setStep("picker")
  }, [])

  // Clearing the address re-fires the pre-warm effect, which resolves a fresh
  // one; the tick covers the failed-initial-resolve case where the address is
  // already null and the effect deps would otherwise be unchanged.
  const handleRefresh = useCallback(() => {
    if (resolveInFlightRef.current) return
    setSipaAddress(null)
    sipaAddressRef.current = null
    setResolveRetryTick((t) => t + 1)
  }, [])

  // ── Screen B (picker) — Rainbow / MetaMask / Coinbase + a generic "Wallet
  // Connect" row (Trust Wallet dropped). The WC row opens the generic modal. ──
  const walletsForUI: WalletItemData[] = useMemo(() => {
    const named = WALLETS.filter((w) => w.id !== TRUST_WALLET_ID).map((w) => ({
      id: w.id,
      name: w.name,
      imageUrl: w.image_url,
      isConnected:
        walletConnect.connectionStatus === "connected" && walletConnect.connectedWalletId === w.id,
      isRecent: false,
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
        markReceiveEthReturnPending()
        walletConnect.connect(wallet)
        // The auto-navigate effect advances to "amount" on connection.
      }
    },
    [walletConnect],
  )

  // ── Enforce the protocol fee floor before any send (returns true when ok). ──
  const checkFeeFloor = useCallback(
    (amount: string): boolean => {
      // The floor is unknown until both halves land — let the chain arbitrate until then.
      if (depositFeeFloor === null || fpcFundingCut === null) return true
      try {
        const raw = BigInt(Math.round(Number(amount) * 10 ** TOKEN_DECIMALS))
        const quoted = quotedDepositFee(depositFeeFloor, fpcFundingCut)
        if (raw > quoted) return true
        const floorHuman = formatUnits(quoted, TOKEN_DECIMALS)
        showErrorModal({
          title: "Amount too small",
          message: `Deposits must exceed the ${floorHuman} ${WALLET_TOKEN_SYMBOL} deposit fee. Smaller amounts leave nothing to credit and would need manual recovery.`,
          context: "receive-from-eth:fee-floor",
        })
        return false
      } catch {
        return true
      }
    },
    [depositFeeFloor, fpcFundingCut],
  )

  // ── Screen C (amount) → Confirm & Send ──────────────────────────────────────
  const handleSendMoney = useCallback(
    async (event: { nativeEvent: { amount: string } }) => {
      // Capture synchronously — the synthetic event is recycled after await.
      const amount = event.nativeEvent.amount
      if (!checkFeeFloor(amount)) return
      // Prefer the pre-warmed address; wait for an in-flight resolve rather than
      // bailing. Pass OUR address explicitly so funds always go to Screen A's.
      let target = sipaAddressRef.current
      if (!target) {
        try {
          target = await ensureResolvedAddress()
        } catch {
          showErrorModal({
            title: "No deposit address yet",
            message: "Please reopen and try again.",
            context: "receive-from-eth:send",
          })
          return
        }
      }
      // Freeze this address as the tracked/funded one and invalidate any resolve
      // still in flight from this open, so a late resolve can't repoint the
      // detail screen off the address we actually funded.
      openEpochRef.current += 1
      setSipaAddress(target)
      sipaAddressRef.current = target
      try {
        if (selectedExternalWallet) {
          // EIP-681 deeplink path (Coinbase). No tx hash returns; the Home sync
          // loop discovers the funded deposit and advances it.
          const store = SIPADepositStore.get(asyncStorageAdapter)
          await store.upsert(target, {
            phase: store.get(target)?.phase ?? "resolved",
            ...senderWalletIdentity(),
          })
          const uri = buildErc20TransferUri({
            token: (tuple?.token ?? "") as Address,
            chainId: TARGET_CHAIN.id,
            to: target,
            amount,
            decimals: TOKEN_DECIMALS,
          })
          walletConnect.beginAwaitingSignature(amount)
          // The deeplink re-foregrounds the wallet, so arm the interceptor to
          // route its return back to the Receive tab.
          markReceiveEthReturnPending()
          const canOpen = await Linking.canOpenURL(uri)
          if (!canOpen) {
            walletConnect.markTxFailed("No wallet installed that can open ethereum: URLs")
            throw new Error("No EIP-681 handler installed")
          }
          await Linking.openURL(uri)
        } else {
          // The send re-foregrounds the wallet again (chain switch + signing), so
          // re-arm the interceptor to route those returns back to the Receive tab.
          markReceiveEthReturnPending()
          const hash = await walletConnect.sendErc20Transfer(target, amount)
          const identity = senderWalletIdentity()
          const store = SIPADepositStore.get(asyncStorageAdapter)
          await store.upsert(target, {
            phase: "funding",
            amount,
            ...depositFeePatch(),
            ...identity,
          })
          // Confirm the funding stage from the receipt without dragging a record
          // the sync loop already advanced (broadcast/sweeping/claimed) backwards.
          void publicClient
            .waitForTransactionReceipt({ hash: hash as Hex })
            .then(async (receipt) => {
              const current = store.get(target as Address)?.phase
              if (current !== "funding" && current !== "resolved") return
              await store.upsert(
                target as Address,
                receipt.status === "success"
                  ? { phase: "funded", amount, ...depositFeePatch() }
                  : { phase: "failed", error: "Funding transaction reverted" },
              )
            })
            .catch((err) => logger.warn("[ReceiveEth] receipt wait failed:", err))
        }
        setSentAmount(amount)
        setDetailDate(formatTodayTime())
        setStep("detail")
      } catch (err: any) {
        const message = err?.shortMessage ?? err?.message ?? "Transaction failed"
        walletConnect.markTxFailed(message)
        showErrorModal({ title: "Transaction error", message, context: "receive-from-eth:send" })
      }
    },
    [
      checkFeeFloor,
      ensureResolvedAddress,
      selectedExternalWallet,
      senderWalletIdentity,
      tuple,
      walletConnect,
      publicClient,
    ],
  )

  // ── Connected-wallet identity for the amount + confirm + detail screens. ────
  const connectedWalletName =
    selectedExternalWallet?.name ?? walletConnect.connectedWalletName ?? "Wallet"
  const connectedAddressDisplay = selectedExternalWallet
    ? "" // EIP-681 path: the user's address is unknown until they sign.
    : truncateAddress(walletConnect.connectedAddress ?? "")

  // ── Grouped props for the four native screens ───────────────────────────────
  const addressProps = {
    depositAddress: sipaAddress ?? "",
    tokenSymbol: WALLET_TOKEN_SYMBOL,
    networkName,
    isGenerating,
    ...depositFeeProps(quotedFee, TOKEN_DECIMALS),
    onCopyTap: handleCopy,
    onRefreshTap: handleRefresh,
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
    currency: WALLET_TOKEN_SYMBOL,
    networkName,
    txStatus: walletConnect.txStatus,
    ...depositFeeProps(quotedFee, TOKEN_DECIMALS),
    onSendMoney: handleSendMoney,
    onBack: () => setStep("picker"),
  }

  // The header shows the net that credits the L2 balance (gross − fee), matching
  // the activity row and the tx-detail sheet; the gross the user signs is the
  // deeplink/transfer amount, surfaced on the confirm sheet. Prefer the observed
  // record (authoritative net once swept, gross − fee while pending); the
  // resolved record carries a "0" placeholder, so fall back to the typed amount
  // plus the fee floor until a real amount lands.
  const detailSource =
    activeRecord && activeRecord.amount && activeRecord.amount !== "0"
      ? activeRecord
      : sentAmount
      ? { amount: sentAmount, fee: quotedFee?.toString() }
      : null
  const detailAmounts = detailSource ? depositAmounts(detailSource) : null

  const detailProps = {
    status: detailStatus,
    amount: detailAmounts ? `$${detailAmounts.netDisplay}` : "$0",
    feeText: detailAmounts?.feeKnown ? `$${detailAmounts.feeDisplay}` : "Free",
    fromAddress: connectedAddressDisplay,
    dateText: detailDate,
    estimatedTime: "3 mins",
    statusRemaining: "Processing…",
    currency: WALLET_TOKEN_SYMBOL,
    networkName,
    onClose: () => onClose(),
  }

  return { step, addressProps, pickerProps, amountProps, detailProps }
}
