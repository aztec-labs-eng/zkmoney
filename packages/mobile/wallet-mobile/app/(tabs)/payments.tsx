import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Linking, StyleSheet, View } from "react-native"
import {
  useAccountContext,
  useAztecContext,
  useBalance,
  useTransactions,
  useAssetContext,
  useTokenAction,
  TagService,
  normalizeTag,
  ContactStorage,
} from "@obsidion/front-core"
import { useLocalSearchParams, useRouter } from "expo-router"
import { ENS_GATEWAY_URL } from "../../src/config"
import {
  NativeNewPaymentView,
  NativeOnchainTransferSheetView,
  NativeAddContactSheetView,
  NativePaymentLinkIntroSheetView,
  NativeContactsView,
  NativeContactDetailView,
  NativeContactAmountFlowView,
  NativeTxDetailView,
  type NativeContactPayload,
  type NativeContactTapPayload,
  type NativeTxDetailDTO,
} from "../../modules/native-ui"
import { buildBridgeTxDetailDTO } from "../../src/platform/bridge"
import { SendFundsLinkNative } from "../../src/components/SendFundsLinkNative"
import { ClaimPaylinkNative } from "../../src/components/ClaimPaylinkNative"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { useCurrentWalletIdentity } from "../../src/profile/useUserProfile"
import { avatarColorsForTag } from "../../src/utils/avatarColors"
import {
  buildChatMessages,
  buildNativeContactPayload,
  type SelectedContact,
} from "../../src/utils/paymentsChat"
import { useOverlayVisibility, useTabBarFocusReset } from "../../src/hooks/useOverlayVisibility"
import { useContactsDirectory } from "../../src/hooks/useContactsDirectory"
import { useAddContactSheet } from "../../src/hooks/useAddContactSheet"
import { useInlineAddContact } from "../../src/hooks/useInlineAddContact"
import { usePaymentRequests } from "../../src/hooks/usePaymentRequests"
import { usePaymentFlow } from "../../src/hooks/usePaymentFlow"
import { asyncStorageAdapter } from "../../src/platform"
import {
  DepositStorage,
  type DepositRecord,
  WithdrawalStorage,
  type WithdrawalRecord,
} from "@obsidion/front-core"

const paymentsDepositStore = DepositStorage.get(asyncStorageAdapter)
const paymentsWithdrawalStore = WithdrawalStorage.get(asyncStorageAdapter)

