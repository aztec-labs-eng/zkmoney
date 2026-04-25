import React, { useCallback, useEffect, useRef, useState } from "react"
import { Alert, StyleSheet, View } from "react-native"
import {
  useAccountContext,
  useAztecContext,
  useBalance,
  useTransactions,
  useAssetContext,
  useTokenAction,
  Token as TokenSDK,
  TransactionService,
  getEstTime,
  ASSET_CONSTANTS,
  Transaction,
  TagService,
  normalizeTag,
  AddressBookStorage,
} from "@obsidion/front-core"
import { QueueStatus, ContractService } from "@obsidion/sdk"
import { useFocusEffect } from "expo-router"

import { useRouter } from "expo-router"
import { ENS_GATEWAY_URL, SENDER_DISCOVERY_URL } from "../../src/config"
import { announceTransfer } from "../../src/utils/senderDiscovery"
import { TEST_CONTACTS } from "../../src/utils/seedTestTags"
import { provingProgress } from "@aztec/pxe/proving-progress"
import {
  NativeNewPaymentView,
  NativeAddContactSheetView,
  NativeContactsView,
  NativeContactPaymentHistoryView,
  NativeSendFundsContactView,
} from "../../modules/native-ui"
import { SendFundsLinkNative } from "../../src/components/SendFundsLinkNative"
import { ClaimPaylinkNative } from "../../src/components/ClaimPaylinkNative"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"

type SendStep = "amount" | "confirm" | "sending" | "success" | "failed"

interface SelectedContact {
  id: string
  name: string
  tag: string
}

interface DirectoryContact {
  id: string // bare tag (without @ or .zk.money)
  name: string
  /** Display tag (e.g. "@cyphergirl.zk.money") shown in the sheet. */
  displayTag: string
  /** L2 address — pre-resolved so directory taps can skip TagService. Fake
   *  but valid-shaped so AddressBookStorage.addEntry accepts it. */
  address: string
}

/// Hardcoded sample directory rendered in the AddContactSheet's "Not in your
/// contacts" section. Tapping one adds it to AddressBookStorage directly.
/// Excludes tags already seeded as saved contacts (maria/theo/simply-jack).
const SAMPLE_DIRECTORY: DirectoryContact[] = [
  {
    id: "cyphergirl",
    name: "Cypher Girl",
    displayTag: "@cyphergirl.zk.money",
    address: "0x2f82f6d3a14a72c3a0b2e1c8d9b4e7f5a6c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f",
  },
  {
    id: "zk.niall",
    name: "Niall",
    displayTag: "@zk.niall.zk.money",
    address: "0x3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b",
  },
  {
    id: "porcorosso",
    name: "Porco Rosso",
    displayTag: "@porcorosso.zk.money",
    address: "0x4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c",
  },
  {
    id: "ultrahonk",
    name: "Ultra Honk",
    displayTag: "@ultrahonk.zk.money",
    address: "0x5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d",
  },
  {
    id: "michaelliot",
    name: "Michael",
    displayTag: "@michaelliot.zk.money",
    address: "0x6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e",
  },
  {
    id: "zk.maria",
    name: "Maria T",
    displayTag: "@zk.maria.zk.money",
    address: "0x7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f",
  },
]

