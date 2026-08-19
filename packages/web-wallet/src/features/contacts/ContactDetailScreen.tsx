import { Fragment, useEffect, useState, useSyncExternalStore } from "react"
import { useNavigate, useParams } from "react-router-dom"
import {
  ContactStorage,
  TransactionStorage,
  RequestStorage,
  getActiveNetworkId,
  globalEventEmitter,
  resolveAssetConstants,
  updateSavedL1WalletContact,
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
  getXmtpInboxState,
  subscribeXmtpInboxState,
} from "../../platform/xmtp/xmtpLifecycle"
import { ChatBubble } from "./ChatBubble"
import { l2TxUrl } from "../../lib/explorer"
import { buildContactChat, selectedContactOf } from "./contactChat"
import {
  addressKindLabel,
  findContactEntry,
  l1AliasDraft,
  l1ContactHeader,
  removeIdentityOf,
} from "./contactsView"
import { declineRequestById, resolveXmtpAddress } from "./requestActions"
import { announceOutgoingRequest, newOutgoingRequest } from "./requestFlow"

/** Contact detail: identity header, delete, the payments chat — the chronological R15 record
 *  kinds (transfers, requests, paylinks, SIPA deposits, withdrawals) between the user and this
 *  contact — plus L2 payment-request actions and Send, or L1 Deposit + Withdraw. */
export function ContactDetailScreen() {
  const navigate = useNavigate()
  const back = useBack("/contacts")
  const { idOrTag } = useParams()
  const { tokenService } = useAssetContext()
  const [entry, setEntry] = useState<Contact | null | undefined>(undefined)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [alias, setAlias] = useState("")
  const [savingAlias, setSavingAlias] = useState(false)
  const [requesting, setRequesting] = useState(false)
  const [requestAmount, setRequestAmount] = useState("")
  const [submitting, setSubmitting] = useState(false)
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
    const storage = webStorage
    const config = getConfig()
    const txUrl = (txHash: string) => l2TxUrl(config.network, config.nodeUrl, txHash)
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
      setMessages(
        buildContactChat(
          entry,
          { transactions, requests, sipaDeposits, withdrawals: withdrawalStore.list() },
          txUrl,
        ),
      )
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

  // Compose: persist the outgoing row (the chat subscription renders the "Requested" bubble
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

  const declineRequest = (id: string) => {
    void declineRequestById(id).catch(console.warn)
  }

  if (entry === undefined) return null
  if (entry === null) {
    return (
      <div className="ww-flow">
        <ScreenNavBar title="Contact" onLeading={back} />
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            Contact not found.
          </div>
        </Card>
      </div>
    )
  }

  const isL1 = entry.addressKind === "ethereum-l1"
  const handle = entry.tag ?? entry.name
  const header = isL1 ? l1ContactHeader(entry) : { title: `@${handle}`, subtitle: "zk.money" }
  const avatarKey = isL1 ? header.title : handle
  // Payment rails need a completed handshake (payable L2 address) and a registered tag to
  // resolve against. L1 contacts are the bridge counterparty — Deposit + Withdraw only.
  const selected = selectedContactOf(entry)
  const payable = selected.addressKind === "aztec-l2" && Boolean(selected.address && entry.tag)
  const parsedAmount = Number.parseFloat(requestAmount)
  const validRequestAmount = Number.isFinite(parsedAmount) && parsedAmount > 0
  return (
    <div className="ww-flow">
      <ScreenNavBar
        title=""
        onLeading={back}
        trailing={
          !renaming ? (
            <div style={{ display: "flex", gap: 8 }}>
              {isL1 && (
                <GlassCircleButton ariaLabel="Edit name" onClick={startRename}>
                  <Icon name="pencil" size={14} color="#fff" />
                </GlassCircleButton>
              )}
              <GlassCircleButton
                ariaLabel="Delete contact"
                onClick={() => {
                  setRenaming(false)
                  setConfirmingDelete(true)
                }}
              >
                <Icon name="trash" size={14} color="#fff" />
              </GlassCircleButton>
            </div>
          ) : undefined
        }
      />

      <MessagingBanner />

      <section style={{ textAlign: "center", padding: "24px 0 8px" }}>
        <GradientInitialAvatar
          name={avatarKey}
          colors={avatarColors(avatarKey)}
          size={72}
          style={{ margin: "0 auto" }}
        />
        {isL1 ? (
          <button
            type="button"
            className="zkm-btn-reset"
            onClick={startRename}
            aria-label="Edit name"
            style={{
              fontSize: 22,
              fontWeight: 700,
              marginTop: 12,
              color: "inherit",
              cursor: "pointer",
            }}
          >
            {header.title}
          </button>
        ) : (
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 12 }}>{header.title}</div>
        )}
        <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 2 }}>
          {header.subtitle}
        </div>
        <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 10 }}>
          {addressKindLabel(entry)}
        </div>
      </section>

      {inboxState === "catching-up" && !isL1 && (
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

      {isL1 && !confirmingDelete && !renaming && (
        <div style={{ marginTop: "auto", padding: "16px 0", display: "flex", gap: 12 }}>
          <PrimaryGradientButton
            title="Deposit"
            buttonStyle="dark"
            style={{ flex: 1 }}
            onClick={() => navigate("/deposit")}
          />
          <PrimaryGradientButton
            title="Withdraw"
            style={{ flex: 1 }}
            onClick={() =>
              navigate("/withdraw", { state: { recipient: entry.address, alias: entry.name } })
            }
          />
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
            onClick={() => navigate(`/contacts/${idOrTag}/send`, { state: { from: "detail" } })}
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
            }}
          />
        </div>
      )}

      {renaming && (
        <Card radius={16} padding={16} style={{ marginTop: "auto" }}>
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
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 16 }}>
            <PrimaryGradientButton
              title={savingAlias ? "Saving…" : "Save"}
              isDisabled={savingAlias}
              onClick={() => void saveRename()}
            />
            <PrimaryGradientButton
              title="Cancel"
              buttonStyle="dark"
              isDisabled={savingAlias}
              onClick={() => setRenaming(false)}
            />
          </div>
        </Card>
      )}

      {confirmingDelete && !renaming && (
        <Card radius={16} padding={16} style={{ marginTop: "auto" }}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>
            Delete {isL1 ? header.title : `@${handle}`}?
          </div>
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
