import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, StyleSheet, Alert, TouchableOpacity, Text, DevSettings } from "react-native"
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
import { AUTH_TYPE, QueueStatus, ContractService } from "@obsidion/sdk"
import {
  signTagRegistration,
  signTagUpdate,
  computeRegisterMessage,
  computeUpdateMessage,
} from "../../src/utils/tagAuth"
import { ENS_GATEWAY_URL, IS_TEST_ACCOUNT, IS_SIMULATOR, SENDER_DISCOVERY_URL, NETWORK } from "../../src/config"
import { registerDevice, isDeviceRegistered } from "../../src/utils/senderDiscovery"
import { SecureKeys } from "@obsidion/react-native-keys"
import AsyncStorage from "@react-native-async-storage/async-storage"
import { TagAttestService } from "../../src/backend/TagAttestService"
import { XmtpBootstrapService } from "../../src/backend/xmtp/XmtpBootstrapService"
import { XmtpClientManager } from "../../src/backend/xmtp/XmtpClientManager"
import { useXmtpConversation } from "../../src/hooks/useXmtpConversation"
import { useXmtpInbox, type InboxConversation } from "../../src/hooks/useXmtpInbox"
import { truncateAddress } from "../../src/hooks/useXmtpPeerLabel"
import {
  buildAztecFundTransfer,
  applyRenderingPolicy,
} from "@obsidion/sdk"
import type { NativeConversationItem } from "../../modules/native-ui"
import { parseUnits } from "viem"
import { seedTestTags, TEST_CONTACTS } from "../../src/utils/seedTestTags"
import { provingProgress } from "@aztec/pxe/proving-progress"
import {
  NativeHomeView,
  NativeNewPaymentView,
  NativeContactPaymentHistoryView,
  NativeMessagesInboxView,
  NativeSendFundsContactView,
  NativeOnboardingView,
  NativeProfileView,
  NativeConnectWalletView,
  NativeWalletDetailView,
  NativeWalletHistoryView,
  NativeManualTransferView,
  type CardData,
  type InboxConversationItem as NativeInboxConversationItem,
} from "../../modules/native-ui"
import { SendFundsLinkNative } from "../../src/components/SendFundsLinkNative"
import { ClaimPaylinkNative } from "../../src/components/ClaimPaylinkNative"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { useDepositFlow } from "../../src/hooks/useDepositFlow"
import { useEnrollment } from "../../src/contexts/EnrollmentContext"
import {
  getAppAttestCircuitManifest,
  getAppAttestVkBase64,
} from "../../src/backend/appAttest/appAttestCircuit"
import { generate } from "random-words"
import {
  deriveStealthKeys,
  deriveRefundBaseKeys,
  extractViewingKeyNode,
} from "@obsidion/l1-bridge/stealth"
import { computeRegistrationMessageHash, signWithSecp256k1 } from "@/utils/stealthAuth"
import assert from "assert"

// ─── Shared Reset Logic ─────────────────────────────────────────────────────

function resetApp() {
  Alert.alert("Reset App", "Clear all data and restart? This will delete your account.", [
    { text: "Cancel", style: "cancel" },
    {
      text: "Reset",
      style: "destructive",
      onPress: async () => {
        try {
          await AsyncStorage.clear()
          try {
            await SecureKeys.deleteMasterSecret()
          } catch {}
          // Wipe PXE SQLite databases by deleting files directly
          // (opening a second connection while PXE is alive causes SIGABRT)
          try {
            const RNFS = require("react-native-fs")
            const dbDir = RNFS.LibraryDirectoryPath
            for (const prefix of ["sandbox", "testnet", "mainnet"]) {
              const dbName = `${prefix}_pxe_data`
              for (const suffix of ["", "-wal", "-shm"]) {
                const path = `${dbDir}/${dbName}${suffix}`
                try {
                  if (await RNFS.exists(path)) {
                    await RNFS.unlink(path)
                  }
                } catch {}
              }
              console.log(`[Reset] Deleted PXE store files: ${dbName}`)
            }
          } catch (e) {
            console.warn("[Reset] Failed to wipe PXE stores:", e)
          }
          console.log("[Reset] All data cleared, reloading...")
          DevSettings.reload()
        } catch (err) {
          Alert.alert("Error", err instanceof Error ? err.message : "Reset failed")
        }
      },
    },
  ])
}

// ─── Home with Account ───────────────────────────────────────────────────────

type SendStep = "amount" | "confirm" | "sending" | "success" | "failed"

function toNativeInboxItem(c: InboxConversation): NativeInboxConversationItem {
  const labelKind: "tag" | "address" = c.peerRecord ? "tag" : "address"
  const display = c.peerRecord
    ? `@${c.peerRecord.tag}`
    : c.peerXmtpAddress
      ? truncateAddress(c.peerXmtpAddress)
      : "unknown"
  return {
    id: c.conversationId,
    peerXmtpAddress: c.peerXmtpAddress,
    labelKind,
    display,
    subtitle: null,
    lastMessagePreview: c.lastMessagePreview,
    lastMessageTimestamp: c.lastMessageTimestamp,
    unread: c.unread,
  }
}

interface SelectedContact {
  id: string
  name: string
  tag: string
  /** Present when the conversation is sourced from the Messages inbox. */
  xmtpAddress?: string
  /** "accepted" (default) or "request" — controls CPH composer/footer. */
  conversationKind?: "accepted" | "request"
  /** "tag" (default) for Obsidion peers, "address" for non-registry senders. */
  senderKind?: "tag" | "address"
  /**
   * Conversation id from the XMTP SDK — used to call accept/block on the
   * right conversation when the user taps through from a Requests row.
   */
  conversationId?: string
}