export default function PaymentsTab() {
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress, obsidionWallet } = useAztecContext()
  const { usdcAsset } = useBalance()
  const { tokenService, loadAssets } = useAssetContext()
  const { sendToken } = useTokenAction(tokenService)
  const { refresh: refreshTransactions, transactions } = useTransactions(obsidionAccount)
  const {
    onDepositFlowStart,
    onWithdrawFlowStart,
    onWithdrawFlowStartForLinkedWallet,
    setTabBarHidden,
  } = useBottomSheet()
  const router = useRouter()
  const contactsDirectory = useContactsDirectory()
  const { contactsJson } = contactsDirectory

  const tagService = useMemo(() => new TagService(ENS_GATEWAY_URL), [])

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

  const addContactSheet = useAddContactSheet({
    rollupAddress,
    tagService,
    addContact,
    getContacts,
    refreshContacts: contactsDirectory.refresh,
  })

  // Inline add-contact pipeline used by NewPayment's "Add @<tag> as a new
  // contact" CTA — same resolve+save as `addContactSheet`, but no sheet:
  // we run it on tap and jump straight into the new contact's chat on
  // success. `addContactSheet` is still used by the full ContactsView page.
  const inlineAddContact = useInlineAddContact({
    rollupAddress,
    tagService,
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

  // ─── Page-owned UI state (cross-hook) ───────────────────────────────────

  const [selectedContact, setSelectedContact] = useState<SelectedContact | null>(null)
  const [contactsViewVisible, setContactsViewVisible] = useState(false)
  const [contactDetailVisible, setContactDetailVisible] = useOverlayVisibility()
  const [amountFlowVisible, setAmountFlowVisible] = useOverlayVisibility()
  const [paymentLinkIntroVisible, setPaymentLinkIntroVisible] = useState(false)
  const [sendLinkVisible, setSendLinkVisible] = useOverlayVisibility()
  const [claimPaylinkVisible, setClaimPaylinkVisible] = useOverlayVisibility()
  const [onchainTransferVisible, setOnchainTransferVisible] = useState(false)
  const [deposits, setDeposits] = useState<DepositRecord[]>(() => paymentsDepositStore.list())
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>(() =>
    paymentsWithdrawalStore.list(),
  )
  const [selectedTx, setSelectedTx] = useState<NativeTxDetailDTO | null>(null)
  const onchainTransferHandoffRef = useRef(false)

  useTabBarFocusReset(
    contactDetailVisible ||
      amountFlowVisible ||
      sendLinkVisible ||
      paymentLinkIntroVisible ||
      claimPaylinkVisible ||
      onchainTransferVisible,
  )

  const paymentsOverlayHidesTabBar =
    contactDetailVisible ||
    amountFlowVisible ||
    sendLinkVisible ||
    paymentLinkIntroVisible ||
    claimPaylinkVisible ||
    onchainTransferVisible ||
    addContactSheet.sheetProps.visible ||
    selectedTx !== null

  useEffect(() => {
    setTabBarHidden(paymentsOverlayHidesTabBar)
    return () => setTabBarHidden(false)
  }, [paymentsOverlayHidesTabBar, setTabBarHidden])

  const paymentRequests = usePaymentRequests()
  const { requests } = paymentRequests

  useEffect(() => {
    let cancelled = false
    void paymentsDepositStore.load().then(() => {
      if (!cancelled) setDeposits(paymentsDepositStore.list())
    })
    const unsubscribe = paymentsDepositStore.onListChanged((records) => {
      if (!cancelled) setDeposits(records)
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
  const searchParams = useLocalSearchParams<{ openTag?: string }>()
  const openTagParam = searchParams.openTag
  // Guard against handling the same param twice (StrictMode double-invoke,
  // re-renders before the param clears, etc.).
  const handledOpenTagRef = useRef<string | null>(null)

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
        const result = await tagService.resolveL2(bareTag, rollupAddress ?? "")
        if ("retired" in result) {
          console.warn("[payments] qr-scan: tag not found", bareTag)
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
          console.warn("[payments] qr-scan: addContact failed", response.errors)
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
        console.warn("[payments] qr-scan handoff failed", err)
      } finally {
        router.setParams({ openTag: undefined })
      }
    })()
    // We intentionally narrow to `openTagParam` — the other deps are
    // stable for this hook's lifetime and including them would cause
    // double-runs on every re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTagParam])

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
          bridge: { deposits, withdrawals },
          paylinks: [],
        }),
      ),
    [selectedContact, transactions, requests, deposits, withdrawals],
  )

  // ─── Send / Request flow ────────────────────────────────────────────────

  const onSendComplete = useCallback(() => {
    // Close the amount-entry sheet but keep `selectedContact` so the user
    // lands back on `ContactDetail` for the same contact — they can see
    // the new transaction appear in the chat history. Previously this
    // also cleared `selectedContact` and hid `ContactDetail`, which
    // bounced the user all the way back to the NewPayment root.
    setAmountFlowVisible(false)
    setContactDetailVisible(true)
  }, [setAmountFlowVisible, setContactDetailVisible])

  const onRequestComplete = useCallback(() => {
    setAmountFlowVisible(false)
    setContactDetailVisible(true)
  }, [setAmountFlowVisible, setContactDetailVisible])

  const paymentFlow = usePaymentFlow({
    obsidionAccount,
    usdcAsset,
    tokenService,
    sendToken,
    rollupAddress,
    tagService,
    refreshTransactions,
    loadAssets,
    addOutgoingRequest: paymentRequests.addOutgoing,
    onSendComplete,
    onRequestComplete,
    senderTag: currentWalletIdentity.tag,
    // Off-chain Cancel surface. Without this prop,
    // `paymentFlow.cancel()` falls into the no-wallet fallback that just
    // clears UI state — proving keeps running and the proven tx submits.
    wallet: obsidionWallet,
  })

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

  const handleStartFlow = useCallback(
    (mode: "send" | "request") => {
      if (!selectedContact) return
      paymentFlow.startAmount({ mode, contact: selectedContact })
      setContactDetailVisible(false)
      setAmountFlowVisible(true)
    },
    [paymentFlow, selectedContact, setContactDetailVisible, setAmountFlowVisible],
  )

  const handleAcceptRequest = useCallback(
    async (event: { nativeEvent: { id: string } }) => {
      const target = paymentRequests.findById(event.nativeEvent.id)
      if (!target || !selectedContact) return
      // Pre-fill the send flow with the requested amount and jump straight
      // into the confirm step. The bubble's status stays `pending` until the
      // send completes successfully (status update is wired in a follow-up
      // when we know the tx-hash → request-id mapping).
      paymentFlow.startConfirm({
        mode: "send",
        contact: selectedContact,
        amount: target.amount.toString(),
      })
      setContactDetailVisible(false)
      setAmountFlowVisible(true)
    },
    [paymentFlow, paymentRequests, selectedContact, setContactDetailVisible, setAmountFlowVisible],
  )

  const handleAmountFlowBack = useCallback(() => {
    paymentFlow.cancel()
    setAmountFlowVisible(false)
    setContactDetailVisible(true)
  }, [paymentFlow, setAmountFlowVisible, setContactDetailVisible])

  const openOnchainTransferSheet = useCallback(() => {
    setOnchainTransferVisible(true)
    setTabBarHidden(true)
  }, [setTabBarHidden])

  const dismissOnchainTransferSheet = useCallback(() => {
    setOnchainTransferVisible(false)
    if (onchainTransferHandoffRef.current) {
      onchainTransferHandoffRef.current = false
      return
    }
    setTabBarHidden(false)
  }, [setTabBarHidden])

  const handleOnchainDeposit = useCallback(() => {
    onchainTransferHandoffRef.current = true
    setOnchainTransferVisible(false)
    setTabBarHidden(false)
    router.navigate("/(tabs)/")
    requestAnimationFrame(() => onDepositFlowStart())
  }, [onDepositFlowStart, router, setTabBarHidden])

  const handleOnchainWithdraw = useCallback(() => {
    onchainTransferHandoffRef.current = true
    setOnchainTransferVisible(false)
    setTabBarHidden(false)
    router.navigate("/(tabs)/")
    requestAnimationFrame(() => onWithdrawFlowStart())
  }, [onWithdrawFlowStart, router, setTabBarHidden])

  const handleContactDeposit = useCallback(() => {
    if (selectedContact?.addressKind !== "ethereum-l1") return
    setContactDetailVisible(false)
    setSelectedContact(null)
    setTabBarHidden(false)
    router.navigate("/(tabs)/")
    requestAnimationFrame(() => onDepositFlowStart())
  }, [onDepositFlowStart, router, selectedContact, setContactDetailVisible, setTabBarHidden])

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

  const handleBridgeTxTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      const idLower = id.toLowerCase()
      const deposit = deposits.find((d) => d.depositAddress.toLowerCase() === idLower)
      if (deposit) {
        setSelectedTx(buildBridgeTxDetailDTO({ kind: "deposit", record: deposit }))
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal) {
        setSelectedTx(buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal }))
      }
    },
    [deposits, withdrawals],
  )

  const handleTxDetailClose = useCallback(() => {
    setSelectedTx(null)
  }, [])

  const handleOpenExplorer = useCallback((event: { nativeEvent: { url: string } }) => {
    void Linking.openURL(event.nativeEvent.url).catch((err) => {
      console.warn("[Payments] open explorer failed:", err)
    })
  }, [])

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      <NativeNewPaymentView
        style={[StyleSheet.absoluteFill, { zIndex: 0 }]}
        visible={true}
        showBack={false}
        contacts={contactsJson}
        onContactTap={handleContactTap}
        onAddContactTap={handleInlineAddContactTap}
        onResolveTagRequest={handleResolveTagRequest}
        resolvedTag={inlineAddContact.lastResolved?.tag ?? ""}
        resolveStatus={inlineAddContact.lastResolved?.status}
        isSavingContact={inlineAddContact.isSaving}
        saveErrorMessage={inlineAddContact.saveError}
        onGoToContactsTap={() => setContactsViewVisible(true)}
        onPaymentMethodTap={(event) => {
          const id = event.nativeEvent.id
          if (id === "payment-link") {
            // Show the intro bottom-sheet over NewPayment. The user picks
            // "Send payment" (or dismisses) from there; only then does the
            // full-screen `SendFundsLinkNative` modal open at the amount step.
            setPaymentLinkIntroVisible(true)
          } else if (id === "onchain-transfer") {
            openOnchainTransferSheet()
          } else if (id === "claim-paylink") {
            setClaimPaylinkVisible(true)
          }
        }}
      />

      <NativeOnchainTransferSheetView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={onchainTransferVisible ? "auto" : "none"}
        visible={onchainTransferVisible}
        onDismiss={dismissOnchainTransferSheet}
        onDepositTap={handleOnchainDeposit}
        onWithdrawTap={handleOnchainWithdraw}
      />

      <NativeContactsView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={contactsViewVisible ? "auto" : "none"}
        visible={contactsViewVisible}
        contacts={contactsJson}
        onBack={() => setContactsViewVisible(false)}
        onContactTap={(event) => {
          setContactsViewVisible(false)
          handleContactTap(event)
        }}
        onAddContactTap={() => addContactSheet.open()}
      />

      <NativeAddContactSheetView
        style={[StyleSheet.absoluteFill, { zIndex: 2 }]}
        pointerEvents={addContactSheet.sheetProps.visible ? "auto" : "none"}
        {...addContactSheet.sheetProps}
      />

      <NativePaymentLinkIntroSheetView
        style={[StyleSheet.absoluteFill, { zIndex: 2 }]}
        pointerEvents={paymentLinkIntroVisible ? "auto" : "none"}
        visible={paymentLinkIntroVisible}
        onDismiss={() => setPaymentLinkIntroVisible(false)}
        onSendPayment={() => {
          setPaymentLinkIntroVisible(false)
          setSendLinkVisible(true)
        }}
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
        }}
        onSend={() => handleStartFlow("send")}
        onRequest={() => handleStartFlow("request")}
        onDeposit={handleContactDeposit}
        onWithdraw={handleContactWithdraw}
        onCancelRequest={paymentRequests.cancel}
        onAcceptRequest={handleAcceptRequest}
        onDeclineRequest={paymentRequests.decline}
        onBridgeTxTap={handleBridgeTxTap}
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

      <SendFundsLinkNative
        visible={sendLinkVisible}
        onBack={() => setSendLinkVisible(false)}
        onDone={() => setSendLinkVisible(false)}
      />

      <ClaimPaylinkNative
        visible={claimPaylinkVisible}
        onBack={() => setClaimPaylinkVisible(false)}
        onDone={() => setClaimPaylinkVisible(false)}
      />

      <NativeTxDetailView
        style={[StyleSheet.absoluteFill, { zIndex: 3 }]}
        pointerEvents={selectedTx !== null ? "auto" : "none"}
        detail={selectedTx ? JSON.stringify(selectedTx) : ""}
        onClose={handleTxDetailClose}
        onOpenExplorer={handleOpenExplorer}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0B0B0B",
  },
})
