import { Fragment, useEffect, useState, useSyncExternalStore } from "react"
import { useNavigate, useParams } from "react-router-dom"
import {
  ContactStorage,
  RequestBroadcaster,
  TransactionStorage,
  globalEventEmitter,
  resolveAssetConstants,
  useAssetContext,
  type ChatMessage,
  type Contact,
} from "@obsidion/front-core"
import {
  Card,
  DestructiveActionButton,
  GlassCircleButton,
  GradientInitialAvatar,
  Icon,
  PrimaryGradientButton,
  ScreenNavBar,
  Spinner,
  Toast,
  TwoPartyAmountCard,
  avatarColors,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { getRequestStorage } from "../../platform/xmtp/adapters"
import { MessagingBanner } from "../../platform/xmtp/MessagingBanner"
import {
  getXmtpInboxState,
  getXmtpSender,
  subscribeXmtpInboxState,
} from "../../platform/xmtp/xmtpLifecycle"
import { buildContactChat, bubbleViewOf, l2TxUrlFor, selectedContactOf } from "./contactChat"
import { addressKindLabel, findContactEntry, removeIdentityOf } from "./contactsView"
import { verifyTag } from "./registryResolution"
import { announceOutgoingRequest, declineIncomingRequest, newOutgoingRequest } from "./requestFlow"

async function resolveXmtpAddress(tag: string): Promise<string | null> {
  return (await verifyTag(tag))?.xmtpAddress ?? null
}

function ChatBubble({ message, onDecline }: { message: ChatMessage; onDecline?: () => void }) {
  const view = bubbleViewOf(message.role)
  const bubble = (
    <div
      style={{
        maxWidth: "70%",
        padding: 12,
        borderRadius: 16,
        background: view.gradient ? "var(--gradient-brand)" : "rgba(255, 255, 255, 0.1)",
        display: "flex",
        flexDirection: "column",
        gap: 4,
        alignItems: view.side === "right" ? "flex-end" : "flex-start",
        textAlign: view.side === "right" ? "right" : "left",
      }}
    >
      <div style={{ fontSize: 11, color: view.gradient ? "#fff" : "var(--text-secondary)" }}>
        {view.label}
      </div>
      <div
        style={{
          fontSize: 18,
          fontWeight: 700,
          textDecoration: view.struck ? "line-through" : undefined,
        }}
      >
        {message.amount}
      </div>
      <div
        style={{
          fontSize: 11,
          color: view.gradient ? "rgba(255, 255, 255, 0.8)" : "var(--text-secondary)",
        }}
      >
        {message.timeLabel}
      </div>
      {onDecline && (
        <button
          onClick={onDecline}
          style={{
            marginTop: 4,
            padding: "4px 12px",
            borderRadius: 10,
            border: "1px solid rgba(255, 255, 255, 0.25)",
            background: "transparent",
            color: "var(--accent-red, #ff6b6b)",
            fontSize: 12,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Decline
        </button>
      )}
    </div>
  )
  return (
    <div
      style={{
        display: "flex",
        justifyContent: view.side === "right" ? "flex-end" : "flex-start",
      }}
    >
      {message.explorerUrl ? (
        <a
          href={message.explorerUrl}
          target="_blank"
          rel="noreferrer"
          style={{ color: "inherit", textDecoration: "none", display: "contents" }}
        >
          {bubble}
        </a>
      ) : (
        bubble
      )}
    </div>
  )
}

/** Contact detail: identity header, delete, the payments chat — the chronological R15 record
 *  kinds (transfers, requests, paylinks, SIPA deposits) between the user and this contact — plus
 *  the payment-request actions (inline compose + decline) and Send via the sponsored-send screen. */
export function ContactDetailScreen() {
  const navigate = useNavigate()
  const { idOrTag } = useParams()
  const { tokenService } = useAssetContext()
  const [entry, setEntry] = useState<Contact | null | undefined>(undefined)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [requesting, setRequesting] = useState(false)
  const [requestAmount, setRequestAmount] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [requestError, setRequestError] = useState("")
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const inboxState = useSyncExternalStore(subscribeXmtpInboxState, getXmtpInboxState)

  useEffect(() => {
    let cancelled = false
    ContactStorage.get()
      .getEntries()
      .then((entries) => {
        if (!cancelled) setEntry(findContactEntry(entries, idOrTag ?? "") ?? null)
      })
      .catch(console.warn)
    return () => {
      cancelled = true
    }
  }, [idOrTag])

  // Assemble the chat from the live web sources; rebuild on any source change. No paylink store
  // exists on web — paylink rows persisted in TransactionStorage flow through `transactions`.
  useEffect(() => {
    if (!entry) return
    let cancelled = false
    const storage = new WebStorageAdapter()
    const config = getConfig()
    const txUrl = l2TxUrlFor(config.network, config.nodeUrl)
    const rebuild = async () => {
      const [transactions, requests] = await Promise.all([
        TransactionStorage.get(storage)
          .getTransactions()
          .catch(() => []),
        getRequestStorage(storage)
          .list()
          .catch(() => []),
      ])
      const sipaDeposits = getSipaDepositGateway().records()
      if (cancelled) return
      setMessages(buildContactChat(entry, { transactions, requests, sipaDeposits }, txUrl))
    }
    void rebuild()
    const onUpdate = () => void rebuild()
    globalEventEmitter.onTransactionsUpdated(onUpdate)
    const unsubRequests = getRequestStorage(storage).subscribe(onUpdate)
    const unsubSipa = getSipaDepositGateway().subscribe(onUpdate)
    return () => {
      cancelled = true
      globalEventEmitter.offTransactionsUpdated(onUpdate)
      unsubRequests()
      unsubSipa()
    }
  }, [entry])

  const remove = async () => {
    if (!entry) return
    await ContactStorage.get().removeEntry(removeIdentityOf(entry))
    navigate("/contacts", { replace: true })
  }

  // Compose: persist the outgoing row (the chat subscription renders the "Requested" bubble
  // immediately), then announce over XMTP in the background — delivery is best-effort, mirroring
  // mobile's addOutgoing pipeline.
  const submitRequest = async () => {
    if (!entry?.tag || submitting) return
    setSubmitting(true)
    try {
      const config = getConfig()
      const bold = resolveAssetConstants(config.network).BOLD
      const row = newOutgoingRequest(entry.tag, requestAmount, bold.decimals)
      if (!row) {
        setRequestError("Enter a valid amount")
        return
      }
      setRequestError("")
      await getRequestStorage(new WebStorageAdapter()).add(row)
      setRequesting(false)
      setRequestAmount("")
      const sender = getXmtpSender()
      const requesterTag = loadWalletIdentity()?.handle
      const tokenAddress = tokenService?.tokenAddress?.toString()
      if (!sender || !requesterTag || !tokenAddress) return
      void announceOutgoingRequest(row, {
        broadcaster: new RequestBroadcaster(sender),
        resolveXmtpAddress,
        requesterTag,
        networkId: config.network,
        token: { address: tokenAddress, symbol: bold.symbol, decimals: bold.decimals },
      })
    } finally {
      setSubmitting(false)
    }
  }

  const declineRequest = (id: string) => {
    const sender = getXmtpSender()
    void declineIncomingRequest(id, {
      store: getRequestStorage(new WebStorageAdapter()),
      broadcaster: sender ? new RequestBroadcaster(sender) : null,
      resolveXmtpAddress,
      networkId: getConfig().network,
    }).catch(console.warn)
  }

  if (entry === undefined) return null
  if (entry === null) {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <ScreenNavBar title="Contact" onLeading={() => navigate("/contacts")} />
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            Contact not found.
          </div>
        </Card>
      </div>
    )
  }

  const handle = entry.tag ?? entry.name
  // Payment rails need a completed handshake (payable L2 address) and a registered tag to
  // resolve against; pending-handshake and L1 contacts get the chat only.
  const selected = selectedContactOf(entry)
  const payable = selected.addressKind === "aztec-l2" && Boolean(selected.address && entry.tag)
  const parsedAmount = Number.parseFloat(requestAmount)
  const validRequestAmount = Number.isFinite(parsedAmount) && parsedAmount > 0
  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
      <ScreenNavBar
        title=""
        onLeading={() => navigate("/contacts")}
        trailing={
          <GlassCircleButton ariaLabel="Delete contact" onClick={() => setConfirmingDelete(true)}>
            <Icon name="trash" size={14} color="#fff" />
          </GlassCircleButton>
        }
      />

      <MessagingBanner />

      <section style={{ textAlign: "center", padding: "24px 0 8px" }}>
        <GradientInitialAvatar
          name={handle}
          colors={avatarColors(handle)}
          size={72}
          style={{ margin: "0 auto" }}
        />
        <div style={{ fontSize: 22, fontWeight: 700, marginTop: 12 }}>@{handle}</div>
        <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 2 }}>zk.money</div>
        <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 10 }}>
          {addressKindLabel(entry)}
        </div>
      </section>

      {inboxState === "catching-up" && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            color: "var(--text-secondary)",
            fontSize: 13,
            marginTop: 8,
          }}
        >
          <Spinner size={14} />
          Catching up on messages…
        </div>
      )}

      {messages.length === 0 ? (
        <Card style={{ marginTop: 20 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            No activity yet.
          </div>
        </Card>
      ) : (
        <div
          style={{
            marginTop: 20,
            display: "flex",
            flexDirection: "column",
            gap: 10,
            overflowY: "auto",
            paddingBottom: 16,
          }}
        >
          {messages.map((m, i) => (
            <Fragment key={`${m.id}-${i}`}>
              {(i === 0 || messages[i - 1].dateLabel !== m.dateLabel) && (
                <div
                  style={{
                    textAlign: "center",
                    color: "var(--text-secondary)",
                    fontSize: 12,
                    margin: "8px 0 2px",
                  }}
                >
                  {m.dateLabel}
                </div>
              )}
              <ChatBubble
                message={m}
                onDecline={m.role === "request-in" ? () => declineRequest(m.id) : undefined}
              />
            </Fragment>
          ))}
        </div>
      )}

      {payable && !confirmingDelete && !requesting && (
        <div style={{ marginTop: "auto", padding: "16px 0", display: "flex", gap: 12 }}>
          <PrimaryGradientButton
            title="Request"
            buttonStyle="dark"
            style={{ flex: 1 }}
            onClick={() => setRequesting(true)}
          />
          <PrimaryGradientButton
            title="Send"
            style={{ flex: 1 }}
            onClick={() => navigate(`/contacts/${idOrTag}/send`)}
          />
        </div>
      )}

      {requesting && (
        <div
          style={{
            marginTop: "auto",
            paddingTop: 16,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <TwoPartyAmountCard
            role="youRequest"
            person={{ name: handle, handle: `@${handle}`, colors: avatarColors(handle) }}
            amount={
              <input
                autoFocus
                inputMode="decimal"
                placeholder="0.00"
                value={requestAmount}
                onChange={(e) => setRequestAmount(e.target.value)}
                aria-label="Request amount"
                style={{
                  width: 96,
                  background: "transparent",
                  border: "none",
                  outline: "none",
                  color: "inherit",
                  font: "inherit",
                  fontSize: 20,
                  fontWeight: 700,
                  textAlign: "right",
                }}
              />
            }
          />
          {requestError && <Toast kind="error" message={requestError} />}
          <PrimaryGradientButton
            title={submitting ? "Requesting…" : "Request"}
            isDisabled={!validRequestAmount || submitting}
            onClick={() => void submitRequest()}
          />
          <PrimaryGradientButton
            title="Cancel"
            buttonStyle="dark"
            onClick={() => {
              setRequesting(false)
              setRequestAmount("")
              setRequestError("")
            }}
          />
        </div>
      )}

      {confirmingDelete && (
        <Card radius={16} padding={16} style={{ marginTop: "auto" }}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>Delete @{handle}?</div>
          <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 16 }}>
            This only removes them from your device.
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <DestructiveActionButton title="Delete contact" onClick={() => void remove()} />
            <PrimaryGradientButton
              title="Keep contact"
              buttonStyle="dark"
              onClick={() => setConfirmingDelete(false)}
            />
          </div>
        </Card>
      )}
    </div>
  )
}
