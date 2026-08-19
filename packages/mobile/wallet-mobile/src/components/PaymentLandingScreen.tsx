import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  ActivityIndicator,
  Alert,
  Linking,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native"
import * as Clipboard from "expo-clipboard"
import {
  useAccountContext,
  useAztecContext,
  useBalance,
  useTransactions,
  useAssetContext,
  useTokenAction,
  RequestBroadcaster,
  decodeRequestInline,
  normalizeTag,
  ContactStorage,
} from "@obsidion/front-core"
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router"
import {
  NativeNewPaymentView,
  NativeAddContactSheetView,
  NativeContactsView,
  NativeContactDetailView,
  NativeContactAmountFlowView,
  NativeRequestPayView,
  NativeTxDetailView,
  NativeQRView,
  type NativeContactPayload,
  type NativeContactTapPayload,
  type NativeTxDetailDTO,
} from "../../modules/native-ui"
import { qrPayloadDisplayLabel } from "../utils/qrPayload"
import { useQRHandshakeShare } from "../hooks/useQRHandshakeShare"
import { formatUnits } from "viem"
import { useQRHandshakeScan } from "../hooks/useQRHandshakeScan"
import { buildBridgeTxDetailDTO, enrichTxDetailWithContact } from "../platform/bridge"
import { SendFundsLinkNative } from "./SendFundsLinkNative"
import { ReceiveFromEthNative } from "./ReceiveFromEthNative"
import { ReceiveMoneyLinkNative } from "./ReceiveMoneyLinkNative"
import { WithdrawFlowNative, type WithdrawFlowHandle } from "./WithdrawFlow"
import { useBottomSheet } from "../contexts/BottomSheetContext"
import { usePaylinkClaim } from "../contexts/PaylinkClaimContext"
import { useCurrentWalletIdentity } from "../profile/useUserProfile"
import { avatarColorsForTag } from "../utils/avatarColors"
import {
  buildChatMessages,
  buildNativeContactPayload,
  type SelectedContact,
} from "../utils/paymentsChat"
import { useOverlayVisibility, useTabBarFocusReset } from "../hooks/useOverlayVisibility"
import { useContactsDirectory } from "../hooks/useContactsDirectory"
import { useAddContactSheet } from "../hooks/useAddContactSheet"
import { useInlineAddContact } from "../hooks/useInlineAddContact"
import { usePaymentRequests } from "../hooks/usePaymentRequests"
import { usePaymentFlow } from "../hooks/usePaymentFlow"
import { useDeclineRequest } from "../hooks/useDeclineRequest"
import { formatRequestDateLabel } from "../utils/requestRows"
import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { createXmtpSenderAdapter } from "../backend/xmtp/XmtpSenderAdapter"
import { RequestStorage, type PaymentRequest } from "../utils/requestStorage"
import { asyncStorageAdapter } from "../platform"
import { resolveTagViaRegistry } from "../platform/oxide/registryTagResolution"
import { loadOxideManifestTuple } from "../platform/oxide/loadOxideManifestTuple"
import { deriveRecentWithdrawWallets } from "../wallet/recentWithdrawWallets"
import { useRefundFlow } from "../refund/useRefundFlow"
import { RefundProgressOverlay } from "../refund/RefundProgressOverlay"
import {
  SIPADepositStore,
  type SIPADepositRecord,
  WithdrawalStorage,
  type WithdrawalRecord,
  type Contact,
} from "@obsidion/front-core"
import { logger } from "@/utils/logger"

const paymentsSipaStore = SIPADepositStore.get(asyncStorageAdapter)
const paymentsWithdrawalStore = WithdrawalStorage.get(asyncStorageAdapter)

/**
 * In-flight RequestPay sheet state. The sheet is the unified accept surface for
 * both intercepted fixed-amount request links (`source: "link"`) and stored
 * incoming requests (`source: "stored"`); it renders its own
 * review/sending/success/declined/error steps while `usePaymentFlow` drives the
 * send underneath.
 */
interface ActiveRequestPay {
  requestId: string
  requesterTag: string
  /** v3 link packet's requester pin — re-passed on every confirm re-arm. */
  requesterAddress?: string
  contact: SelectedContact
  amount: string
  amountLabel: string
  dateLabel: string
  note?: string
  expiryLabel?: string
  /** "declined" overrides the flow-derived step; null follows usePaymentFlow. */
  localStep: "declined" | null
  /** Where the decline signal goes: a stored row (id flip + signal) or a link packet (signal only). */
  source: "stored" | "link"
  /** "contactChat": opened from an incoming-request bubble — the contact chat
   *  stays mounted beneath, so exit just drops the sheet instead of popping
   *  navigation. */
  origin?: "contactChat"
}

/**
 * Shared contact-picker landing screen, mounted as the root of both the
 * **Send** (`payments.tsx`) and **Receive** (`receive.tsx`) tabs. The two are
 * the same screen in a different frame — identical search / recent contacts /
 * "view all contacts" / tap-to-chat and the identical downstream overlay flow
 * (contact detail, amount/request, paylink, tx detail). `variant` selects the
 * native title ("New payment" vs "Receive money") and which "other ways" cards
 * the native `NativeNewPaymentView` renders, and routes the method taps.
 *
 * The deep-link param handling (`openTag` from QR scan, `openContactId` from a
 * tx-detail → chat hand-off, plus the legacy `openContacts`/`openPaylink` from
 * the Add-funds sheet) all target `/(tabs)/payments`, so they only ever fire on
 * the Send instance — `useLocalSearchParams` is route-scoped, so the Receive
 * instance never sees them.
 */
export interface PaymentLandingScreenProps {
  variant: "send" | "receive"
}

