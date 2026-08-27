import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { useNavigate, useParams } from "react-router-dom"
import {
  ContactStorage,
  TransactionStorage,
  RequestStorage,
  getActiveNetworkId,
  globalEventEmitter,
  contactRowFromEntry,
  isPaymentContactEntry,
  resolveAssetConstants,
  updateSavedL1WalletContact,
  useAssetContext,
  useContactsDirectory,
  type ChatMessage,
  type Contact,
  type SIPADepositRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import {
  DestructiveActionButton,
  GlassCircleButton,
  GradientInitialAvatar,
  GradientText,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TextField,
  TwoPartyAmountCard,
  avatarColors,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { useBack } from "../../ui/hooks"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { MessagingBanner } from "../../platform/xmtp/MessagingBanner"
import {
  getRequestBroadcaster,
  getXmtpChat,
  getXmtpInboxState,
  getXmtpUiState,
  subscribeXmtpInboxState,
  subscribeXmtpUiState,
} from "../../platform/xmtp/xmtpLifecycle"
import emptyArt from "../../assets/contacts/empty-txns.webp"
import { ChatBubble, TextBubble } from "./ChatBubble"
import {
  dateLabelOf,
  mergeContactChat,
  textChatMessageOf,
  type TextChatMessage,
} from "./textChat"
import { DepositDetailModal } from "../../ui/screens/DepositDetailModal"
import { TxDetailModal } from "../../ui/screens/TxDetailModal"
import { WithdrawalDetailModal } from "../../ui/screens/WithdrawalDetailModal"
import { buildActivityRows, txNoteFor, type ActivityRowView } from "../../ui/screens/activityView"
import {
  buildContactChat,
  chatMessageSource,
  selectedContactOf,
  type ContactChatSources,
} from "./contactChat"
import {
  addressKindLabel,
  findContactEntry,
  l1AliasDraft,
  l1ContactHeader,
  removeIdentityOf,
} from "./contactsView"
import { declineRequestById, remindRequestById, resolveXmtpAddress } from "./requestActions"
import { announceOutgoingRequest, newOutgoingRequest } from "./requestFlow"
import { RequestDetailModal } from "./RequestDetailModal"

/** Contact detail: identity header, delete, the payments chat — the chronological R15 record
 *  kinds (transfers, requests, paylinks, SIPA deposits, withdrawals) between the user and this
 *  contact — plus L2 payment-request actions and Send, or L1 Deposit + Withdraw. */
export function ContactDetailScreen() {
  const navigate = useNavigate()
  const back = useBack("/contacts")
  const { idOrTag } = useParams()
  const { tokenService } = useAssetContext()
  const directory = useContactsDirectory()
  const [entry, setEntry] = useState<Contact | null | undefined>(undefined)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [alias, setAlias] = useState("")
  const [savingAlias, setSavingAlias] = useState(false)
  const [requesting, setRequesting] = useState(false)
  const [requestAmount, setRequestAmount] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [requestDetail, setRequestDetail] = useState<{ id: string; step: "detail" | "confirm" }>()
  const [remindedIds, setRemindedIds] = useState<ReadonlySet<string>>(new Set())
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [sources, setSources] = useState<ContactChatSources>({})
  const [txDetail, setTxDetail] = useState<{ row: ActivityRowView; note?: string }>()
  const [depositDetail, setDepositDetail] = useState<{
    record: SIPADepositRecord
    amount: string
  }>()
  const [withdrawalDetail, setWithdrawalDetail] = useState<{
    record: WithdrawalRecord
    amount: string
  }>()
  const inboxState = useSyncExternalStore(subscribeXmtpInboxState, getXmtpInboxState)
  const xmtpState = useSyncExternalStore(subscribeXmtpUiState, getXmtpUiState)
  const [textItems, setTextItems] = useState<TextChatMessage[]>([])
  const [peerXmtp, setPeerXmtp] = useState<string | null>(null)
  const [draft, setDraft] = useState("")
  const [sendingText, setSendingText] = useState(false)
  const chatBody = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = chatBody.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, textItems])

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
    const storage = webStorage
    const rebuild = async () => {
      const [transactions, requests] = await Promise.all([
        TransactionStorage.get(storage)
          .getTransactions()
          .catch(() => []),
        RequestStorage.get()
          .list()
          .catch(() => []),
      ])
      const sipaDeposits = getSipaDepositGateway().records()
      const withdrawalStore = getWithdrawalStore()
      await withdrawalStore.load().catch(() => {})
      if (cancelled) return
      const next = { transactions, requests, sipaDeposits, withdrawals: withdrawalStore.list() }
      setSources(next)
      setMessages(buildContactChat(entry, next))
    }
    void rebuild()
    const onUpdate = () => void rebuild()
    globalEventEmitter.onTransactionsUpdated(onUpdate)
    const unsubRequests = RequestStorage.get().subscribe(onUpdate)
    const unsubSipa = getSipaDepositGateway().subscribe(onUpdate)
    const unsubWithdrawals = getWithdrawalStore().onListChanged(onUpdate)
    return () => {
      cancelled = true
      globalEventEmitter.offTransactionsUpdated(onUpdate)
      unsubRequests()
      unsubSipa()
      unsubWithdrawals()
    }
  }, [entry])

  // Text layer: resolve the peer's XMTP binding once, then read the DM's plain-text history from
  // the leader client on a light interval — the per-chat *view* refresh, mirroring mobile's
  // useXmtpConversation. App-wide payment ingestion stays with the streaming inbox driver.
  useEffect(() => {
    if (!entry?.tag || entry.addressKind === "ethereum-l1") return
    let cancelled = false
    resolveXmtpAddress(entry.tag)
      .then((address) => {
        if (!cancelled) setPeerXmtp(address)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [entry])

  const refreshTexts = useCallback(async () => {
    const chat = getXmtpChat()
    if (!chat || !peerXmtp) return
    try {
      const history = await chat.textHistoryWith(peerXmtp)
      setTextItems(history.map(textChatMessageOf))
    } catch (err) {
      console.warn("[ContactDetail] text history refresh failed", err)
    }
  }, [peerXmtp])

  useEffect(() => {
    if (!peerXmtp || xmtpState !== "leader") return
    void refreshTexts()
    const interval = setInterval(() => void refreshTexts(), 5_000)
    return () => clearInterval(interval)
  }, [peerXmtp, xmtpState, refreshTexts])

  const sendTextMessage = async () => {
    const chat = getXmtpChat()
    const text = draft.trim()
    if (!chat || !peerXmtp || !text || sendingText) return
    setSendingText(true)
    try {
      await chat.sendText(peerXmtp, text)
      setDraft("")
      await refreshTexts()
    } catch (err) {
      showReportableError(err, "contact:message-send")
    } finally {
      setSendingText(false)
    }
  }

  const remove = async () => {
    if (!entry) return
    await ContactStorage.get().removeEntry(removeIdentityOf(entry))
    navigate("/contacts", { replace: true })
  }

  const startRename = () => {
    if (!entry || entry.addressKind !== "ethereum-l1") return
    setConfirmingDelete(false)
    setAlias(l1AliasDraft(entry))
    setRenaming(true)
  }

  const saveRename = async () => {
    if (!entry || savingAlias) return
    setSavingAlias(true)
    try {
      const updated = await updateSavedL1WalletContact({
        originalAddress: entry.address,
        provider: entry.l1Wallet?.provider ?? "unknown",
        address: entry.address,
        name: alias,
      })
      setEntry(updated)
      setRenaming(false)
    } catch (e) {
      showReportableError(e, "contact:rename")
    } finally {
      setSavingAlias(false)
    }
  }

  // Compose: persist the outgoing row (the chat subscription renders the "Owes you" bubble
  // immediately), then announce over XMTP in the background — delivery is best-effort, mirroring
  // mobile's addOutgoing pipeline.
  const submitRequest = async () => {
    if (!entry?.tag || submitting) return
    setSubmitting(true)
    try {
      const config = getConfig()
      const walletAsset = resolveAssetConstants(config.network).DAI
      const row = newOutgoingRequest(entry.tag, requestAmount, walletAsset.decimals)
      if (!row) {
        showReportableError(new Error("Enter a valid amount"), "contact:request-compose")
        return
      }
      await RequestStorage.get().add(row)
      setRequesting(false)
      setRequestAmount("")
      const broadcaster = getRequestBroadcaster()
      const requesterTag = loadWalletIdentity()?.handle
      const tokenAddress = tokenService?.tokenAddress?.toString()
      if (!broadcaster || !requesterTag || !tokenAddress) return
      void announceOutgoingRequest(row, {
        broadcaster,
        resolveXmtpAddress,
        requesterTag,
        // The rollup address published at boot — the wire value peers compare on receive.
        networkId: getActiveNetworkId()!,
        token: {
          address: tokenAddress,
          symbol: walletAsset.symbol,
          decimals: walletAsset.decimals,
        },
      })
    } finally {
      setSubmitting(false)
    }
  }

  // Same route as the activity feed's Send-on-request: ContactPayScreen fulfills the row and
  // signals the requester over XMTP once the transfer lands.
  const payRequest = async (m: ChatMessage) => {
    const row = await RequestStorage.get().findById(m.id)
    if (!row) return
    navigate(`/contacts/${idOrTag}/send`, {
      state: {
        request: { id: row.id, tag: entry?.tag, amount: row.amount, note: row.note },
        from: "detail",
      },
    })
  }

  const remind = (id: string) =>
    void remindRequestById(id, tokenService?.tokenAddress?.toString())
      .then((ok) => ok && setRemindedIds((prev) => new Set(prev).add(id)))
      .catch(console.warn)

  // Every bubble opens its own sheet.
  const openMessage = (m: ChatMessage) => {
    const source = chatMessageSource(m, sources)
    if (!source) return
    if (source.kind === "request") return setRequestDetail({ id: source.id, step: "detail" })
    if (source.kind === "deposit")
      return setDepositDetail({ record: source.record, amount: m.amount })
    if (source.kind === "withdrawal")
      return setWithdrawalDetail({ record: source.record, amount: m.amount })
    if (!entry || !isPaymentContactEntry(entry)) return
    const row = buildActivityRows([source.transaction], directory)[0]
    if (!row) return
    setTxDetail({
      row: { ...row, contact: row.contact ?? contactRowFromEntry(entry) },
      note: txNoteFor(row, sources.requests ?? []),
    })
  }

  // Open-request buttons: incoming → Decline / Send, outgoing → Cancel / Remind. Cancel runs
  // through the detail modal's confirm step.
  const requestActions = (m: ChatMessage) => {
    if (m.role === "request-in")
      return [
        { label: "Decline", onClick: () => void declineRequestById(m.id).catch(console.warn) },
        { label: "Send", onClick: () => void payRequest(m).catch(console.warn) },
      ]
    if (m.role === "request-out") {
      const reminded = remindedIds.has(m.id)
      return [
        { label: "Cancel", onClick: () => setRequestDetail({ id: m.id, step: "confirm" }) },
        {
          label: reminded ? "Reminder sent" : "Remind",
          disabled: reminded,
          onClick: () => remind(m.id),
        },
      ]
    }
    return undefined
  }

  if (entry === undefined) return null
  if (entry === null) {
    return (
      <div className="ww-panel">
        <div className="ww-chat__head">
          <GlassCircleButton ariaLabel="Back" onClick={back}>
            <Icon name="arrow-left" size={20} color="#fff" />
          </GlassCircleButton>
          <span>Contact</span>
          <span style={{ width: 40 }} />
        </div>
        <div className="ww-empty">
          <span>Contact not found.</span>
        </div>
      </div>
    )
  }

  const isL1 = entry.addressKind === "ethereum-l1"
  const handle = entry.tag ?? entry.name
  const header = isL1 ? l1ContactHeader(entry) : { title: `@${handle}`, subtitle: ".zk.money" }
  const avatarKey = isL1 ? header.title : handle
  const ownHandle = loadWalletIdentity()?.handle ?? "me"
  // Payment rails need a completed handshake (payable L2 address) and a registered tag to
  // resolve against. L1 contacts are the bridge counterparty — Deposit + Withdraw only.
  const selected = selectedContactOf(entry)
  const payable = selected.addressKind === "aztec-l2" && Boolean(selected.address && entry.tag)
  const parsedAmount = Number.parseFloat(requestAmount)
  const validRequestAmount = Number.isFinite(parsedAmount) && parsedAmount > 0
  const inlineCard = confirmingDelete || renaming || requesting
  const chatItems = mergeContactChat(messages, textItems)
  const canText = payable && Boolean(peerXmtp) && xmtpState === "leader"
  return (
    <div className="ww-panel">
      <div className="ww-chat__head">
        <GlassCircleButton ariaLabel="Back" onClick={back}>
          <Icon name="arrow-left" size={20} color="#fff" />
        </GlassCircleButton>
        <span className="ww-chat__who">
          {isL1 ? (
            <button
              type="button"
              className="zkm-btn-reset"
              onClick={startRename}
              aria-label="Edit name"
            >
              <GradientText size={18} weight={600}>
                {header.title}
              </GradientText>
            </button>
          ) : (
            <GradientText size={18} weight={600}>
              {header.title}
            </GradientText>
          )}
          <span>{isL1 ? addressKindLabel(entry) : header.subtitle}</span>
        </span>
        <span className="ww-chat__head-actions">
          {isL1 && !renaming && (
            <GlassCircleButton ariaLabel="Edit name" size={32} onClick={startRename}>
              <Icon name="pencil" size={14} color="#fff" />
            </GlassCircleButton>
          )}
          {!confirmingDelete && (
            <GlassCircleButton
              ariaLabel="Delete contact"
              size={32}
              onClick={() => {
                setRenaming(false)
                setConfirmingDelete(true)
              }}
            >
              <Icon name="trash" size={14} color="#fff" />
            </GlassCircleButton>
          )}
          <GradientInitialAvatar name={avatarKey} colors={avatarColors(avatarKey)} size={40} />
        </span>
      </div>

      <MessagingBanner />

      {inboxState === "catching-up" && !isL1 && (
        <div className="ww-chat__catchup">
          <Spinner size={14} />
          Catching up on messages…
        </div>
      )}

      {chatItems.length === 0 ? (
        <div className="ww-empty">
          <img src={emptyArt} alt="" width={118} height={121} />
          <GradientText size={18} weight={700}>
            No transactions yet
          </GradientText>
          <span>
            {payable ? "Send or request money" : isL1 ? "Deposit or withdraw" : "No activity yet"}
          </span>
        </div>
      ) : (
        <div className="ww-chat__body" ref={chatBody}>
          {chatItems.map((item, i) => (
            <Fragment key={item.kind === "text" ? item.id : `${item.message.id}-${i}`}>
              {(i === 0 || dateLabelOf(chatItems[i - 1]) !== dateLabelOf(item)) && (
                <div className="ww-chat__date">{dateLabelOf(item)}</div>
              )}
              {item.kind === "text" ? (
                <TextBubble item={item} leftName={avatarKey} rightName={ownHandle} />
              ) : (
                <ChatBubble
                  message={item.message}
                  leftName={avatarKey}
                  rightName={ownHandle}
                  actions={requestActions(item.message)}
                  onOpen={() => openMessage(item.message)}
                />
              )}
            </Fragment>
          ))}
        </div>
      )}

      {canText && !inlineCard && (
        <form
          className="ww-chat__composer"
          onSubmit={(e) => {
            e.preventDefault()
            void sendTextMessage()
          }}
        >
          <input
            className="ww-chat__composer-input"
            placeholder={`Message @${handle}`}
            aria-label="Message"
            maxLength={1000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button
            type="submit"
            className="zkm-btn-reset zkm-pressable ww-chat__composer-send"
            aria-label="Send message"
            disabled={!draft.trim() || sendingText}
          >
            {sendingText ? <Spinner size={16} /> : <Icon name="send" size={18} color="#fff" />}
          </button>
        </form>
      )}

      <div className="ww-chat__foot">
        {isL1 && !inlineCard && (
          <>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-chat__glassbtn"
              onClick={() => navigate("/deposit")}
            >
              Deposit
            </button>
            <PrimaryGradientButton
              title="Withdraw"
              style={{ flex: 1 }}
              onClick={() =>
                navigate("/withdraw", { state: { recipient: entry.address, alias: entry.name } })
              }
            />
          </>
        )}

        {payable && !inlineCard && (
          <>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-chat__glassbtn"
              onClick={() => setRequesting(true)}
            >
              Request
            </button>
            <PrimaryGradientButton
              title="Send"
              style={{ flex: 1 }}
              onClick={() => navigate(`/contacts/${idOrTag}/send`, { state: { from: "detail" } })}
            />
          </>
        )}

        {requesting && (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 12 }}>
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
            <div style={{ display: "flex", gap: 12 }}>
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-chat__glassbtn"
                onClick={() => {
                  setRequesting(false)
                  setRequestAmount("")
                }}
              >
                Cancel
              </button>
              <PrimaryGradientButton
                title={submitting ? "Requesting…" : "Request"}
                style={{ flex: 1 }}
                isDisabled={!validRequestAmount || submitting}
                onClick={() => void submitRequest()}
              />
            </div>
          </div>
        )}

        {renaming && (
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, marginBottom: 12 }}>Name this wallet</div>
            <TextField
              label="Name"
              placeholder="Wallet name"
              autoFocus
              value={alias}
              onChange={setAlias}
              onSubmit={() => void saveRename()}
            />
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 8 }}>
              Leave blank to show the address instead.
            </div>
            <div style={{ display: "flex", gap: 12, marginTop: 16 }}>
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-chat__glassbtn"
                disabled={savingAlias}
                onClick={() => setRenaming(false)}
              >
                Cancel
              </button>
              <PrimaryGradientButton
                title={savingAlias ? "Saving…" : "Save"}
                style={{ flex: 1 }}
                isDisabled={savingAlias}
                onClick={() => void saveRename()}
              />
            </div>
          </div>
        )}

        {confirmingDelete && !renaming && (
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>
              Delete {isL1 ? header.title : `@${handle}`}?
            </div>
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 16 }}>
              This only removes them from your device.
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-chat__glassbtn"
                onClick={() => setConfirmingDelete(false)}
              >
                Keep
              </button>
              <DestructiveActionButton title="Delete" onClick={() => void remove()} />
            </div>
          </div>
        )}
      </div>

      {requestDetail && (
        <RequestDetailModal
          requestId={requestDetail.id}
          initialStep={requestDetail.step}
          tag={handle}
          onClose={() => setRequestDetail(undefined)}
        />
      )}
      {txDetail && (
        <TxDetailModal
          row={txDetail.row}
          note={txDetail.note}
          onClose={() => setTxDetail(undefined)}
        />
      )}
      {depositDetail && (
        <DepositDetailModal
          record={depositDetail.record}
          onClose={() => setDepositDetail(undefined)}
        />
      )}
      {withdrawalDetail && (
        <WithdrawalDetailModal
          record={withdrawalDetail.record}
          amount={withdrawalDetail.amount}
          onClose={() => setWithdrawalDetail(undefined)}
        />
      )}
    </div>
  )
}