export default function PaymentsTab() {
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress } = useAztecContext()
  const { usdcAsset } = useBalance()
  const { tokenService, loadAssets } = useAssetContext()
  const { sendToken } = useTokenAction(tokenService)
  const { refresh: refreshTransactions, transactions } = useTransactions(obsidionAccount)
  const { setTabBarHidden, setSheetVisible } = useBottomSheet()
  const router = useRouter()

  // ─── Contact list + add-contact state ────────────────────────────────────

  const [contactsJson, setContactsJson] = useState("[]")
  const [addContactState, setAddContactState] = useState("idle")
  const [addContactError, setAddContactError] = useState("")
  const [addContactSheetVisible, setAddContactSheetVisibleRaw] = useState(false)
  const [addContactSheetInitialTag, setAddContactSheetInitialTag] = useState("")
  const [contactsViewVisible, setContactsViewVisibleRaw] = useState(false)

  const refreshContacts = useCallback(async () => {
    const addressBook = AddressBookStorage.get()
    const entries = await addressBook.getEntries()
    const mapped = entries
      .filter((e) => e.tag)
      .map((e) => ({
        id: e.tag!,
        name: e.name,
        tag: `@${e.tag}.zk.money`,
      }))
    setContactsJson(JSON.stringify(mapped))
  }, [])

  // Seed the address book + refresh on mount. Idempotent — Home owns the same
  // seeder, but having it here too means cold-starting on Payments works.
  useEffect(() => {
    const seedAndLoad = async () => {
      const addressBook = AddressBookStorage.get()
      await addressBook.initialize()
      const testContacts = [
        {
          name: "Maria Teixeira",
          tag: "maria",
          address: "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138",
        },
        {
          name: "Theo",
          tag: "theo",
          address: "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12",
        },
        {
          name: "Simply Jack",
          tag: "simply-jack",
          address: "0x2393af26aa7ac639592ba4464e41ee8d28e2f138d186380922a740206fb38b4d",
        },
      ]
      for (const contact of testContacts) {
        const existing = await addressBook.findByTag(contact.tag)
        if (!existing) {
          try {
            await addressBook.addEntry(contact)
          } catch {}
        }
      }
      await refreshContacts()
    }
    seedAndLoad().catch(console.warn)
  }, [refreshContacts])

  useFocusEffect(
    useCallback(() => {
      refreshContacts().catch(console.warn)
    }, [refreshContacts]),
  )

  // Directory entries that aren't already saved. Recomputes whenever the
  // user adds one (so it disappears from the directory section).
  const directoryContactsJson = React.useMemo(() => {
    const savedTags = new Set<string>()
    try {
      const saved = JSON.parse(contactsJson) as Array<{ id: string }>
      for (const s of saved) savedTags.add(s.id)
    } catch {}
    return JSON.stringify(
      SAMPLE_DIRECTORY.filter((d) => !savedTags.has(d.id)).map((d) => ({
        id: d.id,
        name: d.name,
        tag: d.displayTag,
      })),
    )
  }, [contactsJson])

  /** Tap on a directory entry — add directly to AddressBookStorage using the
   *  hardcoded address. Skips TagService.resolveL2. */
  const handleDirectoryTap = useCallback(
    async (event: { nativeEvent: { id: string; name: string; tag: string } }) => {
      const { id } = event.nativeEvent
      const entry = SAMPLE_DIRECTORY.find((d) => d.id === id)
      if (!entry) return

      try {
        const addressBook = AddressBookStorage.get()
        const existing = await addressBook.findByTag(entry.id)
        if (!existing) {
          await addressBook.addEntry({ name: entry.name, tag: entry.id, address: entry.address })
        }
        await refreshContacts()
        setAddContactSheetVisibleRaw(false)
      } catch (err) {
        console.warn("[payments] directory add failed:", err)
      }
    },
    [refreshContacts],
  )

  const handleAddContact = useCallback(
    async (event: { nativeEvent: { tag: string; name: string } }) => {
      const tag = normalizeTag(event.nativeEvent.tag)
      if (!tag) return

      const contactName = event.nativeEvent.name?.trim() || tag

      setAddContactState("resolving")
      setAddContactError("")

      try {
        const addressBook = AddressBookStorage.get()
        const existing = await addressBook.findByTag(tag)
        if (existing) {
          setAddContactState("error")
          setAddContactError(`@${tag}.zk.money is already in your contacts`)
          return
        }

        const tagService = new TagService(ENS_GATEWAY_URL)
        const result = await tagService.resolveL2(tag, rollupAddress ?? "")

        if ("retired" in result) {
          setAddContactState("error")
          setAddContactError(`Tag retired — now @${result.successor}.zk.money`)
          return
        }

        await addressBook.addEntry({ name: contactName, tag, address: result.l2Address })
        await refreshContacts()

        setAddContactState("success")
        setAddContactSheetVisibleRaw(false)
        setTimeout(() => setAddContactState("idle"), 2000)
      } catch (err) {
        setAddContactState("error")
        setAddContactError(err instanceof Error ? err.message : "Could not resolve tag")
      }
    },
    [rollupAddress, refreshContacts],
  )

  // ─── Overlay flows ───────────────────────────────────────────────────────

  const [contactHistoryVisible, setContactHistoryVisible] = useState(false)
  const [sendContactVisible, setSendContactVisible] = useState(false)
  const [sendLinkVisible, setSendLinkVisible] = useState(false)
  const [claimPaylinkVisible, setClaimPaylinkVisible] = useState(false)

  // Single source of truth: hide the tab bar whenever any overlay is open
  // OR the contacts list is open over the Payments root. Restored on every
  // close. Cleans up when the tab loses focus so we don't leak a hidden tab
  // bar to other tabs.
  const anyOverlayOpen =
    contactHistoryVisible ||
    sendContactVisible ||
    sendLinkVisible ||
    claimPaylinkVisible ||
    contactsViewVisible

  useEffect(() => {
    setTabBarHidden(anyOverlayOpen)
  }, [anyOverlayOpen, setTabBarHidden])

  useFocusEffect(
    useCallback(() => {
      return () => {
        // Leaving the Payments tab — make sure the tab bar comes back for
        // whichever tab the user is heading to.
        setTabBarHidden(false)
      }
    }, [setTabBarHidden]),
  )

  // ─── Send flow state ─────────────────────────────────────────────────────

  const [sendStep, setSendStep] = useState<SendStep>("amount")
  const [selectedContact, setSelectedContact] = useState<SelectedContact | null>(null)
  const [enteredAmount, setEnteredAmount] = useState("")
  const [sendError, setSendError] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    const handleStageStart = ({ stage, startTime }: { stage: string; startTime: number }) => {
      setProvingStage(stage)
      provingStartRef.current = startTime
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      provingTimerRef.current = setInterval(() => {
        setProvingElapsed(Math.floor((Date.now() - provingStartRef.current) / 1000))
      }, 1000)
    }

    const handleStageComplete = ({ stage }: { stage: string }) => {
      if (stage === "mining") {
        setProvingStage("")
        if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      }
    }

    const handleReset = () => {
      setProvingStage("")
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }

    provingProgress.on("stage-start", handleStageStart)
    provingProgress.on("stage-complete", handleStageComplete)
    provingProgress.on("reset", handleReset)

    return () => {
      provingProgress.off("stage-start", handleStageStart)
      provingProgress.off("stage-complete", handleStageComplete)
      provingProgress.off("reset", handleReset)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }
  }, [])

  // ─── Contact-history transactions feed ───────────────────────────────────

  const contactTransactionsJson = React.useMemo(() => {
    if (!selectedContact) return "[]"
    const normalized = normalizeTag(selectedContact.tag)
    const contactAddress = TEST_CONTACTS.find((c) => c.tag === normalized)?.l2Address
    if (!contactAddress) return "[]"

    const filtered = transactions.filter((tx: Transaction) => {
      if (!("token" in tx) || !tx.token) return false
      const isSend = tx.action === "send"
      const toAddr = isSend && "to" in tx ? (tx as any).to : undefined
      const fromAddr = !isSend && "from" in tx ? (tx as any).from : undefined
      return toAddr === contactAddress || fromAddr === contactAddress
    })

    return JSON.stringify(
      filtered.map((tx: Transaction) => ({
        id: (tx as any).txHash || (tx as any).queueId || String(tx.timestamp),
        type: tx.action === "send" ? "sent" : "received",
        label: selectedContact.name,
        amount: (tx as any).token?.amount ?? 0,
        symbol: (tx as any).token?.symbol ?? "USDC",
        price: (tx as any).token?.price ?? 1,
        timestamp: tx.timestamp,
        status: tx.status,
      })),
    )
  }, [selectedContact, transactions])

  // ─── Handlers ────────────────────────────────────────────────────────────

  const handleContactTap = useCallback(
    (event: { nativeEvent: { id: string; name: string; tag: string } }) => {
      const { id, name, tag } = event.nativeEvent
      setSelectedContact({ id, name, tag })
      setContactsViewVisibleRaw(false)
      setContactHistoryVisible(true)
    },
    [setContactHistoryVisible],
  )

  const handleContactHistoryBack = useCallback(() => {
    setContactHistoryVisible(false)
  }, [setContactHistoryVisible])

  const handleContactHistorySend = useCallback(() => {
    setContactHistoryVisible(false)
    setSendStep("amount")
    setEnteredAmount("")
    setSendError("")
    setSendContactVisible(true)
  }, [setContactHistoryVisible, setSendContactVisible])

  const handleAmountEntered = useCallback((event: { nativeEvent: { amount: string } }) => {
    const { amount } = event.nativeEvent
    setEnteredAmount(amount)
    setSendStep("confirm")
  }, [])

  const handleSendBack = useCallback(() => {
    if (sendStep === "confirm") {
      setSendStep("amount")
    } else {
      setSendContactVisible(false)
      setContactHistoryVisible(true)
    }
  }, [sendStep, setSendContactVisible, setContactHistoryVisible])

  const handleSendDone = useCallback(async () => {
    setSendContactVisible(false)
    setSendStep("amount")
    setSelectedContact(null)
    setEnteredAmount("")
    setSendError("")
    refreshTransactions()

    const usdc = ASSET_CONSTANTS.USDC
    const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")
    if (usdcAddr) {
      loadAssets({
        bypassLoadingCheck: true,
        tokensToUpdateBalance: [
          {
            address: usdcAddr.toString(),
            symbol: usdc.symbol,
            decimals: usdc.decimals,
            name: usdc.name,
          },
        ],
      })
    }
  }, [refreshTransactions, loadAssets, setSendContactVisible])

  const handleRetry = useCallback(() => {
    setSendStep("confirm")
    setSendError("")
  }, [])

  const handleConfirmSend = useCallback(async () => {
    if (!usdcAsset || !obsidionAccount || !tokenService || !selectedContact) {
      Alert.alert("Error", "Account, token, or token service not available")
      return
    }

    setSendStep("sending")
    setSendError("")

    const transactionService = TransactionService.getInstance()
    let queueId: string | undefined

    try {
      queueId = await transactionService.startTrackingTx(
        "send",
        await getEstTime(240000),
        tokenService,
      )

      const token: TokenSDK = {
        address: usdcAsset.address,
        name: usdcAsset.name,
        symbol: usdcAsset.symbol,
        decimals: usdcAsset.decimals,
      }

      const tagService = new TagService(ENS_GATEWAY_URL)
      const resolveResult = await tagService.resolveL2(selectedContact.tag, rollupAddress ?? "")
      if ("retired" in resolveResult) {
        Alert.alert(
          "Tag Changed",
          `@${selectedContact.tag}.zk.money has been changed to @${resolveResult.successor}.zk.money. Please update your contact.`,
        )
        setSendStep("failed")
        setSendError("Recipient tag is no longer active")
        return
      }
      const recipientAddress = resolveResult.l2Address

      const result = await sendToken(token, recipientAddress, enteredAmount)

      if (result) {
        const txHash = await result.txHash

        if (txHash && queueId) {
          transactionService.recordTransaction(queueId, txHash, "send", {
            token: {
              address: usdcAsset.address,
              name: usdcAsset.name,
              symbol: usdcAsset.symbol,
              decimals: usdcAsset.decimals,
              logo: usdcAsset.logo,
              amount: parseFloat(enteredAmount),
              price: usdcAsset.price,
            },
            recipient: recipientAddress,
          })
        }

        await result.txPromise
        provingProgress.emitStageComplete("mining")

        if (SENDER_DISCOVERY_URL && resolveResult.taggingPublicKey) {
          const myAddress = obsidionAccount.getAddress().toString()
          announceTransfer(
            myAddress,
            recipientAddress,
            resolveResult.taggingPublicKey,
            SENDER_DISCOVERY_URL,
          ).catch((err) => console.warn("[SenderDiscovery] Announcement failed:", err))
        }

        if (queueId) {
          transactionService.completeTransaction(queueId, QueueStatus.SUCCESS, txHash)
        }

        setSendStep("success")
        setTimeout(handleSendDone, 2000)
      } else {
        provingProgress.emitReset()
        if (queueId) {
          transactionService.completeTransaction(queueId, QueueStatus.FAILED, "Send returned null")
        }
        setSendError("Transaction returned no result")
        setSendStep("failed")
      }
    } catch (error) {
      console.error(
        "Send transaction error:",
        error instanceof Error ? error.message : error,
        error instanceof Error ? error.stack : "",
        (error as any)?.rawAssertionPayload
          ? JSON.stringify((error as any).rawAssertionPayload)
          : "",
      )
      provingProgress.emitReset()
      if (queueId) {
        transactionService.completeTransaction(
          queueId,
          QueueStatus.FAILED,
          error instanceof Error ? error.message : "Unknown error",
        )
      }
      setSendError(error instanceof Error ? error.message : "Unknown error")
      setSendStep("failed")
    }
  }, [
    usdcAsset,
    obsidionAccount,
    tokenService,
    selectedContact,
    enteredAmount,
    rollupAddress,
    sendToken,
    handleSendDone,
  ])

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      <NativeNewPaymentView
        style={[StyleSheet.absoluteFill, { zIndex: 0 }]}
        visible={true}
        showBack={false}
        contacts={contactsJson}
        onContactTap={handleContactTap}
        onAddContactTap={(event) => {
          setAddContactError("")
          setAddContactSheetInitialTag(event.nativeEvent.tag)
          setAddContactSheetVisibleRaw(true)
        }}
        onGoToContactsTap={() => setContactsViewVisibleRaw(true)}
        onPaymentMethodTap={(event) => {
          const id = event.nativeEvent.id
          if (id === "payment-link") {
            setSendLinkVisible(true)
          } else if (id === "claim-paylink") {
            setClaimPaylinkVisible(true)
          } else if (id === "send-to-l1") {
            // WithdrawFlow lives on Home; route the user there. Lifting the
            // withdraw ref to a shared context is a follow-up.
            router.navigate("/(tabs)/")
          }
        }}
        onDepositTap={() => {
          // The Add Funds sheet (deposit entry) is mounted at the (tabs)
          // layout level via BottomSheetContext, reachable from any tab.
          setSheetVisible(true)
        }}
      />

      <NativeContactsView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={contactsViewVisible ? "auto" : "none"}
        visible={contactsViewVisible}
        contacts={contactsJson}
        onBack={() => setContactsViewVisibleRaw(false)}
        onContactTap={(event) => {
          setContactsViewVisibleRaw(false)
          handleContactTap(event)
        }}
        onAddContactTap={() => {
          setAddContactError("")
          setAddContactSheetInitialTag("")
          setAddContactSheetVisibleRaw(true)
        }}
      />

      <NativeAddContactSheetView
        style={[StyleSheet.absoluteFill, { zIndex: 2 }]}
        pointerEvents={addContactSheetVisible ? "auto" : "none"}
        visible={addContactSheetVisible}
        initialTag={addContactSheetInitialTag}
        isResolving={addContactState === "resolving"}
        errorMessage={addContactError}
        savedContacts={contactsJson}
        directoryContacts={directoryContactsJson}
        onDismiss={() => {
          setAddContactSheetVisibleRaw(false)
          setAddContactError("")
        }}
        onContactTap={(event) => {
          // User tapped a saved contact in the sheet — close + open history.
          setAddContactSheetVisibleRaw(false)
          handleContactTap(event)
        }}
        onDirectoryTap={handleDirectoryTap}
        onScanTap={() => {
          // QR scanner currently lives on Home; route there. Wiring a shared
          // scanner is a follow-up.
          setAddContactSheetVisibleRaw(false)
          router.navigate("/(tabs)/")
        }}
        onSubmit={handleAddContact}
        onPaymentLinkTap={() => {
          setAddContactSheetVisibleRaw(false)
          setSendLinkVisible(true)
        }}
        onOnchainTransferTap={() => {
          setAddContactSheetVisibleRaw(false)
          setSheetVisible(true)
        }}
      />

      <NativeContactPaymentHistoryView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={contactHistoryVisible ? "auto" : "none"}
        visible={contactHistoryVisible}
        contactName={selectedContact?.name ?? ""}
        contactTag={selectedContact?.tag ?? ""}
        transactions={contactTransactionsJson}
        onBack={handleContactHistoryBack}
        onSend={handleContactHistorySend}
        onRequest={() => Alert.alert("Coming soon", "Request payment is not yet wired up")}
        onMoreTap={() => Alert.alert("More", "More actions coming soon")}
      />

      <NativeSendFundsContactView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={sendContactVisible ? "auto" : "none"}
        visible={sendContactVisible}
        contactName={selectedContact?.name ?? ""}
        contactTag={selectedContact?.tag ?? ""}
        step={sendStep}
        amount={enteredAmount}
        fee="$0.00"
        errorMessage={sendError}
        provingStage={provingStage}
        provingElapsed={provingElapsed}
        onBack={handleSendBack}
        onAmountEntered={handleAmountEntered}
        onConfirmTap={handleConfirmSend}
        onDone={handleSendDone}
        onRetry={handleRetry}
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
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0B0B0B",
  },
})