export function PaymentLandingScreen({ variant }: PaymentLandingScreenProps) {
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress, obsidionWallet } = useAztecContext()
  const { walletAsset, totalBalanceUsd, assetsLoaded } = useBalance()
  const { tokenService, loadAssets } = useAssetContext()
  const { sendToken } = useTokenAction(tokenService)
  const { refresh: refreshTransactions, transactions } = useTransactions(obsidionAccount)
  const { onWithdrawFlowStartForLinkedWallet, setTabBarHidden } = useBottomSheet()
  const { openClaimManual } = usePaylinkClaim()
  const router = useRouter()
  const contactsDirectory = useContactsDirectory()
  const { contactsJson } = contactsDirectory

  // Signals a request declined back to the requester (the payer side). Same
  // singleton access pattern as `usePaymentFlow`'s broadcasters.
  const requestBroadcaster = useMemo(
    () => new RequestBroadcaster(createXmtpSenderAdapter(XmtpClientManager.getInstance())),
    [],
  )

  const addContact = useCallback(
    async (name: string, address: string, _email?: string, _verified?: boolean, tag?: string) => {
      try {
        await ContactStorage.get().addEntry({ name, address, tag })
        return { success: true }
      } catch (err) {
        return { success: false, errors: err instanceof Error ? err.message : "Could not add" }
      }
    },
    [],
  )

  const getContacts = useCallback(() => ContactStorage.get().getEntries(), [])

  // Resolve a bare tag on-chain and save it as an L2 contact if not already
  // known. Mirrors the QR-scan handoff add below. No-op when the tag is
  // unresolvable or already saved, so a failed resolve never blocks a payment.
  const autoAddContactByTag = useCallback(
    async (tag: string) => {
      const bareTag = normalizeTag(tag) ?? tag
      if (!bareTag) return
      const existing = contactsDirectory.lookup(bareTag)
      if (existing && existing.addressKind !== "ethereum-l1") return
      try {
        const result = await resolveTagViaRegistry(bareTag)
        if (result.status !== "resolved") return
        const response = await addContact(bareTag, result.l2Address, undefined, undefined, bareTag)
        if (response.success) await contactsDirectory.refresh()
      } catch (err) {
        logger.warn("[payments] link auto-add contact failed", err)
      }
    },
    [contactsDirectory, addContact],
  )
  // Latest `autoAddContactByTag` for the send callbacks (which fire outside
  // render and must stay stable so `usePaymentFlow` isn't re-created on every
  // contacts refresh).
  const autoAddContactByTagRef = useRef(autoAddContactByTag)
  useEffect(() => {
    autoAddContactByTagRef.current = autoAddContactByTag
  }, [autoAddContactByTag])
  // Sender tag of an opened request link, staged when the link is armed and
  // consumed once its fulfilling send confirms — auto-adds the requester as a
  // contact. Cleared on abandonment (back / decline) so a later unrelated send
  // never inherits it. Only set for links: the tag always rides in the packet.
  const linkAutoAddTagRef = useRef<string | null>(null)

  const addContactSheet = useAddContactSheet({
    addContact,
    getContacts,
    refreshContacts: contactsDirectory.refresh,
  })

  // Inline add-contact pipeline used by NewPayment's "Add @<tag> as a new
  // contact" CTA — same resolve+save as `addContactSheet`, but no sheet:
  // we run it on tap and jump straight into the new contact's chat on success.
  const inlineAddContact = useInlineAddContact({
    addContact,
    getContacts,
    refreshContacts: contactsDirectory.refresh,
  })

  // Separate pipeline for the full Contacts page's search-driven resolve — the
  // Contacts list resolves an unsaved @tag the same way NewPayment does. Kept
  // independent from `inlineAddContact` so the two screens' resolve/save state
  // never cross-talk (both native views are mounted at once).
  const contactsInlineAdd = useInlineAddContact({
    addContact,
    getContacts,
    refreshContacts: contactsDirectory.refresh,
  })

  // ─── Current wallet identity ────────────────────────────────────────────

  const currentWalletIdentity = useCurrentWalletIdentity()
  const currentUserName = currentWalletIdentity.name
  const currentUserHandle = currentWalletIdentity.handle
  const currentUserTag = currentWalletIdentity.tag || normalizeTag(currentUserHandle) || "you"
  const currentUserAvatarColors = useMemo(
    () => avatarColorsForTag(currentUserTag),
    [currentUserTag],
  )

  // ─── Share-my-QR sheet ──────────────────────────────────────────────────
  // The Contacts header QR button opens the same "Share link to get paid"
  // sheet used on Profile and Home. Showing it mints a FRESH single-use
  // serverless handshake link (`{tag}.zk.money/connect#…`) via
  // `useQRHandshakeShare`; scanning someone else's code is owned by
  // `useQRHandshakeScan` (handshake `/connect#…` first, bare-tag `openTag`
  // fallback) — the same handoff Home and Profile use.
  const [qrVisible, setQrVisible] = useState(false)
  const qrTag = currentWalletIdentity.tag
  const handshakeQr = useQRHandshakeShare({
    visible: qrVisible,
    name: qrTag || undefined,
    l2Address: obsidionAccount?.getAddress().toString(),
  })
  const qrDisplayLabel = useMemo(
    () => (handshakeQr.payload ? qrPayloadDisplayLabel(handshakeQr.payload) : ""),
    [handshakeQr.payload],
  )

  const handleQrShare = useCallback(async () => {
    if (!handshakeQr.payload) return
    try {
      await Share.share({ message: handshakeQr.payload })
    } catch (error) {
      logger.warn("[payments] qr-share failed", error)
    }
  }, [handshakeQr.payload])

  const handleQrCopy = useCallback(async () => {
    if (!handshakeQr.payload) return
    try {
      await Clipboard.setStringAsync(handshakeQr.payload)
    } catch (error) {
      logger.warn("[payments] qr-copy failed", error)
    }
  }, [handshakeQr.payload])

  const qrHandshake = useQRHandshakeScan({
    ownTag: qrTag || undefined,
    ownL2Address: obsidionAccount?.getAddress().toString(),
    onError: (message) => Alert.alert("Couldn't add contact", message),
  })

  const handleQrScanResult = useCallback(
    (payload: string) => {
      setQrVisible(false)
      void qrHandshake.scan(payload).catch((err) => {
        logger.warn("[payments] qr-scan failed", err)
      })
    },
    [qrHandshake],
  )

  // ─── Page-owned UI state (cross-hook) ───────────────────────────────────

  const [selectedContact, setSelectedContact] = useState<SelectedContact | null>(null)
  const [contactsViewVisible, setContactsViewVisible] = useState(false)
  // True when this Contacts session was entered from the Receive sheet
  // (`?openContacts`). Drives back-out to return to Home instead of revealing
  // the NewPayment landing underneath. Reset when entered any other way.
  const [receiveEntry, setReceiveEntry] = useState(false)
  const [contactDetailVisible, setContactDetailVisible] = useOverlayVisibility()
  const [amountFlowVisible, setAmountFlowVisible] = useOverlayVisibility()
  const [sendLinkVisible, setSendLinkVisible] = useOverlayVisibility()
  const [receiveEthVisible, setReceiveEthVisible] = useOverlayVisibility()
  const [receiveLinkVisible, setReceiveLinkVisible] = useOverlayVisibility()
  // Tab blur discards the receive-link overlay so it reopens fresh.
  useFocusEffect(
    useCallback(() => {
      return () => {
        if (receiveLinkVisible) setReceiveLinkVisible(false)
      }
    }, [receiveLinkVisible, setReceiveLinkVisible]),
  )
  const [sipaRecords, setSipaRecords] = useState<SIPADepositRecord[]>(() =>
    paymentsSipaStore.list(),
  )
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>(() =>
    paymentsWithdrawalStore.list(),
  )
  const [selectedTx, setSelectedTx] = useState<NativeTxDetailDTO | null>(null)
  const { startRefund } = useRefundFlow()

  // ─── RequestPay sheet ─────────────────────────────────────────────────────
  const [activeRequestPay, setActiveRequestPay] = useState<ActiveRequestPay | null>(null)
  // Read from the send pipeline's callbacks (fired outside React's render), so
  // they always see the current sheet without re-subscribing.
  const activeRequestPayRef = useRef<ActiveRequestPay | null>(null)
  useEffect(() => {
    activeRequestPayRef.current = activeRequestPay
  }, [activeRequestPay])
  // True only between the user finishing on the success screen and the sheet
  // exiting. Lets `onSendComplete` tell its two firings apart: the hand-off one
  // (at signature — keep the sheet up so its "Money sent!" step shows) from the
  // onDone one (exit). See `handleRequestPayFinished`.
  const requestPayFinishingRef = useRef(false)
  // Assigned once `exitRequestPay` is defined (below); the send callbacks call
  // it via this ref because they close over `onSendComplete`, declared earlier.
  const exitRequestPayRef = useRef<() => void>(() => {})
  // True once the active request-pay send reached hand-off: the tx is already
  // submitted, so the error-step Retry must NOT re-send (a post-hand-off failure
  // clears the send guards, letting a retried confirm mint a second transfer).
  const requestPayReachedHandoffRef = useRef(false)

  // Keep tx-detail behind the confirm sheet; close only when refund is confirmed.
  const handleRefund = useCallback(() => {
    const url = selectedTx?.paylink?.claimURL
    const amount = selectedTx?.amountFormatted ?? ""
    if (!url) return
    startRefund(url, amount, { onConfirmed: () => setSelectedTx(null) })
  }, [selectedTx, startRefund])

  // ─── In-page withdraw (L2→L1) flow ──────────────────────────────────────
  // The Send landing's "To an Ethereum address" card opens the withdraw flow
  // in place (via this ref) instead of routing to the Home tab — see
  // `onPaymentMethodTap` below. Mounting `WithdrawFlowNative` here (send
  // variant only) keeps the push transitions consistent with the other in-page
  // flows and returns the user to the Send landing on back, not Home.
  const withdrawRef = useRef<WithdrawFlowHandle>(null)
  // Driven by `WithdrawFlowNative.onActiveChange` — folded into the tab-bar
  // booleans below so the bottom bar hides over the withdraw flow (mirrors the
  // Home tab's single-writer pattern; the flow must NOT call setTabBarHidden).
  const [withdrawActive, setWithdrawActive] = useState(false)
  // L1-wallet contacts feed the withdraw recipient picker's "Recent" list (the
  // same source the Home tab uses). Refreshed whenever deposits change.
  const [l1WalletContacts, setL1WalletContacts] = useState<Contact[]>([])

  const refreshL1WalletContacts = useCallback(async () => {
    const contactStorage = ContactStorage.get()
    await contactStorage.initialize()
    const entries = await contactStorage.getEntries()
    setL1WalletContacts(
      entries.filter((entry) => (entry.addressKind ?? "aztec-l2") === "ethereum-l1"),
    )
  }, [])

  useEffect(() => {
    refreshL1WalletContacts().catch(console.warn)
  }, [sipaRecords, refreshL1WalletContacts])

  // Saved-recipient writes from the withdraw flow (edit-form save / named form
  // submit) — refresh so the picker's "Recent" list updates immediately.
  const handleRecentWalletsChanged = useCallback(() => {
    refreshL1WalletContacts().catch(console.warn)
  }, [refreshL1WalletContacts])

  const recentWithdrawWallets = useMemo(
    () => deriveRecentWithdrawWallets(l1WalletContacts, sipaRecords),
    [l1WalletContacts, sipaRecords],
  )

  const l2BoldBalance = useMemo(() => {
    const parsed = parseFloat(totalBalanceUsd)
    return Number.isFinite(parsed) ? parsed : 0
  }, [totalBalanceUsd])

  useTabBarFocusReset(
    contactDetailVisible ||
      amountFlowVisible ||
      sendLinkVisible ||
      receiveEthVisible ||
      receiveLinkVisible ||
      withdrawActive ||
      qrVisible ||
      activeRequestPay !== null,
  )

  const paymentsOverlayHidesTabBar =
    contactDetailVisible ||
    amountFlowVisible ||
    sendLinkVisible ||
    receiveEthVisible ||
    receiveLinkVisible ||
    withdrawActive ||
    addContactSheet.sheetProps.visible ||
    qrVisible ||
    selectedTx !== null ||
    activeRequestPay !== null

  useEffect(() => {
    setTabBarHidden(paymentsOverlayHidesTabBar)
    return () => setTabBarHidden(false)
  }, [paymentsOverlayHidesTabBar, setTabBarHidden])

  const paymentRequests = usePaymentRequests()
  const { requests } = paymentRequests

  useEffect(() => {
    let cancelled = false
    void paymentsSipaStore.load().then(() => {
      if (!cancelled) setSipaRecords(paymentsSipaStore.list())
    })
    const unsubscribe = paymentsSipaStore.onListChanged((records) => {
      if (!cancelled) setSipaRecords(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void paymentsWithdrawalStore.load().then(() => {
      if (!cancelled) setWithdrawals(paymentsWithdrawalStore.list())
    })
    const unsubscribe = paymentsWithdrawalStore.onListChanged((records) => {
      if (!cancelled) setWithdrawals(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  // ─── QR-scan handoff ─────────────────────────────────────────────────────
  // The home tab parses a tag out of a scanned QR code and routes to
  // `/(tabs)/payments?openTag=<tag>`. When we see that param we resolve
  // the tag, add the contact (if new), open the chat, then clear the
  // param so re-navigating to /payments doesn't re-trigger the flow.
  const searchParams = useLocalSearchParams<{
    openTag?: string
    openContactId?: string
    openPaylink?: string
    openContacts?: string
    openRequest?: string
    openRequestId?: string
  }>()
  const openTagParam = searchParams.openTag
  const openContactIdParam = searchParams.openContactId
  const openPaylinkParam = searchParams.openPaylink
  const openContactsParam = searchParams.openContacts
  const openRequestParam = searchParams.openRequest
  const openRequestIdParam = searchParams.openRequestId
  // Guard against handling the same param twice (StrictMode double-invoke,
  // re-renders before the param clears, etc.).
  const handledOpenTagRef = useRef<string | null>(null)
  const handledOpenContactIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!openTagParam) {
      handledOpenTagRef.current = null
      return
    }
    if (handledOpenTagRef.current === openTagParam) return
    handledOpenTagRef.current = openTagParam

    const bareTag = normalizeTag(openTagParam) ?? openTagParam
    if (!bareTag) {
      router.setParams({ openTag: undefined })
      return
    }

    void (async () => {
      try {
        // Existing contact: skip the on-chain resolve + add, jump straight
        // into their chat.
        const existing = contactsDirectory.lookup(bareTag)
        if (existing && existing.addressKind !== "ethereum-l1") {
          setSelectedContact({
            id: existing.id,
            name: existing.name,
            tag: existing.tag,
            address: existing.address,
            addressKind: "aztec-l2",
          })
          setContactDetailVisible(true)
          return
        }

        // Resolve on-chain. If the tag has been retired (no current
        // owner) we silently drop the scan — the user just sees the
        // scanner close with no chat opened.
        const result = await resolveTagViaRegistry(bareTag)
        if (result.status !== "resolved") {
          logger.warn("[payments] qr-scan: tag not found", bareTag)
          return
        }
        const address = result.l2Address

        // Add to ContactStorage so the user sees them in the contact list
        // afterwards. If the storage write fails we still open the chat
        // — payment send/request will still work because we pass the
        // resolved address through `selectedContact`.
        const response = await addContact(bareTag, address, undefined, undefined, bareTag)
        if (response.success) {
          await contactsDirectory.refresh()
        } else {
          logger.warn("[payments] qr-scan: addContact failed", response.errors)
        }

        setSelectedContact({
          id: bareTag,
          name: bareTag,
          tag: bareTag,
          address,
          addressKind: "aztec-l2",
        })
        setContactDetailVisible(true)
      } catch (err) {
        logger.warn("[payments] qr-scan handoff failed", err)
      } finally {
        router.setParams({ openTag: undefined })
      }
    })()
    // We intentionally narrow to `openTagParam` — the other deps are
    // stable for this hook's lifetime and including them would cause
    // double-runs on every re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTagParam])

  // Add-funds sheet → "Via payment link": opens the send-side escrow create
  // flow (SendFundsLinkNative) directly. Navigated here as
  // `/(tabs)/payments?openPaylink=1`; clear the param after handling.
  const handledOpenPaylinkRef = useRef(false)
  useEffect(() => {
    if (!openPaylinkParam) {
      handledOpenPaylinkRef.current = false
      return
    }
    if (handledOpenPaylinkRef.current) return
    handledOpenPaylinkRef.current = true
    setSendLinkVisible(true)
    router.setParams({ openPaylink: undefined })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openPaylinkParam])

  // Receive sheet → "From a zk.money user": land directly on the Contacts
  // screen and mark this as a receive-entry so back-out returns to
  // Home rather than the NewPayment landing. Navigated as
  // `/(tabs)/payments?openContacts=1`; clear the param after handling.
  const handledOpenContactsRef = useRef(false)
  useEffect(() => {
    if (!openContactsParam) {
      handledOpenContactsRef.current = false
      return
    }
    if (handledOpenContactsRef.current) return
    handledOpenContactsRef.current = true
    setReceiveEntry(true)
    setContactsViewVisible(true)
    router.setParams({ openContacts: undefined })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openContactsParam])

  // tx-detail → chat handoff. The activity and home tabs fire `onShowContact`
  // when the user taps the contact-identity hero in `ActivityTransactionDetailSheet`;
  // they close the tx-detail sheet and navigate here with
  // `?openContactId=<contact.id>`. We resolve any kind of contact (L1
  // or L2) via the directory's `lookup` (matches by `c.id === id || c.tag === id`)
  // and open its chat. Distinct from the QR-handoff `openTag` flow above:
  // that flow accepts an arbitrary tag string and falls through to an
  // on-chain `resolveTagViaRegistry` + auto-add when no saved contact
  // matches. Here the contact is known to exist (we built the contact
  // payload from it during tx-detail enrichment) so the fallback is just
  // a no-op + param clear.
  useEffect(() => {
    if (!openContactIdParam) {
      handledOpenContactIdRef.current = null
      return
    }
    if (handledOpenContactIdRef.current === openContactIdParam) return

    const existing = contactsDirectory.lookup(openContactIdParam)
    if (!existing) {
      // Cold-start race: when the user lands here via a cross-tab
      // navigation (activity → payments?openContactId=…) before
      // `ContactStorage.initialize()` has finished populating the
      // directory, the lookup will miss. Don't mark the id as handled
      // and don't clear the route param — the effect re-runs when
      // `contactsDirectory.contacts` updates and the retry succeeds.
      return
    }

    handledOpenContactIdRef.current = openContactIdParam
    setSelectedContact({
      id: existing.id,
      name: existing.name,
      tag: existing.tag,
      address: existing.address,
      addressKind: existing.addressKind,
      provenance: existing.provenance,
    })
    setContactDetailVisible(true)
    router.setParams({ openContactId: undefined })
    // Re-run when the directory's `contacts` array populates so the
    // cold-start retry above lands. `contacts` is a stable reference
    // until the underlying state updates — no spurious re-runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openContactIdParam, contactsDirectory.contacts])

  const selectedContactPayload: NativeContactPayload | null = useMemo(() => {
    return buildNativeContactPayload(selectedContact, avatarColorsForTag)
  }, [selectedContact])

  const selectedContactPayloadJson = useMemo(
    () => (selectedContactPayload ? JSON.stringify(selectedContactPayload) : "null"),
    [selectedContactPayload],
  )

  const chatMessagesJson = useMemo(
    () =>
      JSON.stringify(
        buildChatMessages(selectedContact, {
          transactions,
          requests,
          bridge: { sipaDeposits: sipaRecords, withdrawals },
          paylinks: [],
        }),
      ),
    [selectedContact, transactions, requests, sipaRecords, withdrawals],
  )

  // ─── Send / Request flow ────────────────────────────────────────────────

  const onSendComplete = useCallback(() => {
    // Link-sourced send confirmed: auto-add the link sender as a contact. Runs
    // for both the fixed-amount RequestPay sheet and the any-amount flow, ahead
    // of the RequestPay early-return below. The ref self-clears, so the second
    // firing on a request-pay send (hand-off then finish) is a no-op.
    const autoAddTag = linkAutoAddTagRef.current
    if (autoAddTag) {
      linkAutoAddTagRef.current = null
      void autoAddContactByTagRef.current(autoAddTag)
    }
    // RequestPay: the sheet renders its own sending/success steps, so the
    // hand-off callback must NOT open the contact chat. `onSendComplete` fires
    // twice for a request-pay send — once at the signature hand-off (flowStep
    // "handed-off"), once from `onDone` at finish. Only the finish firing
    // (marked via `requestPayFinishingRef`) exits; the hand-off firing keeps the
    // sheet up so its "Money sent!" success step shows. Exiting here (rather than
    // in `handleRequestPayFinished`) batches the state clear with `onDone`'s
    // `setFlowStep("amount")`, so the re-arm effect can't re-fire on success.
    if (activeRequestPayRef.current) {
      if (requestPayFinishingRef.current) {
        requestPayFinishingRef.current = false
        exitRequestPayRef.current()
      }
      return
    }
    // Close the amount-entry sheet but keep `selectedContact` so the user
    // lands back on `ContactDetail` for the same contact — they can see
    // the new transaction appear in the chat history.
    setAmountFlowVisible(false)
    setContactDetailVisible(true)
  }, [setAmountFlowVisible, setContactDetailVisible])

  const onRequestComplete = useCallback(() => {
    setAmountFlowVisible(false)
    setContactDetailVisible(true)
  }, [setAmountFlowVisible, setContactDetailVisible])

  // Optimistic local flip when a send fulfils a request (payer side). The
  // authoritative flip on the requester's device arrives via the XMTP signal.
  const handleRequestFulfilledLocal = useCallback(
    (requestId: string, txHash: string) => {
      void RequestStorage.setStatusWithTxHash(requestId, "fulfilled", txHash)
        .then(() => paymentRequests.refresh())
        .catch((err) => logger.warn("[payments] local request-fulfilled flip failed", err))
    },
    [paymentRequests],
  )

  const paymentFlow = usePaymentFlow({
    obsidionAccount,
    walletAsset,
    assetsLoaded,
    tokenService,
    sendToken,
    rollupAddress,
    refreshTransactions,
    loadAssets,
    addOutgoingRequest: paymentRequests.addOutgoing,
    onSendComplete,
    onRequestComplete,
    onRequestFulfilledLocal: handleRequestFulfilledLocal,
    senderTag: currentWalletIdentity.tag,
    // Off-chain Cancel surface. Without this prop,
    // `paymentFlow.cancel()` falls into the no-wallet fallback that just
    // clears UI state — proving keeps running and the proven tx submits.
    wallet: obsidionWallet,
  })

  // ─── RequestPay sheet: step mapping, exit, re-arm, handlers ───────────────

  const declineRequest = useDeclineRequest()

  // The sheet renders its own steps. `localStep` ("declined") wins; otherwise it
  // follows the send flow. Sends have no "success" flowStep — "handed-off" (at
  // signature) is the terminal step, so it maps to the sheet's "success".
  const requestPayStep = useMemo(() => {
    if (!activeRequestPay) return "review"
    if (activeRequestPay.localStep) return activeRequestPay.localStep
    switch (paymentFlow.amountFlowProps.step) {
      case "sending":
        return "sending"
      case "handed-off":
      case "success":
        return "success"
      case "failed":
        return "error"
      default:
        return "review" // confirm | amount
    }
  }, [activeRequestPay, paymentFlow.amountFlowProps.step])

  const exitRequestPay = useCallback(() => {
    const fromContactChat = activeRequestPayRef.current?.origin === "contactChat"
    setActiveRequestPay(null)
    // Abandoned (back / declined-finish) before a fulfilling send — drop the
    // staged requester so a later unrelated send doesn't auto-add them.
    linkAutoAddTagRef.current = null
    requestPayReachedHandoffRef.current = false
    // Chat-origin: the contact chat is still mounted beneath the sheet and no
    // route params were involved — dropping the sheet lands back on it.
    if (fromContactChat) return
    router.setParams({ openRequest: undefined, openRequestId: undefined })
    if (router.canGoBack()) router.back()
  }, [router])
  useEffect(() => {
    exitRequestPayRef.current = exitRequestPay
  }, [exitRequestPay])

  // Latch hand-off for the active request-pay send (see the ref's doc).
  useEffect(() => {
    if (!activeRequestPay || activeRequestPay.localStep) return
    const step = paymentFlow.amountFlowProps.step
    if (step === "handed-off" || step === "success") {
      requestPayReachedHandoffRef.current = true
    }
  }, [activeRequestPay, paymentFlow.amountFlowProps.step])

  // Cancel-during-sending lands flowStep back on "amount"; re-arm the confirm
  // (and its lazy prepare) so a second Send works from the same review sheet.
  // startConfirm sets flowStep "confirm", so this can't retrigger. The
  // `localStep` guard keeps it dormant while the declined step is showing, and
  // the success exit batches its state clear with onDone's `setFlowStep("amount")`
  // so this never fires on a completed send.
  useEffect(() => {
    if (!activeRequestPay || activeRequestPay.localStep) return
    if (requestPayReachedHandoffRef.current) return
    if (paymentFlow.amountFlowProps.step !== "amount") return
    paymentFlow.startConfirm({
      mode: "send",
      contact: activeRequestPay.contact,
      amount: activeRequestPay.amount,
      fulfillsRequestId: activeRequestPay.requestId,
      expectedRecipientAddress: activeRequestPay.requesterAddress,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRequestPay, paymentFlow.amountFlowProps.step])

  const handleRequestPayBack = useCallback(() => {
    if (requestPayStep !== "review" && requestPayStep !== "error") return
    paymentFlow.amountFlowProps.onCancelConfirm()
    exitRequestPay()
  }, [requestPayStep, paymentFlow.amountFlowProps, exitRequestPay])

  const handleRequestPayDecline = useCallback(() => {
    const active = activeRequestPayRef.current
    if (!active) return
    paymentFlow.amountFlowProps.onCancelConfirm()
    if (active.source === "stored") {
      void declineRequest(active.requestId)
    } else {
      // Link packet — no local row; resolve the requester and signal directly.
      void (async () => {
        try {
          const resolution = await resolveTagViaRegistry(active.requesterTag)
          if (resolution.status !== "resolved" || !resolution.xmtpAddress) return
          await requestBroadcaster.signalDeclined({
            recipientXmtpAddress: resolution.xmtpAddress,
            requestId: active.requestId,
            networkId: rollupAddress ?? "",
          })
        } catch (err) {
          logger.warn("[payments] link request-declined signal failed", err)
        }
      })()
    }
    setActiveRequestPay((prev) => (prev ? { ...prev, localStep: "declined" } : prev))
  }, [paymentFlow.amountFlowProps, declineRequest, rollupAddress, requestBroadcaster])

  // Post-hand-off the tx is already submitted — Retry must not re-send; exit
  // and let the activity row track it.
  const handleRequestPayRetry = useCallback(() => {
    if (requestPayReachedHandoffRef.current) {
      exitRequestPay()
      return
    }
    paymentFlow.amountFlowProps.onRetry()
  }, [exitRequestPay, paymentFlow.amountFlowProps])

  const handleRequestPayFinished = useCallback(() => {
    if (activeRequestPayRef.current?.localStep === "declined") {
      exitRequestPay()
      return
    }
    // Success finish. Mark finishing so `onDone`'s trailing `onSendComplete`
    // exits the sheet (batched with its `setFlowStep("amount")`). If the
    // housekeeping rejects before that firing, exit anyway.
    requestPayFinishingRef.current = true
    void paymentFlow.amountFlowProps.onDone().catch((err) => {
      logger.warn("[payments] request-pay finish housekeeping failed", err)
      requestPayFinishingRef.current = false
      exitRequestPayRef.current()
    })
  }, [exitRequestPay, paymentFlow.amountFlowProps])

  // ─── Cross-hook glue handlers ────────────────────────────────────────────

  const handleContactTap = useCallback(
    (event: { nativeEvent: NativeContactTapPayload }) => {
      const { id, name, tag, address, addressKind } = event.nativeEvent
      if (addressKind === "ethereum-l1") {
        const stored = contactsDirectory.lookup(id)
        const targetAddress = address || stored?.address
        if (!targetAddress) return

        const l1Tag = stored?.tag ?? tag
        setContactsViewVisible(false)
        setSelectedContact({
          id,
          name,
          tag: l1Tag,
          address: targetAddress,
          addressKind: "ethereum-l1",
          provenance: stored?.provenance,
        })
        setContactDetailVisible(true)
        return
      }

      const bare = normalizeTag(tag) || id
      const stored = contactsDirectory.lookup(bare)
      setSelectedContact({
        id,
        name,
        tag: bare,
        address: stored?.address,
        addressKind: "aztec-l2",
      })
      setContactsViewVisible(false)
      setContactDetailVisible(true)
    },
    [contactsDirectory, setContactDetailVisible],
  )

  // NewPayment's debounced resolve: the user is typing a query with no local
  // match, the native side fires this so we can do the on-chain lookup and
  // reflect the outcome via the `resolvedTag` / `resolveStatus` props.
  const handleResolveTagRequest = useCallback(
    (event: { nativeEvent: { tag: string } }) => {
      void inlineAddContact.resolveTag(event.nativeEvent.tag)
    },
    [inlineAddContact],
  )

  // NewPayment's inline add: only fired after `resolveStatus === "found"`,
  // so the address is already cached on the hook and we go straight to
  // ContactStorage + open the new contact's chat.
  const handleInlineAddContactTap = useCallback(
    async (event: { nativeEvent: { tag: string } }) => {
      const added = await inlineAddContact.saveResolvedTag(event.nativeEvent.tag)
      if (!added) return
      setSelectedContact({
        id: added.tag,
        name: added.tag,
        tag: added.tag,
        address: added.address,
        addressKind: "aztec-l2",
      })
      setContactDetailVisible(true)
    },
    [inlineAddContact, setContactDetailVisible],
  )

  // Contacts page counterparts. Same debounced resolve + inline add, but the
  // add closes the Contacts list before opening the new contact's chat.
  const handleContactsResolveTagRequest = useCallback(
    (event: { nativeEvent: { tag: string } }) => {
      void contactsInlineAdd.resolveTag(event.nativeEvent.tag)
    },
    [contactsInlineAdd],
  )

  const handleContactsAddContactTap = useCallback(
    async (event: { nativeEvent: { tag: string } }) => {
      const added = await contactsInlineAdd.saveResolvedTag(event.nativeEvent.tag)
      if (!added) return
      setContactsViewVisible(false)
      setSelectedContact({
        id: added.tag,
        name: added.tag,
        tag: added.tag,
        address: added.address,
        addressKind: "aztec-l2",
      })
      setContactDetailVisible(true)
    },
    [contactsInlineAdd, setContactDetailVisible],
  )

  const handleStartFlow = useCallback(
    (mode: "send" | "request") => {
      if (!selectedContact) return
      paymentFlow.startAmount({ mode, contact: selectedContact })
      setContactDetailVisible(false)
      setAmountFlowVisible(true)
    },
    [paymentFlow, selectedContact, setContactDetailVisible, setAmountFlowVisible],
  )

  // Open the RequestPay review sheet for a stored pending incoming request and
  // stage the fulfilling send (startConfirm arms the lazy prepare, and
  // `fulfillsRequestId` threads the join key so the fulfilling tx flips the row
  // and signals the requester). Shared by the Home/rows `?openRequestId` entry
  // and the contact-chat bubble tap.
  const openStoredRequestPay = useCallback(
    (row: PaymentRequest, contact: SelectedContact, origin?: "contactChat") => {
      paymentFlow.startConfirm({
        mode: "send",
        contact,
        amount: String(row.amount),
        fulfillsRequestId: row.id,
      })
      requestPayReachedHandoffRef.current = false
      setActiveRequestPay({
        requestId: row.id,
        requesterTag: row.contactTag,
        contact,
        amount: String(row.amount),
        amountLabel: `$${row.amount.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`,
        dateLabel: formatRequestDateLabel(row.createdAt, Date.now()),
        note: row.note,
        expiryLabel: row.expiresAt
          ? `${Math.max(1, Math.ceil((row.expiresAt - Date.now()) / 86_400_000))} days`
          : undefined,
        localStep: null,
        source: "stored",
        origin,
      })
    },
    [paymentFlow],
  )

  // Incoming-request bubble tap in the contact chat → the same RequestPay
  // review sheet Home's request card routes to. The chat stays mounted beneath
  // (origin "contactChat") so back/decline/finish land back on it. A row that
  // raced to a terminal state or expired drops the tap silently.
  const handleIncomingRequestTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const contact = selectedContact
      if (!contact) return
      void (async () => {
        const row = await RequestStorage.findById(event.nativeEvent.id)
        const expired = row?.expiresAt != null && Date.now() > row.expiresAt
        if (!row || row.direction !== "incoming" || row.status !== "pending" || expired) return
        openStoredRequestPay(row, contact, "contactChat")
      })().catch((err) => console.warn("[payments] incoming-request tap failed", err))
    },
    [selectedContact, openStoredRequestPay],
  )

  // Shareable request-link fulfillment. A `…/request#<fragment>` deeplink routes
  // here (via PaymentRequestClaimMount) with the decoded fragment as
  // `openRequest`. Decode → build a synthetic contact for the requester's tag →
  // fixed-amount requests open the RequestPay review sheet, any-amount requests
  // open the amount-entry flow. The send path resolves the tag → L2 address
  // fresh, so no saved contact is required. `fulfillsRequestId` threads the join
  // key so the fulfilling tx signals the requester's link row.
  const handledOpenRequestRef = useRef<string | null>(null)
  useEffect(() => {
    if (!openRequestParam) {
      handledOpenRequestRef.current = null
      return
    }
    if (handledOpenRequestRef.current === openRequestParam) return
    // Wait for the network context before touching the link — the guard below and
    // the tag resolution both need it. This effect re-runs when rollupAddress
    // arrives, so a cold-open before hydration is deferred, not processed blind.
    if (!rollupAddress) return
    handledOpenRequestRef.current = openRequestParam

    let packet
    try {
      packet = decodeRequestInline(openRequestParam)
    } catch {
      Alert.alert("Invalid request link", "This payment request link could not be read.")
      router.setParams({ openRequest: undefined })
      return
    }

    // Soft expiry — checked here at the UI, not in decode.
    if (packet.expiresAt && Date.now() > packet.expiresAt) {
      Alert.alert("Request expired", "This payment request link has expired.")
      router.setParams({ openRequest: undefined })
      return
    }

    // A link minted for another network scales its amount in that network's token
    // decimals; rollupAddress is the same string the encoder stamps as networkId.
    if (packet.networkId !== rollupAddress) {
      Alert.alert("Wrong network", "This payment request is for a different network.")
      router.setParams({ openRequest: undefined })
      return
    }

    // Async tail: the v3 token check reads the oxide tuple. Re-entry is safe —
    // handledOpenRequestRef latched above.
    void (async () => {
      // v3 links pin the requested token; legacy links (no tokenAddress) skip,
      // as does a probe failure (the send path re-reads the same address).
      if (packet.tokenAddress) {
        let tokenAddr: string | undefined
        try {
          tokenAddr = (await loadOxideManifestTuple()).l2Token?.toLowerCase()
        } catch {}
        if (tokenAddr && packet.tokenAddress.toLowerCase() !== tokenAddr) {
          Alert.alert(
            "Wrong token",
            "This payment request is for a token this wallet doesn't hold.",
          )
          router.setParams({ openRequest: undefined })
          return
        }
      }

      const contact: SelectedContact = {
        id: packet.requesterTag,
        name: packet.requesterTag,
        tag: packet.requesterTag,
        addressKind: "aztec-l2",
      }
      setSelectedContact(contact)
      // Requester tag rides in the packet, so it's always known — stage it for
      // the auto-add that fires when this link's fulfilling send confirms.
      linkAutoAddTagRef.current = packet.requesterTag

      // Scale by the link's own decimals — legacy (pre-v2) links omit them and were
      // always 6-dp. formatUnits stays exact and never emits scientific notation,
      // which the downstream amount parser can't read.
      const amountStr = formatUnits(packet.amountAtomic, packet.tokenDecimals ?? 6)
      if (packet.amountAtomic > 0n) {
        // Fixed-amount link → open the RequestPay review sheet (startConfirm arms
        // the lazy prepare gate). No stored row exists for a link, so a decline
        // signals the requester directly (`source: "link"`).
        const amountLabel = `$${Number(amountStr).toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`
        paymentFlow.startConfirm({
          mode: "send",
          contact,
          amount: amountStr,
          fulfillsRequestId: packet.requestId,
          expectedRecipientAddress: packet.requesterAddress,
        })
        requestPayReachedHandoffRef.current = false
        setActiveRequestPay({
          requestId: packet.requestId,
          requesterTag: packet.requesterTag,
          requesterAddress: packet.requesterAddress,
          contact,
          amount: amountStr,
          amountLabel,
          dateLabel: formatRequestDateLabel(Date.now(), Date.now()),
          note: packet.note || undefined,
          expiryLabel: packet.expiresAt
            ? `${Math.max(1, Math.ceil((packet.expiresAt - Date.now()) / 86_400_000))} days`
            : undefined,
          localStep: null,
          source: "link",
        })
        setContactDetailVisible(false)
        setAmountFlowVisible(false)
        router.setParams({ openRequest: undefined })
        return
      }
      // "Any amount" link — the payer types the amount in the existing flow.
      paymentFlow.startAmount({
        mode: "send",
        contact,
        fulfillsRequestId: packet.requestId,
        expectedRecipientAddress: packet.requesterAddress,
      })
      setContactDetailVisible(false)
      setAmountFlowVisible(true)
      router.setParams({ openRequest: undefined })
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequestParam, rollupAddress])

  // Stored incoming request → RequestPay sheet. Task 5's Send actions (Home
  // card, pending/activity rows) route here as `?openRequestId=<id>`. A row that
  // raced to fulfilled/declined/expired elsewhere, or isn't a pending incoming
  // request, silently drops the param.
  const handledOpenRequestIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!openRequestIdParam) {
      handledOpenRequestIdRef.current = null
      return
    }
    if (handledOpenRequestIdRef.current === openRequestIdParam) return
    handledOpenRequestIdRef.current = openRequestIdParam

    void (async () => {
      const row = await RequestStorage.findById(openRequestIdParam)
      const expired = row?.expiresAt != null && Date.now() > row.expiresAt
      if (!row || row.direction !== "incoming" || row.status !== "pending" || expired) {
        router.setParams({ openRequestId: undefined })
        return
      }
      const contact: SelectedContact = {
        id: row.contactTag,
        name: row.contactTag,
        tag: row.contactTag,
        addressKind: "aztec-l2",
      }
      setSelectedContact(contact)
      openStoredRequestPay(row, contact)
      setContactDetailVisible(false)
      setAmountFlowVisible(false)
      router.setParams({ openRequestId: undefined })
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequestIdParam])

  const handleAmountFlowBack = useCallback(() => {
    paymentFlow.cancel()
    // Any-amount request link backed out before sending — drop the staged
    // requester so a later unrelated send doesn't auto-add them.
    linkAutoAddTagRef.current = null
    setAmountFlowVisible(false)
    setContactDetailVisible(true)
  }, [paymentFlow, setAmountFlowVisible, setContactDetailVisible])

  const handleContactDeposit = useCallback(() => {
    if (selectedContact?.addressKind !== "ethereum-l1") return
    // Contact-scoped entry into the Receive-from-Ethereum flow (ReceiveFromEthNative,
    // mounted on this page). The overlay-visibility effect hides the tab bar while
    // `receiveEthVisible`, so no manual tab-bar handling is needed.
    setContactDetailVisible(false)
    setSelectedContact(null)
    setReceiveEthVisible(true)
  }, [selectedContact, setContactDetailVisible, setReceiveEthVisible])

  const handleContactWithdraw = useCallback(() => {
    if (selectedContact?.addressKind !== "ethereum-l1" || !selectedContact.address) return
    const targetAddress = selectedContact.address
    const alias = selectedContact.name
    setContactDetailVisible(false)
    setSelectedContact(null)
    setTabBarHidden(false)
    router.navigate("/(tabs)/")
    requestAnimationFrame(() =>
      onWithdrawFlowStartForLinkedWallet({
        address: targetAddress,
        alias,
      }),
    )
  }, [
    onWithdrawFlowStartForLinkedWallet,
    router,
    selectedContact,
    setContactDetailVisible,
    setTabBarHidden,
  ])

  // Fired by ContactProfileSheet's "Delete contact" → confirm flow. The
  // SwiftUI side has already shown the two-stage confirmation, so by the
  // time this lands the user has committed; we just need to remove the
  // entry and close the chat. L1 contacts need the `provider` slug to
  // disambiguate same-address rows from different wallets — we recover
  // it via the contacts directory (the `id` field also encodes it, but
  // the directory row is the source of truth).
  const handleDeleteContact = useCallback(async () => {
    if (!selectedContact) return
    const addressKind = selectedContact.addressKind ?? "aztec-l2"
    const row = contactsDirectory.lookup(selectedContact.id)
    const address = selectedContact.address ?? row?.address
    if (!address) {
      logger.warn("[payments] delete contact: missing address for", selectedContact.id)
      return
    }
    try {
      await ContactStorage.get().removeEntry({
        address,
        addressKind,
        provider: addressKind === "ethereum-l1" ? row?.provider : undefined,
      })
      await contactsDirectory.refresh()
    } catch (err) {
      logger.warn("[payments] delete contact failed", err)
    } finally {
      setContactDetailVisible(false)
      setSelectedContact(null)
    }
  }, [selectedContact, contactsDirectory, setContactDetailVisible])

  const handleBridgeTxTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      const idLower = id.toLowerCase()
      const deposit = sipaRecords.find((d) => d.sipaAddress.toLowerCase() === idLower)
      if (deposit) {
        const dto = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: deposit })
        setSelectedTx(enrichTxDetailWithContact(dto, deposit.walletAddress, contactsDirectory))
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal) {
        const dto = buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal })
        setSelectedTx(enrichTxDetailWithContact(dto, withdrawal.recipient, contactsDirectory))
      }
    },
    [sipaRecords, withdrawals, contactsDirectory],
  )

  // Fires when the user taps the contact-identity hero in the tx-detail
  // sheet. In the payments tab the user is already in this contact's
  // chat (tx-detail is reached from a bridge bubble inside the chat), so
  // navigating again would be a no-op. We just close the tx-detail sheet.
  const handleTxDetailShowContact = useCallback(() => {
    setSelectedTx(null)
  }, [])

  const handleTxDetailClose = useCallback(() => {
    setSelectedTx(null)
  }, [])

  const handleOpenExplorer = useCallback((event: { nativeEvent: { url: string } }) => {
    void Linking.openURL(event.nativeEvent.url).catch((err) => {
      logger.warn("[Payments] open explorer failed:", err)
    })
  }, [])

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      <NativeNewPaymentView
        style={[StyleSheet.absoluteFill, { zIndex: 0 }]}
        visible={true}
        showBack={false}
        variant={variant}
        contacts={contactsJson}
        onContactTap={handleContactTap}
        onAddContactTap={handleInlineAddContactTap}
        onResolveTagRequest={handleResolveTagRequest}
        resolvedTag={inlineAddContact.lastResolved?.tag ?? ""}
        resolveStatus={inlineAddContact.lastResolved?.status}
        isSavingContact={inlineAddContact.isSaving}
        saveErrorMessage={inlineAddContact.saveError}
        onGoToContactsTap={() => {
          // Opened from the NewPayment landing — not a receive-entry, so back
          // returns here, not Home.
          setReceiveEntry(false)
          setContactsViewVisible(true)
        }}
        onPaymentMethodTap={(event) => {
          const id = event.nativeEvent.id
          if (variant === "receive") {
            // Receive frame's "other ways to receive" cards.
            if (id === "payment-link") {
              // Open the dedicated "Receive money via link" flow (the
              // requester-side payment-link redesign). NOT the send-side escrow
              // paylink intro sheet — that sheet is send-only ("Send payment").
              setReceiveLinkVisible(true)
            } else if (id === "ethereum-address") {
              // "From an Ethereum address" → the dedicated Receive-from-Ethereum
              // flow hosted by ReceiveFromEthNative (address → picker → amount →
              // detail). The legacy Home deposit flow is left untouched.
              setReceiveEthVisible(true)
            }
            return
          }
          if (id === "payment-link") {
            // "Send money via link" opens the escrow create form directly.
            setSendLinkVisible(true)
          } else if (id === "onchain-transfer") {
            // "To an Ethereum address" opens the withdraw recipient picker.
            // `WithdrawFlowNative` is mounted in place on this screen (send
            // variant), so open it directly via the ref — the push transitions
            // match the other in-page flows and back returns to the Send
            // landing, not Home.
            withdrawRef.current?.openSendToL1()
          } else if (id === "claim-paylink") {
            // The claim sheet now lives at the root (PaylinkClaimMount) so it
            // can also open over Home on a deeplink — open it via the context.
            openClaimManual()
          }
        }}
      />

      <NativeContactsView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={contactsViewVisible ? "auto" : "none"}
        visible={contactsViewVisible}
        contacts={contactsJson}
        onBack={() => {
          setContactsViewVisible(false)
          // Receive-entry: return to Home rather than reveal the NewPayment
          // landing that sits underneath this route.
          if (receiveEntry) {
            setReceiveEntry(false)
            router.navigate("/(tabs)")
          }
        }}
        onContactTap={(event) => {
          setContactsViewVisible(false)
          handleContactTap(event)
        }}
        onResolveTagRequest={handleContactsResolveTagRequest}
        onAddContactTap={handleContactsAddContactTap}
        resolvedTag={contactsInlineAdd.lastResolved?.tag ?? ""}
        resolveStatus={contactsInlineAdd.lastResolved?.status}
        isSavingContact={contactsInlineAdd.isSaving}
        saveErrorMessage={contactsInlineAdd.saveError}
        onShowMyCode={() => setQrVisible(true)}
      />

      {/* Shared "Share link to get paid" sheet (same as Profile / Home).
          Rendered only once the handshake link is minted; a minting/failure
          overlay covers the not-ready state. */}
      {qrVisible && handshakeQr.status === "ready" && handshakeQr.payload && (
        <NativeQRView
          style={[StyleSheet.absoluteFill, { zIndex: 102 }]}
          visible
          payload={handshakeQr.payload}
          displayLabel={qrDisplayLabel}
          onBack={() => setQrVisible(false)}
          onShare={handleQrShare}
          onCopy={handleQrCopy}
          onScanResult={(e) => handleQrScanResult(e.nativeEvent.payload)}
        />
      )}

      {qrVisible && handshakeQr.status !== "ready" && (
        <View style={[StyleSheet.absoluteFill, styles.qrPlaceholder, { zIndex: 102 }]}>
          <TouchableOpacity
            style={styles.qrPlaceholderBack}
            onPress={() => setQrVisible(false)}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Text style={styles.qrPlaceholderBackText}>Back</Text>
          </TouchableOpacity>
          {handshakeQr.status === "error" ? (
            <>
              <Text style={styles.qrPlaceholderError}>
                {handshakeQr.error ?? "Couldn't generate code — check your connection"}
              </Text>
              <TouchableOpacity style={styles.qrRetryButton} onPress={handshakeQr.retry}>
                <Text style={styles.qrRetryText}>Try again</Text>
              </TouchableOpacity>
            </>
          ) : (
            <ActivityIndicator size="large" color="#FFFFFF" />
          )}
        </View>
      )}

      <NativeAddContactSheetView
        style={[StyleSheet.absoluteFill, { zIndex: 2 }]}
        pointerEvents={addContactSheet.sheetProps.visible ? "auto" : "none"}
        {...addContactSheet.sheetProps}
      />

      <NativeContactDetailView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={contactDetailVisible ? "auto" : "none"}
        visible={contactDetailVisible}
        contact={selectedContactPayloadJson}
        messages={chatMessagesJson}
        currentUserName={currentUserName}
        currentUserHandle={currentUserHandle}
        currentUserAvatarColorHex={currentUserAvatarColors}
        onBack={() => {
          setContactDetailVisible(false)
          setSelectedContact(null)
          // Receive-entry: step back to the Contacts list, not the
          // NewPayment landing.
          if (receiveEntry) setContactsViewVisible(true)
        }}
        onSend={() => handleStartFlow("send")}
        onRequest={() => handleStartFlow("request")}
        onDeposit={handleContactDeposit}
        onWithdraw={handleContactWithdraw}
        onCancelRequest={paymentRequests.cancel}
        onCancelPayment={() => {
          // "Cancel payment" on a pending sent-transfer detail (Figma 13).
          // Reuse the existing off-chain abort: it cancels the send while it's
          // still proving (the realistic window right after the 5s hand-off).
          // An already-submitted tx is remediated from the Activity tab's
          // tx-detail (the existing on-chain replacement-cancel surface).
          paymentFlow.cancel()
        }}
        onIncomingRequestTap={handleIncomingRequestTap}
        onBridgeTxTap={handleBridgeTxTap}
        onDeleteContact={handleDeleteContact}
        onSeeAllTransactions={() => router.navigate("/activity")}
        onOpenExplorer={handleOpenExplorer}
      />

      <NativeContactAmountFlowView
        style={[StyleSheet.absoluteFill, { zIndex: 2 }]}
        pointerEvents={amountFlowVisible ? "auto" : "none"}
        visible={amountFlowVisible}
        contact={selectedContactPayloadJson}
        currentUserName={currentUserName}
        currentUserHandle={currentUserHandle}
        currentUserAvatarColorHex={currentUserAvatarColors}
        onBack={handleAmountFlowBack}
        {...paymentFlow.amountFlowProps}
      />

      <NativeRequestPayView
        style={[StyleSheet.absoluteFill, { zIndex: 3 }]}
        pointerEvents={activeRequestPay ? "auto" : "none"}
        visible={!!activeRequestPay}
        step={requestPayStep}
        requesterTag={activeRequestPay?.requesterTag ?? ""}
        amountLabel={activeRequestPay?.amountLabel ?? ""}
        dateLabel={activeRequestPay?.dateLabel ?? ""}
        note={activeRequestPay?.note ?? ""}
        expiryLabel={activeRequestPay?.expiryLabel ?? ""}
        errorMessage={paymentFlow.amountFlowProps.errorMessage}
        signing={paymentFlow.amountFlowProps.signing}
        onBack={handleRequestPayBack}
        onSendTap={paymentFlow.amountFlowProps.onConfirmTap}
        onDeclineTap={handleRequestPayDecline}
        onCancelSending={paymentFlow.amountFlowProps.onRequestLocalCancel}
        onRetry={handleRequestPayRetry}
        onFinished={handleRequestPayFinished}
      />

      <SendFundsLinkNative
        visible={sendLinkVisible}
        userTag={currentUserTag}
        onBack={() => setSendLinkVisible(false)}
        onDone={() => setSendLinkVisible(false)}
      />

      <ReceiveFromEthNative
        visible={receiveEthVisible}
        // Raw registered tag (not the "you"/handle display fallback): it derives
        // the SIPA deposit address, so an unregistered account must block rather
        // than resolve a guessy name bound to someone else.
        userTag={currentWalletIdentity.tag ?? ""}
        onClose={() => setReceiveEthVisible(false)}
      />

      <ReceiveMoneyLinkNative
        visible={receiveLinkVisible}
        // Raw registered tag (not the "you"/handle display fallback): the link
        // embeds the tag payers resolve, so an unregistered account must block.
        userTag={currentWalletIdentity.tag ?? ""}
        requesterAddress={obsidionAccount?.getAddress().toString()}
        onClose={() => setReceiveLinkVisible(false)}
      />

      {/* In-page L2→L1 withdraw flow. Mounted on the Send landing only (the
          "To an Ethereum address" card is send-only); opened imperatively via
          `withdrawRef.openSendToL1()`. Reports its own active state through
          `onActiveChange`, which the tab-bar effect above maps to the bottom
          bar. Mirrors the Home-tab mount — recipient picker → wallet picker →
          amount → confirm → sending → detail, all as absoluteFill overlays. */}
      {variant === "send" && (
        <WithdrawFlowNative
          ref={withdrawRef}
          balance={l2BoldBalance}
          recentWallets={recentWithdrawWallets}
          currentUserName={currentUserName}
          currentUserHandle={currentUserHandle}
          // This mount lives on the Send tab (off the default Home tab), so the
          // "Connect your mobile wallet" deep-link return must be routed back
          // here — a bare zkmoney:// return otherwise lands on Home.
          returnRoute="/payments"
          onActiveChange={setWithdrawActive}
          onRecentWalletsChanged={handleRecentWalletsChanged}
        />
      )}

      <NativeTxDetailView
        style={[StyleSheet.absoluteFill, { zIndex: 3 }]}
        pointerEvents={selectedTx !== null ? "auto" : "none"}
        detail={selectedTx ? JSON.stringify(selectedTx) : ""}
        onClose={handleTxDetailClose}
        onOpenExplorer={handleOpenExplorer}
        onRefund={handleRefund}
        onShowContact={handleTxDetailShowContact}
      />

      <RefundProgressOverlay />
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0B0B0B",
  },
  qrPlaceholder: {
    backgroundColor: "#070707",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
  },
  qrPlaceholderBack: {
    position: "absolute",
    top: 60,
    left: 20,
  },
  qrPlaceholderBackText: {
    color: "rgba(255,255,255,0.7)",
    fontFamily: "Inter-Regular",
    fontSize: 16,
  },
  qrPlaceholderError: {
    color: "rgba(255,255,255,0.85)",
    fontFamily: "Inter-Regular",
    fontSize: 15,
    textAlign: "center",
    marginBottom: 20,
  },
  qrRetryButton: {
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  qrRetryText: {
    color: "#FFFFFF",
    fontFamily: "Inter-Regular",
    fontSize: 16,
    fontWeight: "600",
  },
})