function HomeWithAccount() {
  const { obsidionAccount, getSecretKey, recoverSigningKey } = useAccountContext()
  const { rollupAddress } = useAztecContext()
  const { totalBalanceUsd, usdcAsset } = useBalance()
  const { tokenService, loadAssets } = useAssetContext()
  const { sendToken } = useTokenAction(tokenService)
  const { transactions, refresh: refreshTransactions } = useTransactions(obsidionAccount)
  const { setSheetVisible, setTabBarHidden } = useBottomSheet()
  const {
    enroll: enrollSponsorZk,
    isEnrolled,
    isEnrolling,
    error: sponsorZkError,
  } = useEnrollment()

  const handleEnrollSponsorZk = useCallback(() => {
    try {
      console.log("[HomeTab] Starting Sponsor ZK enrollment...")
      const circuitManifest = getAppAttestCircuitManifest()
      const vk = getAppAttestVkBase64()
      enrollSponsorZk(circuitManifest, vk)
    } catch (err) {
      console.error("[HomeTab] Sponsor ZK enrollment error:", err)
      Alert.alert("Enrollment Error", err instanceof Error ? err.message : "Unknown error")
    }
  }, [enrollSponsorZk])

  // Contacts state for native UI
  const [contactsJson, setContactsJson] = useState("[]")
  const [addContactState, setAddContactState] = useState("idle")
  const [addContactError, setAddContactError] = useState("")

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

  // Seed test contacts into AddressBookStorage on mount
  useEffect(() => {
    const seedAndLoad = async () => {
      const addressBook = AddressBookStorage.get()
      await addressBook.initialize()

      const testContacts = [
        { name: "Maria Teixeira", tag: "maria", address: "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138" },
        { name: "Theo", tag: "theo", address: "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12" },
        { name: "Simply Jack", tag: "simply-jack", address: "0x2393af26aa7ac639592ba4464e41ee8d28e2f138d186380922a740206fb38b4d" },
      ]
      for (const contact of testContacts) {
        const existing = await addressBook.findByTag(contact.tag)
        if (!existing) {
          try { await addressBook.addEntry(contact) } catch {}
        }
      }

      await refreshContacts()
    }
    seedAndLoad().catch(console.warn)
  }, [])

  // Add contact by tag — called from SwiftUI
  const handleAddContact = useCallback(
    async (event: { nativeEvent: { tag: string; name: string } }) => {
      const tag = normalizeTag(event.nativeEvent.tag)
      if (!tag) return

      // Use provided name, or fall back to tag
      const contactName = event.nativeEvent.name?.trim() || tag

      setAddContactState("resolving")
      setAddContactError("")

      try {
        // Check if already in address book
        const addressBook = AddressBookStorage.get()
        const existing = await addressBook.findByTag(tag)
        if (existing) {
          setAddContactState("error")
          setAddContactError(`@${tag}.zk.money is already in your contacts`)
          return
        }

        // Resolve tag to L2 address
        const tagService = new TagService(ENS_GATEWAY_URL)
        const result = await tagService.resolveL2(tag, rollupAddress ?? "")

        if ("retired" in result) {
          setAddContactState("error")
          setAddContactError(`Tag retired — now @${result.successor}.zk.money`)
          return
        }

        // Save to address book with custom name
        await addressBook.addEntry({ name: contactName, tag, address: result.l2Address })
        await refreshContacts()

        setAddContactState("success")
        setTimeout(() => setAddContactState("idle"), 2000)
      } catch (err) {
        setAddContactState("error")
        setAddContactError(err instanceof Error ? err.message : "Could not resolve tag")
      }
    },
    [rollupAddress, refreshContacts],
  )

  // Seed test tags on ens-gateway (wait for rollup address to be available)
  useEffect(() => {
    if (IS_TEST_ACCOUNT && rollupAddress) {
      seedTestTags(rollupAddress).catch((err) =>
        console.warn("[seedTestTags]", err instanceof Error ? err.message : err),
      )
    }
  }, [rollupAddress])

  // Lazy sender-discovery device registration
  useEffect(() => {
    if (!obsidionAccount || !SENDER_DISCOVERY_URL) return

    const ensureRegistered = async () => {
      try {
        const registered = await isDeviceRegistered()
        if (registered) return

        const senderAddress = obsidionAccount.getAddress().toString()
        // App Attest disabled for v1 — dummy attestation, server skips verification
        await registerDevice(senderAddress, "dGVzdA==", `device-${Date.now()}`, SENDER_DISCOVERY_URL)
      } catch (err) {
        console.warn("[SenderDiscovery] Device registration failed:", err)
      }
    }
    ensureRegistered()
  }, [obsidionAccount])

  // Profile state
  const [profileVisible, setProfileVisible] = useState(false)
  const [userTag, setUserTag] = useState("")
  const [isEditingTag, setIsEditingTag] = useState(false)
  const [editTagError, setEditTagError] = useState("")

  // Recovery state
  const [isRecoveringKey, setIsRecoveringKey] = useState(false)
  const [recoveryStatus, setRecoveryStatus] = useState("")
  const recoveringRef = useRef(false)

  const handleRecoverSigningKey = useCallback(async () => {
    if (recoveringRef.current) return
    recoveringRef.current = true
    setIsRecoveringKey(true)
    setRecoveryStatus("")
    try {
      const success = await recoverSigningKey((status) => setRecoveryStatus(status))
      if (success) {
        Alert.alert("Success", "Signing key recovered successfully")
      }
    } catch (err) {
      Alert.alert("Recovery Failed", err instanceof Error ? err.message : "Unknown error")
    } finally {
      recoveringRef.current = false
      setIsRecoveringKey(false)
    }
  }, [recoverSigningKey])

  // Fetch user's tag on mount
  useEffect(() => {
    if (!obsidionAccount) return
    const l2Address = obsidionAccount.getAddress().toString()
    fetch(`${ENS_GATEWAY_URL}/resolve-owner/${encodeURIComponent(l2Address)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.tag) setUserTag(data.tag)
      })
      .catch(() => {})
  }, [obsidionAccount])

  // Restore XMTP client on app-open for an already-registered user. Unit 3
  // of the consolidation plan only bootstraps XMTP during account creation,
  // so after a Metro reload / cold launch the manager is idle and sends are
  // silently skipped. Silent-failure posture per R18 — never throws into UI.
  useEffect(() => {
    if (!obsidionAccount || !userTag) return
    const manager = XmtpClientManager.getInstance()
    if (manager.isReady()) return
    void (async () => {
      try {
        const secretKey = await getSecretKey()
        if (!secretKey) {
          console.warn("[XMTP] restore skipped — no secretKey")
          return
        }
        const bootstrapService = new XmtpBootstrapService()
        const result = await bootstrapService.bootstrapForAccount(secretKey, userTag)
        console.log("[XMTP] restore result", result.status)
      } catch (err) {
        console.warn("[XMTP] restore failed:", err instanceof Error ? err.message : err)
      }
    })()
  }, [obsidionAccount, userTag, getSecretKey])

  const handleEditTag = useCallback(() => {
    if (!obsidionAccount || !userTag) return
    const l2Address = obsidionAccount.getAddress().toString()
    Alert.prompt("Edit Tag", `Current: @${userTag}.zk.money\nEnter new tag:`, async (newTag) => {
      if (!newTag || newTag.trim() === "") return
      const normalized = newTag.trim().toLowerCase()
      setIsEditingTag(true)
      setEditTagError("")
      try {
        const secretKey = await getSecretKey()
        if (!secretKey) throw new Error("Secret key not available")
        const { signature } = await signTagUpdate(secretKey, userTag, normalized, l2Address)

        const tagAttestService = new TagAttestService()
        const msgHash = computeUpdateMessage(userTag, normalized, l2Address)
        const { attestAssertion, attestKeyId } = await tagAttestService
          .generateTagAssertion(Buffer.from(msgHash))
          .catch(() => ({} as { attestAssertion?: string; attestKeyId?: string }))

        const tagService = new TagService(ENS_GATEWAY_URL)
        await tagService.updateTag(
          userTag,
          normalized,
          l2Address,
          signature,
          attestAssertion,
          attestKeyId,
        )
        setUserTag(normalized)
        Alert.alert("Success", `Tag updated to @${normalized}.zk.money`)
      } catch (err) {
        setEditTagError(err instanceof Error ? err.message : "Update failed")
      } finally {
        setIsEditingTag(false)
      }
    })
  }, [obsidionAccount, userTag, getSecretKey])

  const handleResetApp = useCallback(() => resetApp(), [])

  // Modal visibility
  const [newPaymentVisible, setNewPaymentVisibleRaw] = useState(false)
  const [contactHistoryVisible, setContactHistoryVisibleRaw] = useState(false)
  const [sendContactVisible, setSendContactVisibleRaw] = useState(false)
  const [sendLinkVisible, setSendLinkVisibleRaw] = useState(false)
  const [claimPaylinkVisible, setClaimPaylinkVisibleRaw] = useState(false)
  const [messagesInboxVisible, setMessagesInboxVisibleRaw] = useState(false)

  // Deposit flow — all state, handlers, effects, and Native*View props live
  // in the hook so this file stays focused on the home/send/profile flows.
  // The hook registers its own BottomSheet handlers for cross-tab entry
  // from the Activity tab.
  const handleDepositComplete = useCallback(async () => {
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
  }, [loadAssets])

  const depositFlow = useDepositFlow({ userTag, onDepositComplete: handleDepositComplete })

  const setNewPaymentVisible = useCallback(
    (visible: boolean) => {
      setNewPaymentVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setContactHistoryVisible = useCallback(
    (visible: boolean) => {
      setContactHistoryVisibleRaw(visible)
      setTabBarHidden(visible)
    },

    [setTabBarHidden],
  )

  const setSendContactVisible = useCallback(
    (visible: boolean) => {
      setSendContactVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setSendLinkVisible = useCallback(
    (visible: boolean) => {
      setSendLinkVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setClaimPaylinkVisible = useCallback(
    (visible: boolean) => {
      setClaimPaylinkVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setMessagesInboxVisible = useCallback(
    (visible: boolean) => {
      setMessagesInboxVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  // Send flow state
  const [sendStep, setSendStep] = useState<SendStep>("amount")
  const [selectedContact, setSelectedContact] = useState<SelectedContact | null>(null)
  const [enteredAmount, setEnteredAmount] = useState("")
  const [sendError, setSendError] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Listen to proving progress events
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

  const cards: CardData[] = useMemo(
    () => [
      {
        id: "balance",
        label: "USDC",
        title: `$${parseFloat(totalBalanceUsd).toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`,
        description: "Available balance",
        step: 1,
        totalSteps: 2,
        titleSize: 48,
      },
      {
        id: "claim-tag",
        label: "zk.money",
        title: "Claim your\nfree @tag",
        description: "Your unique handle for payments",
        step: 2,
        totalSteps: 2,
        hasImage: true,
        imageName: "onboarding-diamond",
        hasGradientBackground: true,
      },
    ],
    [totalBalanceUsd],
  )

  // ─── Contact Conversation (XMTP messages + PXE transactions) ────────────

  // Opens the DM with the currently-selected contact over XMTP. Degrades
  // silently if the contact isn't registered in ens-gateway, if the XMTP
  // client isn't ready, etc. See useXmtpConversation for state shape.
  const xmtp = useXmtpConversation(
    selectedContact?.tag
      ? { peerAztecTag: selectedContact.tag }
      : selectedContact?.xmtpAddress
        ? { peerXmtpAddress: selectedContact.xmtpAddress }
        : undefined,
  )

  // ─── Messages Inbox ────────────────────────────────────────────────────
  const inbox = useXmtpInbox()

  const acceptedInboxJson = useMemo(
    () => JSON.stringify(inbox.state.accepted.map(toNativeInboxItem)),
    [inbox.state.accepted],
  )
  const requestsInboxJson = useMemo(
    () => JSON.stringify(inbox.state.requests.map(toNativeInboxItem)),
    [inbox.state.requests],
  )

  const handleMessagesTap = useCallback(() => {
    setMessagesInboxVisible(true)
  }, [setMessagesInboxVisible])

  const handleInboxClose = useCallback(() => {
    setMessagesInboxVisible(false)
  }, [setMessagesInboxVisible])

  const handleInboxAccept = useCallback(
    (event: { nativeEvent: { conversationId: string } }) => {
      void inbox.accept(event.nativeEvent.conversationId)
    },
    [inbox],
  )

  const handleInboxBlock = useCallback(
    (event: { nativeEvent: { conversationId: string } }) => {
      void inbox.block(event.nativeEvent.conversationId)
    },
    [inbox],
  )

  const handleInboxConversationTap = useCallback(
    (event: {
      nativeEvent: {
        conversationId: string
        peerXmtpAddress: string
        labelKind: "tag" | "address"
        display: string
        bucket: "accepted" | "requests"
      }
    }) => {
      const { conversationId, peerXmtpAddress, labelKind, display, bucket } = event.nativeEvent
      // Resolve the full inbox record so we can hydrate CPH with the tag
      // when we have one (drives normal Send flow; avoids a second round-trip).
      const match =
        inbox.state.accepted.find((c) => c.conversationId === conversationId) ||
        inbox.state.requests.find((c) => c.conversationId === conversationId)
      const peerTag = match?.peerRecord?.tag ?? (labelKind === "tag" ? display.replace(/^@/, "") : "")
      setSelectedContact({
        id: conversationId,
        name:
          labelKind === "tag"
            ? (match?.peerRecord?.tag ? `@${match.peerRecord.tag}` : display)
            : peerXmtpAddress || display,
        tag: peerTag,
        xmtpAddress: peerXmtpAddress || undefined,
        conversationKind: bucket === "accepted" ? "accepted" : "request",
        senderKind: labelKind,
        conversationId,
      })
      setMessagesInboxVisible(false)
      setContactHistoryVisible(true)
    },
    [inbox.state.accepted, inbox.state.requests, setMessagesInboxVisible, setContactHistoryVisible],
  )

  const handleCphAccept = useCallback(() => {
    const id = selectedContact?.conversationId
    if (!id) return
    void inbox.accept(id)
    setSelectedContact((prev) => (prev ? { ...prev, conversationKind: "accepted" } : prev))
  }, [inbox, selectedContact?.conversationId])

  const handleCphBlock = useCallback(() => {
    const id = selectedContact?.conversationId
    if (!id) return
    void inbox.block(id)
    setContactHistoryVisible(false)
    setSelectedContact(null)
  }, [inbox, selectedContact?.conversationId, setContactHistoryVisible])

  const contactItemsJson = useMemo(() => {
    if (!selectedContact) return "[]"
    const normalized = normalizeTag(selectedContact.tag)
    const contactAddress = TEST_CONTACTS.find((c) => c.tag === normalized)?.l2Address

    // 1. Filter PXE transactions to ones with this contact.
    const matchingTxs = contactAddress
      ? transactions.filter((tx: Transaction) => {
          if (!("token" in tx) || !tx.token) return false
          const isSend = tx.action === "send"
          const toAddr = isSend && "to" in tx ? (tx as any).to : undefined
          const fromAddr = !isSend && "from" in tx ? (tx as any).from : undefined
          return toAddr === contactAddress || fromAddr === contactAddress
        })
      : []

    // 2. (Demo build) Verification against PXE history is skipped — the
    // rendering call below passes a synthetic `{ status: "verified" }` so
    // every payment-metadata bubble shows up immediately.

    // 3. Transform XMTP messages → NativeConversationItem via rendering policy.
    const xmtpItems: NativeConversationItem[] = []
    for (const msg of xmtp.state.messages) {
      if (msg.kind === "text") {
        const rendered = applyRenderingPolicy({
          kind: "text",
          body: msg.body,
          direction: msg.direction,
          timestamp: msg.timestamp,
          messageId: msg.messageId,
        })
        if (!rendered || rendered.kind !== "text") continue
        xmtpItems.push({
          id: msg.messageId,
          kind: "text",
          direction: rendered.direction === "outgoing" ? "sent" : "received",
          timestamp: rendered.timestamp,
          body: rendered.body,
        })
        continue
      }
      if (msg.kind === "payment-metadata") {
        // Demo build: skip PXE-side verification — render incoming
        // payment-metadata unconditionally instead of dropping it when the
        // recipient's PXE hasn't picked up the matching note yet.
        const rendered = applyRenderingPolicy({
          kind: "payment-metadata",
          content: msg.content,
          direction: msg.direction,
          verification: { status: "verified" },
          timestamp: msg.timestamp,
          messageId: msg.messageId,
        })
        if (!rendered || rendered.kind !== "payment-metadata") continue
        xmtpItems.push({
          id: msg.messageId,
          kind: "payment-metadata",
          direction: rendered.direction === "outgoing" ? "sent" : "received",
          timestamp: rendered.timestamp,
          metadataAmount: rendered.content.amount,
          metadataDecimals: rendered.content.decimals,
          metadataTokenSymbol: rendered.content.tokenSymbol,
          metadataMemo: rendered.content.memo,
        })
        continue
      }
      // Unknown content types are filtered out by the policy.
    }

    // 4. Transform PXE transactions → NativeConversationItem('tx').
    const txItems: NativeConversationItem[] = matchingTxs.map((tx: Transaction) => {
      const anyTx = tx as any
      return {
        id: anyTx.txHash || anyTx.queueId || String(tx.timestamp),
        kind: "tx" as const,
        direction:
          tx.action === "send" ? ("sent" as const) : ("received" as const),
        timestamp: tx.timestamp,
        amount: anyTx.token?.amount ?? 0,
        symbol: anyTx.token?.symbol ?? "USDC",
        price: anyTx.token?.price ?? 1,
        status: tx.status,
      }
    })

    // 5. Merge + sort chronologically.
    const merged = [...txItems, ...xmtpItems]
    merged.sort((a, b) => a.timestamp - b.timestamp)
    return JSON.stringify(merged)
  }, [selectedContact, transactions, xmtp.state.messages])

  const handleContactSendText = useCallback(
    (event: { nativeEvent: { body: string } }) => {
      if (!event.nativeEvent.body.trim()) return
      void xmtp.sendText(event.nativeEvent.body)
    },
    [xmtp],
  )

  // ─── Event Handlers ──────────────────────────────────────────────────────

  const handleAddFundsTap = useCallback(() => {
    setSheetVisible(true)
  }, [setSheetVisible])

  const handleSendFundsTap = useCallback(() => {
    setNewPaymentVisible(true)
  }, [])

  const handleNewPaymentBack = useCallback(() => {
    setNewPaymentVisible(false)
  }, [])

  const handleContactTap = useCallback(
    (event: { nativeEvent: { id: string; name: string; tag: string } }) => {
      const { id, name, tag } = event.nativeEvent
      setSelectedContact({ id, name, tag })
      setNewPaymentVisible(false)
      setContactHistoryVisible(true)
    },
    [],
  )

  const handleContactHistoryBack = useCallback(() => {
    setContactHistoryVisible(false)
    // Contacts arriving from the Messages inbox carry a `conversationId`;
    // returning to the inbox preserves the natural navigation stack.
    if (selectedContact?.conversationId) {
      setMessagesInboxVisible(true)
    } else {
      setNewPaymentVisible(true)
    }
  }, [selectedContact?.conversationId, setMessagesInboxVisible])

  const handleContactHistorySend = useCallback(() => {
    setContactHistoryVisible(false)
    setSendStep("amount")
    setEnteredAmount("")
    setSendError("")
    setSendContactVisible(true)
  }, [])

  const handleAmountEntered = useCallback((event: { nativeEvent: { amount: string } }) => {
    const { amount } = event.nativeEvent
    setEnteredAmount(amount)
    setSendStep("confirm")
  }, [])

  const handleSendBack = useCallback(() => {
    if (sendStep === "confirm") {
      setSendStep("amount")
    } else {
      // Back from amount → return to contact payment history
      setSendContactVisible(false)
      setContactHistoryVisible(true)
    }
  }, [sendStep])

  const handleSendDone = useCallback(async () => {
    setSendContactVisible(false)
    setNewPaymentVisible(false)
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
  }, [refreshTransactions, loadAssets])

  const handleRetry = useCallback(() => {
    setSendStep("confirm")
    setSendError("")
  }, [])

  // ─── Send Execution ──────────────────────────────────────────────────────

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

        // Fire the XMTP fund-transfer DM (fire-and-forget).
        // Supersedes the old sender-discovery announcement path (removed in
        // Unit 9 of the XMTP plan — XMTP is now the sole transport for
        // tag-to-tag fund notifications).
        // Skips silently when:
        //   - the user doesn't yet have a tag in state (cold start race)
        //   - the recipient has no xmtp_address bound in ens-gateway
        //   - the XMTP client hasn't bootstrapped yet (network/login race)
        // Any of these degrade to "the send still happened, just no chat bubble
        // on the recipient's side". None of them should block the sender's UX.
        void (async () => {
          if (!userTag) return
          try {
            const tagService = new TagService(ENS_GATEWAY_URL)
            const rollupId = rollupAddress ?? ""
            const resolved = await tagService.resolveL2(
              normalizeTag(selectedContact.tag),
              rollupId,
            )
            if ("retired" in resolved || !resolved.xmtpAddress) {
              console.log("[XMTP] recipient has no xmtp binding — skipping DM")
              return
            }
            const manager = XmtpClientManager.getInstance()
            if (!manager.isReady()) {
              console.log("[XMTP] client not ready — skipping DM for this send")
              return
            }
            if (!txHash) {
              console.log("[XMTP] no txHash available — skipping DM")
              return
            }
            const content = buildAztecFundTransfer({
              senderTag: userTag,
              noteHash: txHash,
              token: {
                address: usdcAsset.address,
                symbol: usdcAsset.symbol,
                decimals: usdcAsset.decimals,
              },
              amountAtomic: parseUnits(enteredAmount, usdcAsset.decimals),
              networkId: `aztec-${NETWORK}`,
            })
            console.log("[XMTP] payload", JSON.stringify(content, (_k, v) =>
              typeof v === "bigint" ? v.toString() : v,
            ))
            const messageId = await manager.sendTransfer(resolved.xmtpAddress, content)
            console.log(
              "[XMTP] sent AztecFundTransfer to",
              resolved.xmtpAddress,
              "messageId=",
              messageId,
            )
          } catch (err) {
            console.warn(
              "[XMTP] DM send failed:",
              err instanceof Error ? err.message : err,
            )
          }
        })()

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
      console.error("Send transaction error:", error instanceof Error ? error.message : error, error instanceof Error ? error.stack : "", (error as any)?.rawAssertionPayload ? JSON.stringify((error as any).rawAssertionPayload) : "")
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
    sendToken,
    handleSendDone,
  ])

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      <NativeHomeView
        style={StyleSheet.absoluteFill}
        cards={cards}
        unreadMessageCount={inbox.unreadRequestCount}
        onProfileTap={() => setProfileVisible(true)}
        onNotificationTap={handleResetApp}
        onMessagesTap={handleMessagesTap}
        onAddFundsTap={handleAddFundsTap}
        onSendFundsTap={handleSendFundsTap}
      />

      {!IS_SIMULATOR && (
        <TouchableOpacity
          style={styles.enrollButton}
          onPress={handleEnrollSponsorZk}
          disabled={isEnrolling}
        >
          <Text style={styles.enrollButtonText}>
            {isEnrolling
              ? "Enrolling..."
              : sponsorZkError
              ? "Retry Sponsor ZK"
              : "Enroll Sponsor ZK"}
          </Text>
        </TouchableOpacity>
      )}

      <NativeProfileView
        style={StyleSheet.absoluteFill}
        pointerEvents={profileVisible ? "auto" : "none"}
        visible={profileVisible}
        tag={userTag}
        l2Address={obsidionAccount?.getAddress().toString() ?? ""}
        isEditing={isEditingTag}
        editError={editTagError}
        isRecovering={isRecoveringKey}
        recoveryStatus={recoveryStatus}
        onBack={() => setProfileVisible(false)}
        onEditTag={handleEditTag}
        onRecoverSigningKey={handleRecoverSigningKey}
      />

      <NativeNewPaymentView
        style={StyleSheet.absoluteFill}
        pointerEvents={newPaymentVisible ? "auto" : "none"}
        visible={newPaymentVisible}
        contacts={contactsJson}
        addContactState={addContactState}
        addContactError={addContactError}
        onBack={handleNewPaymentBack}
        onContactTap={handleContactTap}
        onNewContactTap={handleAddContact}
        onGoToContactsTap={() => {}}
        onPaymentMethodTap={(event) => {
          if (event.nativeEvent.id === "payment-link") {
            setSendLinkVisible(true)
          } else if (event.nativeEvent.id === "claim-paylink") {
            setClaimPaylinkVisible(true)
          }
        }}
        onDepositTap={() => {
          setNewPaymentVisible(false)
          void depositFlow.openDepositFlow()
        }}
      />

      <NativeContactPaymentHistoryView
        style={StyleSheet.absoluteFill}
        pointerEvents={contactHistoryVisible ? "auto" : "none"}
        visible={contactHistoryVisible}
        contactName={selectedContact?.name ?? ""}
        contactTag={selectedContact?.tag ?? ""}
        items={contactItemsJson}
        conversationKind={selectedContact?.conversationKind ?? "accepted"}
        senderKind={selectedContact?.senderKind ?? "tag"}
        onBack={handleContactHistoryBack}
        onSend={handleContactHistorySend}
        onRequest={() => {}}
        onMoreTap={() => {}}
        onSendText={handleContactSendText}
        onAccept={handleCphAccept}
        onBlock={handleCphBlock}
      />

      <NativeMessagesInboxView
        style={StyleSheet.absoluteFill}
        pointerEvents={messagesInboxVisible ? "auto" : "none"}
        visible={messagesInboxVisible}
        acceptedJson={acceptedInboxJson}
        requestsJson={requestsInboxJson}
        onClose={handleInboxClose}
        onAccept={handleInboxAccept}
        onBlock={handleInboxBlock}
        onConversationTap={handleInboxConversationTap}
      />

      <NativeSendFundsContactView
        style={StyleSheet.absoluteFill}
        pointerEvents={sendContactVisible ? "auto" : "none"}
        visible={sendContactVisible}
        contactName={selectedContact?.name ?? ""}
        contactTag={selectedContact?.tag ?? ""}
        step={sendStep}
        amount={enteredAmount}
        fee="Free (sponsored)"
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

      <NativeConnectWalletView
        style={StyleSheet.absoluteFill}
        pointerEvents={
          depositFlow.depositFlowVisible && depositFlow.depositStep === "connect" ? "auto" : "none"
        }
        visible={depositFlow.depositFlowVisible}
        {...depositFlow.connectWalletProps}
      />

      <NativeWalletDetailView
        style={StyleSheet.absoluteFill}
        pointerEvents={
          depositFlow.depositFlowVisible && depositFlow.depositStep === "detail" ? "auto" : "none"
        }
        visible={depositFlow.depositFlowVisible && depositFlow.depositStep === "detail"}
        {...depositFlow.walletDetailProps}
      />

      <NativeWalletHistoryView
        style={StyleSheet.absoluteFill}
        pointerEvents={
          depositFlow.depositFlowVisible && depositFlow.depositStep === "history" ? "auto" : "none"
        }
        visible={depositFlow.depositFlowVisible && depositFlow.depositStep === "history"}
        {...depositFlow.walletHistoryViewProps}
      />

      <NativeManualTransferView
        style={StyleSheet.absoluteFill}
        pointerEvents={
          depositFlow.depositFlowVisible && depositFlow.depositStep === "manual" ? "auto" : "none"
        }
        visible={depositFlow.depositFlowVisible && depositFlow.depositStep === "manual"}
        {...depositFlow.manualTransferProps}
      />
    </View>
  )
}

// ─── Root ────────────────────────────────────────────────────────────────────

// ─── Onboarding ─────────────────────────────────────────────────────────────

const STEPS = ["splash", "page1", "page2", "page3", "login", "createAccount", "claimTag"] as const

function OnboardingFlow({ onComplete }: { onComplete: () => void }) {
  const { createAccount, obsidionAccount, getSecretKey } = useAccountContext()
  const { rollupAddress } = useAztecContext()
  const { setTabBarHidden } = useBottomSheet()
  const [stepIndex, setStepIndex] = useState(0)
  const [isCreating, setIsCreating] = useState(false)
  const [creationStatus, setCreationStatus] = useState("")
  const [creationError, setCreationError] = useState("")
  const [tagInput, setTagInput] = useState("")
  const [tagError, setTagError] = useState("")
  const [isRegistering, setIsRegistering] = useState(false)

  const currentStep = STEPS[stepIndex]

  useEffect(() => {
    setTabBarHidden(true)
    return () => setTabBarHidden(false)
  }, [setTabBarHidden])

  const handleNext = useCallback(() => {
    if (stepIndex < STEPS.length - 1) {
      setStepIndex((i) => i + 1)
    }
  }, [stepIndex])

  const handleSkip = useCallback(() => {
    const createIdx = STEPS.indexOf("createAccount")
    setStepIndex(createIdx)
  }, [])

  const handleCreateAccount = useCallback(async () => {
    if (isCreating) return
    setIsCreating(true)
    setCreationError("")
    setCreationStatus("Creating account...")
    try {
      const account = await createAccount(
        false,
        AUTH_TYPE.WEB_AUTHN,
        setCreationStatus,
        "Mobile Account",
      )
      if (account) {
        // App Attest: generate key and attest during account creation
        try {
          const taggingPubKey = account
            .getCompleteAddress()
            .publicKeys.masterTaggingPublicKey.toString()
          const tagAttestService = new TagAttestService()
          await tagAttestService.attestForAccount(
            account.getAddress().toString(),
            taggingPubKey,
            ENS_GATEWAY_URL,
          )
        } catch (err) {
          console.warn("[TagAttest] attestation failed:", err)
          // Non-fatal — app works without attestation
        }

        const claimIdx = STEPS.indexOf("claimTag")
        setStepIndex(claimIdx)
      }
    } catch (err) {
      setCreationError(err instanceof Error ? err.message : "Account creation failed")
    } finally {
      setIsCreating(false)
    }
  }, [isCreating, createAccount])

  const handleMaybeLater = useCallback(async () => {
    setIsRegistering(true)
    setCreationStatus("Assigning your tag...")
    try {
      const secretKey = await getSecretKey()
      const l2Address = obsidionAccount?.getAddress().toString() ?? ""
      if (secretKey && l2Address) {
        const tagService = new TagService(ENS_GATEWAY_URL)
        // Bootstrap XMTP FIRST so the derived xmtpAddress + inboxId can be
        // bound into the Schnorr preimage that /register-tag verifies.
        const bootstrapService = new XmtpBootstrapService()
        const bootstrapResult = await bootstrapService.bootstrapForAccount(
          secretKey,
          "pending",
        )
        if (bootstrapResult.status === "failed") {
          console.warn("[XMTP] bootstrap failed during auto-tag:", bootstrapResult.reason)
          return
        }
        const { xmtpAddress, xmtpInboxId } = bootstrapResult.identity

        const maxRetries = 5
        for (let i = 0; i < maxRetries; i++) {
          const words = generate({ exactly: 2, minLength: 3, maxLength: 6 }) as string[]
          const randomTag = words.join("-")
          const lookup = await tagService.lookupTag(randomTag)
          if (lookup.exists) continue
          const { signature, taggingPubKey } = await signTagRegistration(
            secretKey,
            randomTag,
            l2Address,
            xmtpAddress,
          )

          const tagAttestService = new TagAttestService()
          const msgHash = computeRegisterMessage(randomTag, l2Address, taggingPubKey, xmtpAddress)
          const { attestAssertion, attestKeyId } = await tagAttestService
            .generateTagAssertion(Buffer.from(msgHash))
            .catch(() => ({} as { attestAssertion?: string; attestKeyId?: string }))

          // Derive stealth keys + refund base key + signature for L1 deposits
          const stealth = deriveStealthKeys(secretKey.toBigInt())
          const refundBase = deriveRefundBaseKeys(secretKey.toBigInt())
          const viewingKeyNode = extractViewingKeyNode(stealth.viewingPrivateKey)
          const xpriv = viewingKeyNode.privateExtendedKey
          const msgHashStealth = computeRegistrationMessageHash(
            randomTag,
            stealth.spendingPublicKey,
            l2Address,
            xpriv,
            refundBase.refundBasePublicKey,
          )
          const stealthSig = signWithSecp256k1(
            stealth.spendingPrivateKey,
            msgHashStealth,
            stealth.spendingPublicKey,
          )
          const stealthKeys = {
            spendingPublicKey: stealth.spendingPublicKey,
            viewingKeyNodeXpriv: xpriv,
            refundBasePublicKey: refundBase.refundBasePublicKey,
            stealthSignature: stealthSig,
          }
          assert(stealthKeys, "Stealth keys not derived")
          if (!IS_SIMULATOR) {
            assert(attestAssertion, "Tagging public key not derived")
          }

          await tagService.registerTag(
            randomTag,
            l2Address,
            taggingPubKey,
            rollupAddress ?? "",
            signature,
            xmtpAddress,
            xmtpInboxId,
            attestAssertion,
            attestKeyId,
            stealthKeys,
          )

          await bootstrapService.markRegistered(randomTag)

          break
        }
      }
    } catch (err) {
      console.warn("[handleMaybeLater] auto-tag failed:", err instanceof Error ? err.message : err)
    } finally {
      setIsRegistering(false)
      setCreationStatus("")
    }
    onComplete()
  }, [onComplete, getSecretKey, obsidionAccount])

  const handleTagInputChanged = useCallback((event: { nativeEvent: { text: string } }) => {
    setTagInput(event.nativeEvent.text)
    setTagError("")
  }, [])

  const handleClaimTag = useCallback(
    async (event: { nativeEvent: { tag: string } }) => {
      const tag = event.nativeEvent.tag
      setIsRegistering(true)
      setTagError("")
      try {
        const tagService = new TagService(ENS_GATEWAY_URL)
        const lookup = await tagService.lookupTag(tag)
        if (lookup.exists) {
          setTagError("Tag already taken, try another")
          return
        }

        const secretKey = await getSecretKey()
        if (!secretKey) throw new Error("Secret key not available")

        const l2Address = obsidionAccount?.getAddress().toString() ?? ""

        // Bootstrap XMTP first so xmtpAddress + inboxId are known before the
        // Schnorr preimage (which binds xmtpAddress) is computed.
        const bootstrapService = new XmtpBootstrapService()
        const bootstrapResult = await bootstrapService.bootstrapForAccount(secretKey, tag)
        if (bootstrapResult.status === "failed") {
          throw new Error(`XMTP bootstrap failed: ${bootstrapResult.reason}`)
        }
        const { xmtpAddress, xmtpInboxId } = bootstrapResult.identity

        const { signature, taggingPubKey } = await signTagRegistration(
          secretKey,
          tag,
          l2Address,
          xmtpAddress,
        )

        const tagAttestService = new TagAttestService()
        const msgHash = computeRegisterMessage(tag, l2Address, taggingPubKey, xmtpAddress)
        const { attestAssertion, attestKeyId } = await tagAttestService
          .generateTagAssertion(Buffer.from(msgHash))
          .catch(() => ({} as { attestAssertion?: string; attestKeyId?: string }))

        // Derive stealth keys + refund base key + signature for L1 deposits
        const stealth = deriveStealthKeys(secretKey.toBigInt())
        const refundBase = deriveRefundBaseKeys(secretKey.toBigInt())
        const viewingKeyNode = extractViewingKeyNode(stealth.viewingPrivateKey)
        const xpriv = viewingKeyNode.privateExtendedKey
        const msgHashStealth = computeRegistrationMessageHash(
          tag,
          stealth.spendingPublicKey,
          l2Address,
          xpriv,
          refundBase.refundBasePublicKey,
        )
        const stealthSig = signWithSecp256k1(
          stealth.spendingPrivateKey,
          msgHashStealth,
          stealth.spendingPublicKey,
        )
        const stealthKeys = {
          spendingPublicKey: stealth.spendingPublicKey,
          viewingKeyNodeXpriv: xpriv,
          refundBasePublicKey: refundBase.refundBasePublicKey,
          stealthSignature: stealthSig,
        }
        assert(stealthKeys, "Stealth keys not derived")

        await tagService.registerTag(
          tag,
          l2Address,
          taggingPubKey,
          rollupAddress ?? "",
          signature,
          xmtpAddress,
          xmtpInboxId,
          attestAssertion,
          attestKeyId,
          stealthKeys,
        )

        await bootstrapService.markRegistered(tag)

        // Success — dismiss onboarding
        onComplete()
      } catch (err) {
        setTagError(err instanceof Error ? err.message : "Registration failed")
      } finally {
        setIsRegistering(false)
      }
    },
    [obsidionAccount, onComplete, getSecretKey],
  )

  return (
    <View style={{ flex: 1 }}>
      <NativeOnboardingView
        style={StyleSheet.absoluteFill}
        step={currentStep}
        isCreating={isCreating}
        creationStatus={creationStatus}
        creationError={creationError}
        tagInput={tagInput}
        tagError={tagError}
        isRegistering={isRegistering}
        onNext={handleNext}
        onSkip={handleSkip}
        onCreateAccount={handleCreateAccount}
        onClaimTag={handleClaimTag}
        onTagInputChanged={handleTagInputChanged}
        onMaybeLater={handleMaybeLater}
      />
      <TouchableOpacity
        style={{ position: "absolute", top: 60, right: 20, padding: 8, zIndex: 999 }}
        onPress={resetApp}
      >
        <Text style={{ color: "rgba(255,255,255,0.4)", fontSize: 12 }}>Reset</Text>
      </TouchableOpacity>
    </View>
  )
}

// ─── Root ────────────────────────────────────────────────────────────────────

export default function HomeTab() {
  const { accountExists, obsidionAccount } = useAccountContext()
  const [onboardingDone, setOnboardingDone] = useState(false)
  const inOnboarding = useRef(false)

  // Still loading account state
  if (accountExists === undefined) {
    return null
  }

  // Latch: once we see no account, stay in onboarding until onComplete
  if (accountExists === false && !onboardingDone) {
    inOnboarding.current = true
  }

  if (inOnboarding.current && !onboardingDone) {
    return <OnboardingFlow onComplete={() => setOnboardingDone(true)} />
  }

  // Account exists but account object still loading
  if (!obsidionAccount) {
    return null
  }

  return <HomeWithAccount />
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#070908",
  },
  enrollButton: {
    position: "absolute",
    bottom: 90,
    alignSelf: "center",
    backgroundColor: "#5b5fc7",
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
  },
  enrollButtonText: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "600",
  },
})
