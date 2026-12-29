import { amountError, decimalInput, parseAmount } from "../../parts/format"
import { useMemo, useRef, useState, type ReactNode } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { useOpenDeposit } from "../../registration/useOpenDeposit"
import { DepositScreen } from "../../deposit/DepositScreen/DepositScreen"
import { WithdrawFlow } from "../../withdraw/WithdrawFlow/WithdrawFlow"
import { useBridgeOutRoutes } from "../../withdraw/useWithdrawChains"
import { useSavedL1WalletList } from "../../../session/savedL1Wallets"
import { useActivationFirst } from "../../shell/useActivationFirst"
import type { Address } from "viem"
import { useActionState, useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import {
  requestAmountBucket,
  accountContacts,
  WalletError,
  contactRowFromEntry,
  isPaymentContactEntry,
  isUserLabel,
  sameChat,
  selectContactChat,
  updateSavedL1WalletContact,
  type SipaDeposit,
} from "@obsidion/front-core"
import { shortenAddressSm } from "@obsidion/wallet-features/shortenAddr"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { resolveAssetConstants } from "@obsidion/front-core/assets"
import { TRANSFER_MEMO_MAX_BYTES, truncateUtf8 } from "@obsidion/sdk"
import {
  ActionPill,
  BackButton,
  DateDivider,
  DropdownMenu,
  DropdownMenuList,
  GradientText,
  IdentityPill,
  MenuList,
  MenuListRow,
  PaymentBubble,
  PillButton,
  PrimaryGradientButton,
  PrivacyRating,
  SheetDragHandle,
  Spinner,
  TextField,
  TopNavIconButton,
  TwoPartyAmountCard,
  type DropdownMenuItem,
  type PaymentBubbleAction,
} from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { useAnalytics } from "../../../lib/analytics"
import { useBack } from "../../parts/hooks"
import { pageBottom, revealAboveKeyboard, useKeyboardInset } from "../../parts/keyboardInset"
import { useCompactLayout, usePhoneLayout } from "../../parts/usePhoneLayout"
import { contactBook } from "../../../session/contacts"
import { useSession } from "../../../session/session"
import { ActivityDetailHost, useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import { peerRows } from "@obsidion/wallet-features/flows/feedSources"
import { useFeed } from "../useFeed"
import { MessagingBanner } from "../../contacts/MessagingBanner/MessagingBanner"
import emptyArt from "../../../assets/contacts/empty-txns.webp"
import { DepositDetailModal } from "../../parts/DepositDetailModal/DepositDetailModal"
import { useAssetUnits } from "@obsidion/wallet-features/flows/token/useAssetUnits"
import { chatUnit, depositUnit } from "@obsidion/wallet-features/flows/token/assetUnits"
import { readsBridgeFills } from "@obsidion/wallet-features/flows/bridgeFillDetectors"
import { TxDetailModal } from "../TxDetailModal/TxDetailModal"
import { txNoteFor, txRowView, type ActivityRowView } from "../../parts/activityView"
import {
  bubbleOf,
  chatContactOf,
  chatMessageOf,
  withDays,
  type ChatMessage,
} from "@obsidion/wallet-features/contacts/contactChat"
import chatCopy from "@obsidion/wallet-features/contacts/contactChat.copy"
import { contactKindOf, contactRating } from "../../contacts/contactKinds"
import { ContactKindAvatar } from "../../contacts/ContactKindAvatar/ContactKindAvatar"
import { Modal } from "../../parts/Modal"
import { PrivacyRatedModal } from "../../parts/PrivacyBadge/PrivacyBadge"
import badgeCopy from "@obsidion/wallet-features/PrivacyBadge.copy"
import { useWalletPrivacy } from "@obsidion/wallet-features/flows/useWalletPrivacy"
import {
  contactDetail,
  findContactEntry,
  l1AliasDraft,
  l1ContactHeader,
  l2ContactHeader,
  removeIdentityOf,
} from "@obsidion/wallet-features/contacts/contactsView"
import {
  declineRequestById,
  resolveXmtpAddress,
} from "@obsidion/wallet-features/flows/contacts/requestActions"
import { requestBroadcaster } from "@obsidion/wallet-features/flows/contacts/inbox"
import remindCopy from "@obsidion/wallet-features/contacts/remind.copy"
import { useRemind } from "@obsidion/wallet-features/flows/contacts/useRemind"
import {
  announceOutgoingRequest,
  newOutgoingRequest,
} from "@obsidion/wallet-features/flows/contacts/requestFlow"
import { RequestDetailModal } from "../../contacts/RequestDetailModal/RequestDetailModal"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import { useRecipientUpgraded } from "@obsidion/wallet-features/flows/contacts/useRecipientUpgraded"
import { saveUnsavedContact } from "@obsidion/wallet-features/flows/contacts/unsavedContact"
import {
  contactLookupFlowDeps,
  openContactLookupFlow,
} from "@obsidion/wallet-features/flows/contacts/contactLookupFlow"
import type { WithdrawLocationState } from "../../../session/routeStates"
import styles from "./ContactDetailScreen.module.css"
import copy from "@obsidion/wallet-features/activity/ContactDetailScreen/ContactDetailScreen.copy"
import { fmt } from "../../../lib/fmt"
import { useDomEffect } from "../../parts/useDomEffect"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { l2ContactLabel } from "@obsidion/wallet-features/contactName"

/** Contact detail: identity header, delete, the payments chat — the chronological R15 record
 *  kinds (transfers, requests, paylinks, SIPA deposits, withdrawals) between the user and this
 *  contact — plus L2 payment-request actions and Send, or L1 Deposit + Withdraw. A registered tag
 *  that is not saved opens here too, with Add contact in place of delete. */
export function ContactDetailScreen() {
  // Another person is another page: no form, answer or late result carries over.
  const { idOrTag } = useParams()
  return (
    <ActivityDetailHost>
      <ContactDetail key={idOrTag} />
    </ActivityDetailHost>
  )
}

function ContactDetail() {
  const analytics = useAnalytics()
  const session = useSession()
  const assetUnits = useAssetUnits(session)
  const navigate = useNavigate()
  const openDeposit = useOpenDeposit()
  const activationFirst = useActivationFirst()
  const demo = session.page.demo.active()
  const guard = useScreenFlow(
    {
      state: useActionState(session, demo),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const phone = usePhoneLayout()
  const compact = useCompactLayout()
  const back = useBack("/contacts")
  const { idOrTag } = useParams()
  const tokenAddress = useStore(session.mainToken)?.address
  const networkId = useStore(session.page.networkId)
  const book = contactBook(session)
  const stored = useStore(book, (b) => findContactEntry(b.records, idOrTag ?? ""))
  const loaded = useStore(book, (b) => b.loaded)
  const unreadable = useStore(book, (b) => b.failed && !b.loaded)
  // What the visit first read of the book, and the registry's answer when it held nobody.
  const lookup = useScreenFlow({}, () =>
    openContactLookupFlow(contactLookupFlowDeps(session, book, idOrTag ?? "")),
  )
  const { first, unsaved, lookingUp, lookupFailed } = useStore(lookup.state)
  const firstSeen = first !== undefined ? first : stored ?? null
  const { entry, saved } = !loaded
    ? { entry: unreadable ? null : undefined, saved: true }
    : contactDetail(stored, firstSeen, unsaved)
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState("")
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [alias, setAlias] = useState("")
  const [savingAlias, setSavingAlias] = useState(false)
  const [renameError, setRenameError] = useState("")
  const [menuOpen, setMenuOpen] = useState(false)
  const [explainerOpen, setExplainerOpen] = useState(false)
  // A person still on an older zk.money keeps their history here but can't be paid or asked. A
  // request waits for the answer, and a form opened before it closes.
  const upgraded = useRecipientUpgraded(
    session,
    entry?.addressKind === "ethereum-l1" ? undefined : entry?.tag,
  )
  const notUpgraded = upgraded === false
  /** The open inline request form; undefined when closed, so closing also drops the draft. */
  const [draft, setRequestDraft] = useState<{ amount: string; note: string }>()
  const requestDraft = notUpgraded ? undefined : draft
  const [submitting, setSubmitting] = useState(false)
  const [requestDetail, setRequestDetail] = useState<{ id: string; step: "detail" | "confirm" }>()
  // An Ethereum address is rated by the same reads as the Withdraw picker's saved wallets.
  const asRated = useMemo(
    () =>
      entry?.addressKind === "ethereum-l1" ? [{ address: entry.address as Address, entry }] : [],
    [entry],
  )
  const rated = useWalletPrivacy(useSession(), asRated)
  const walletRating =
    entry?.addressKind === "ethereum-l1"
      ? contactRating({ addressKind: "ethereum-l1", address: entry.address }, rated)
      : undefined
  const host = useActivityHost()
  const requests = host.feed.csv.requests
  // The chat lists the rows exchanged with the contact's L2 addresses.
  const party = entry ? chatContactOf(entry) : undefined
  const peers =
    party?.addressKind === "aztec-l2" && party.address
      ? [party.address, ...(party.retiredAddresses ?? [])].join(",")
      : ""
  const chatRows = useMemo(
    () => peerRows(session.transfers, session.operations, peers ? peers.split(",") : []),
    [session.transfers, session.operations, peers],
  )
  const { feed } = useFeed({ rows: chatRows })
  // Kept while the bubbles and their day labels say the same, so a clock tick changes nothing.
  const { wallClock } = useSession().page
  const thread = useStore(
    wallClock,
    (now) => ({
      today: localDay(now),
      items: entry ? selectContactChat(feed, requests, chatContactOf(entry), now) : [],
    }),
    (a, b) => a.today === b.today && sameChat(a.items, b.items),
  )
  const messages = useMemo(
    () => thread.items.map((item) => chatMessageOf(item, thread.today, chatUnit(assetUnits, item))),
    [thread, assetUnits],
  )
  const [txDetail, setTxDetail] = useState<{ row: ActivityRowView; note?: string }>()
  const withdrawOpen = useActionVerdict(session, "withdraw", demo) === "open"
  const bridge = useBridgeOutRoutes()
  const savedWallets = useSavedL1WalletList(Infinity).wallets
  const [withdrawing, setWithdrawing] = useState(false)
  const [depositing, setDepositing] = useState(false)
  const [depositDetail, setDepositDetail] = useState<{
    record: SipaDeposit
    amount: string
  }>()
  const inboxState = useStore(session.xmtpCatchUp)
  const chatBody = useRef<HTMLDivElement>(null)
  const chatFooter = useRef<HTMLDivElement>(null)
  // Only a new message scrolls the chat to its end.
  const latestMessage = messages.at(-1)?.id
  useDomEffect(() => {
    const el = chatBody.current
    if (phone) {
      const footer = chatFooter.current
      const latest = footer?.getClientRects().length ? footer : el?.lastElementChild
      latest?.scrollIntoView({ block: "end" })
    } else if (el) el.scrollTop = el.scrollHeight
  }, [messages.length, latestMessage, phone])

  // Phones scroll the page, so the request form and its error can open below the fold.
  const requestAmountError = amountError(requestDraft?.amount ?? "")
  const requestAmountInvalid = Boolean(requestAmountError)
  const requesting = Boolean(requestDraft)
  useDomEffect(() => {
    if (phone && requesting) chatFooter.current?.scrollIntoView({ block: "end" })
  }, [phone, requesting, requestAmountInvalid])
  // The keyboard covers the page's foot, so the page needs room below the form to scroll it clear.
  const [panel, setPanel] = useState<HTMLDivElement | null>(null)
  useKeyboardInset(
    useMemo(() => ({ current: panel }), [panel]),
    phone,
    pageBottom,
  )
  const requestForm = useRef<HTMLDivElement>(null)

  const addToContacts = async () => {
    if (!entry || saved || adding) return
    setAdding(true)
    setAddError("")
    try {
      const result = await saveUnsavedContact(session, accountContacts(session), entry)
      if (result === "changed") setAddError(copy.errors.changed)
    } catch {
      setAddError(errorMessage(new WalletError("contact.unsaved")))
    } finally {
      setAdding(false)
    }
  }

  const remove = async () => {
    if (!entry) return
    await accountContacts(session).removeEntry(removeIdentityOf(entry))
    navigate("/contacts", { replace: true })
  }

  const startRename = () => {
    if (!entry || !saved) return
    const isL1 = entry.addressKind === "ethereum-l1"
    if (!isL1 && !entry.tag) return
    setConfirmingDelete(false)
    setRenameError("")
    setAlias(isL1 ? l1AliasDraft(entry) : l2ContactLabel(entry) ?? "")
    setRenaming(true)
  }

  const saveRename = async () => {
    if (!entry || savingAlias) return
    setSavingAlias(true)
    setRenameError("")
    try {
      if (entry.addressKind === "ethereum-l1") {
        await updateSavedL1WalletContact(accountContacts(session), {
          originalAddress: entry.address,
          provider: entry.l1Wallet?.provider ?? "unknown",
          address: entry.address,
          name: alias,
        })
      } else {
        // A 0x… name reads as a messaging address saved before the tag resolved, so it would
        // never show.
        if (/^0x[0-9a-f]+$/i.test(alias.trim())) {
          setRenameError(copy.errors.aliasIsAddress)
          return
        }
        // Blank goes back to the tag, which is what every zk.money contact saves under.
        const renamed = { ...entry, name: alias.trim() || entry.tag! }
        await accountContacts(session).modifyEntry(renamed, removeIdentityOf(entry))
      }
      setRenaming(false)
    } catch (e) {
      if (e instanceof WalletError && e.code === "contact.nameTaken") {
        setRenameError(copy.errors.aliasTaken)
      } else {
        session.page.platform.errors.report(e, "contact:rename")
      }
    } finally {
      setSavingAlias(false)
    }
  }

  // Compose: persist the outgoing row (the chat subscription renders the "Owes you" bubble
  // immediately), then announce over XMTP in the background — delivery is best-effort.
  const submitRequest = async () => {
    if (!entry?.tag || !requestDraft || submitting || upgraded !== true) return
    setSubmitting(true)
    try {
      const walletAsset = resolveAssetConstants(session.network).DAI
      const row = newOutgoingRequest(
        entry.tag,
        requestDraft.amount,
        walletAsset.decimals,
        session.page.now(),
        requestDraft.note,
      )
      if (!row) {
        session.page.platform.errors.report(
          new WalletError("request.invalidAmount"),
          "contact:request-compose",
        )
        return
      }
      await session.requests.add(row)
      analytics.fireEvent("request_created", {
        source: "contact",
        amount_bucket: requestAmountBucket(BigInt(row.amountAtomic), row.tokenDecimals),
      })
      setRequestDraft(undefined)
      const broadcaster = requestBroadcaster(session)
      const requesterTag = session.identity.get().value?.handle
      if (!broadcaster || !requesterTag || !tokenAddress || !networkId) return
      void announceOutgoingRequest(row, {
        broadcaster,
        resolveXmtpAddress: (tag) => resolveXmtpAddress(session, tag),
        requesterTag,
        // The wire value peers compare on receive.
        networkId,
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
    // Read once loaded: a request paid since may still show as pending.
    const row = (await session.requests.all()).find((r) => r.id === m.id)
    if (row?.status === "pending") host.send(row)
  }

  const { remind, stateOf: remindStateOf } = useRemind(
    session,
    tokenAddress,
    import.meta.env.DEV && session.page.demo.active(),
  )

  // Every bubble opens its own sheet.
  const openMessage = (m: ChatMessage) => {
    const { source } = m.item
    if (source.kind === "chatRequest") {
      const { request } = source
      // An open request to the account opens its pay sheet, until its payment is signed.
      if (m.role === "request-in" && request.status === "pending" && !notUpgraded)
        return host.openReceived(request)
      return setRequestDetail({ id: request.id, step: "detail" })
    }
    if (source.kind === "deposit")
      return setDepositDetail({ record: source.record, amount: m.amount })
    if (source.kind === "withdrawal")
      return host.open({ kind: "withdrawal", id: source.record.localId })
    if (source.kind === "withdrawalGroup")
      return host.open({ kind: "withdrawal", id: source.group.groupId })
    if (source.kind !== "tx" || !entry || !isPaymentContactEntry(entry)) return
    const row = txRowView(source, session.page.now())
    setTxDetail({
      row: { ...row, contact: row.contact ?? contactRowFromEntry(entry) },
      note: txNoteFor(row, [...requests]),
    })
  }

  // Open-request buttons: incoming → Decline / Pay, outgoing → Cancel / Remind. Cancel runs
  // through the detail modal's confirm step.
  const requestActions = (m: ChatMessage): PaymentBubbleAction[] | undefined => {
    if (m.role === "request-in") {
      const decline = {
        label: copy.actions.decline,
        onClick: () =>
          void declineRequestById(session, m.id).catch((cause: unknown) =>
            session.page.platform.errors.report(
              new WalletError("request.undeclined", m.id, { cause }),
              "contact:decline",
            ),
          ),
      }
      if (notUpgraded) return [decline]
      return [
        decline,
        {
          label: copy.actions.pay,
          primary: true,
          onClick: () =>
            void payRequest(m).catch((cause: unknown) =>
              session.page.platform.errors.report(
                new WalletError("request.unread", m.id, { cause }),
                "contact:pay-request",
              ),
            ),
        },
      ]
    }
    if (m.role === "request-out") {
      const state = remindStateOf(m.id, requests.find((r) => r.id === m.id)?.remindedAt)
      return [
        {
          label: copy.actions.cancelRequest,
          onClick: () => setRequestDetail({ id: m.id, step: "confirm" }),
        },
        {
          label: remindCopy[state],
          primary: true,
          loading: state === "sending",
          disabled: state === "sent",
          onClick: () => remind(m.id),
        },
      ]
    }
    return undefined
  }

  const bar = (children?: ReactNode) => (
    <div className={styles.bar}>
      <span className={styles.who}>
        <BackButton label={copy.back} onClick={back} />
        {children}
      </span>
    </div>
  )
  if (entry === undefined && !lookingUp) return null
  if (!entry) {
    return (
      <div className={styles.page}>
        {bar(<span className={styles.missingTitle}>{copy.contact}</span>)}
        <div className="ww-empty">
          {entry === undefined ? (
            <Spinner size={20} />
          ) : (
            <span>
              {lookupFailed || unreadable ? copy.errors.lookupFailed : copy.errors.notFound}
            </span>
          )}
        </div>
      </div>
    )
  }

  const isL1 = entry.addressKind === "ethereum-l1"
  const kind = contactKindOf({ addressKind: entry.addressKind, provider: entry.l1Wallet?.provider })
  const handle = entry.tag ?? entry.name
  const header = isL1 ? l1ContactHeader(entry) : l2ContactHeader(entry)
  const name = isL1 ? header.title : l2ContactLabel(entry) ?? `@${handle}`
  const subtitle = isL1
    ? isUserLabel(entry.name)
      ? shortenAddressSm(entry.address)
      : undefined
    : `${handle}.zk.money`
  const renamable = saved && (isL1 || Boolean(entry.tag))
  // Payment rails need a completed handshake (payable L2 address) and a tag registered on the
  // current zk.money. An Ethereum address is the bridge counterparty: Deposit and Withdraw only.
  const chat = chatContactOf(entry)
  const payable =
    !notUpgraded && chat.addressKind === "aztec-l2" && Boolean(chat.address && entry.tag)
  const parsedAmount = parseAmount(requestDraft?.amount ?? "")
  const validRequestAmount = Number.isFinite(parsedAmount) && parsedAmount > 0
  const inlineCard = confirmingDelete || renaming || !!requestDraft
  const rating = isL1
    ? walletRating
    : contactRating({ addressKind: "aztec-l2", address: entry.address }, rated)
  const menuItems: DropdownMenuItem[] = [
    ...(renamable ? [{ icon: "settings", label: copy.menu.editName, onSelect: startRename }] : []),
    ...(saved
      ? [
          {
            icon: "trash",
            label: copy.menu.delete,
            tone: "danger" as const,
            onSelect: () => {
              setRenaming(false)
              setConfirmingDelete(true)
            },
          },
        ]
      : []),
  ]
  const moreButton = (
    <TopNavIconButton
      icon="more-line"
      ariaLabel={copy.menu.more}
      hasPopup="menu"
      expanded={menuOpen}
      controls={menuOpen && !phone ? "contact-menu" : undefined}
      onClick={() => setMenuOpen(!menuOpen)}
    />
  )
  const toWallet = {
    recipient: entry.address as Address,
    name: entry.name,
    atAmount: true,
    ...(kind === "app" && { etherfi: true }),
  }
  // The withdrawal opens over this page. When it waits on something first (a refund, a move, a
  // backup, a tag), the route's gate says what.
  const withdraw = () =>
    guard("withdraw", () =>
      withdrawOpen
        ? setWithdrawing(true)
        : navigate("/withdraw", { state: { withdraw: toWallet } satisfies WithdrawLocationState }),
    )
  // The deposit opens over this page too, unless an owed registration sends it elsewhere.
  const deposit = () =>
    guard("deposit", () =>
      selectDepositRoute(session.owedRegistration.get()) === "/deposit"
        ? setDepositing(true)
        : openDeposit(),
    )
  const barActions = (
    <>
      {rating && (
        <PrivacyRating
          variant="pill"
          tones={[rating.ring.linked, rating.ring.activity, rating.ring.identity]}
          label={badgeCopy.meter[rating.level]}
          hideLabel={compact}
          ariaLabel={fmt(copy.privacy, {
            level: badgeCopy.level[rating.level],
            rated: badgeCopy.rated,
          })}
          onClick={() => setExplainerOpen(true)}
        />
      )}
      {menuItems.length > 0 &&
        (phone ? (
          moreButton
        ) : (
          <DropdownMenu
            id="contact-menu"
            ariaLabel={copy.menu.more}
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            items={menuItems}
          >
            {moreButton}
          </DropdownMenu>
        ))}
    </>
  )
  return (
    <div className={styles.page} ref={setPanel} data-testid="contact-page">
      <div className={styles.bar}>
        <span className={styles.who}>
          <BackButton label={copy.back} onClick={back} />
          <IdentityPill
            avatar={
              <ContactKindAvatar
                contact={{ addressKind: chat.addressKind, provider: entry.l1Wallet?.provider }}
                name={isL1 ? header.title : l2ContactLabel(entry) ?? handle}
                size={36}
                saved={saved}
              />
            }
            name={name}
            badge={
              saved && kind !== "friend" ? (compact ? copy.kindShort : copy.kind)[kind] : undefined
            }
            subtitle={subtitle}
          />
        </span>
        {/* A phone, and the compact width, group the ring and the more button in one pill (Figma
            2643:55394). */}
        {compact ? (
          <ActionPill>{barActions}</ActionPill>
        ) : (
          <span className={styles.barActions}>{barActions}</span>
        )}
      </div>

      {!saved && (
        <MenuList ariaLabel={copy.unsaved.title}>
          <MenuListRow
            title={copy.unsaved.title}
            control={
              !notUpgraded && (
                <PillButton
                  label={adding ? copy.unsaved.adding : copy.unsaved.add}
                  size="md"
                  disabled={adding}
                  onClick={() => activationFirst(() => void addToContacts())}
                />
              )
            }
          />
        </MenuList>
      )}
      {addError && (
        <p role="alert" className={styles.chatUnsavedError}>
          {addError}
        </p>
      )}

      <MessagingBanner />

      {inboxState === "catching-up" && !isL1 && (
        <div className={styles.chatCatchup}>
          <Spinner size={14} />
          {copy.catchingUp}
        </div>
      )}

      {messages.length === 0 && payable && saved && !entry.autoAdded ? (
        <div className={`ww-empty ${styles.empty}`}>
          <strong>{fmt(copy.empty.added, { handle })}</strong>
          <span>{copy.empty.addedBody}</span>
        </div>
      ) : messages.length === 0 ? (
        <div className={`ww-empty ${styles.empty}`}>
          <img src={emptyArt} alt="" width={118} height={121} />
          <GradientText size={18} weight={700}>
            {copy.empty.title}
          </GradientText>
          <span>{payable ? copy.empty.payable : isL1 ? copy.empty.l1 : copy.empty.none}</span>
        </div>
      ) : (
        <div className={styles.thread} ref={chatBody}>
          {withDays(messages).map((item) => {
            if (item.kind === "day") return <DateDivider key={item.key} label={item.label} />
            const view = bubbleOf(item.message, name, isL1)
            return (
              <PaymentBubble
                key={item.key}
                {...view}
                note={item.message.memo}
                actions={requestActions(item.message)}
                onOpen={() => openMessage(item.message)}
                openLabel={
                  item.message.role.startsWith("request-")
                    ? chatCopy.aria.request
                    : chatCopy.aria.transaction
                }
              />
            )
          })}
        </div>
      )}

      <div className={styles.foot} ref={chatFooter}>
        {notUpgraded && !inlineCard && (
          <div role="status" className={styles.chatNotUpgraded}>
            <strong>{recipientNotUpgradedCopy.title(handle)}</strong>
            <span>{recipientNotUpgradedCopy.chatHint}</span>
          </div>
        )}

        {kind === "wallet" && !inlineCard && (
          <>
            <PrimaryGradientButton
              title={copy.actions.deposit}
              buttonStyle="secondary"
              style={{ flex: 1 }}
              onClick={deposit}
            />
            <PrimaryGradientButton
              title={copy.actions.withdraw}
              style={{ flex: 1 }}
              onClick={withdraw}
            />
          </>
        )}

        {kind === "app" && !inlineCard && (
          <PrimaryGradientButton
            title={fmt(copy.actions.withdrawTo, { name })}
            style={{ flex: 1 }}
            onClick={withdraw}
          />
        )}

        {payable && !inlineCard && (
          <>
            <PrimaryGradientButton
              title={copy.actions.request}
              buttonStyle="secondary"
              style={{ flex: 1 }}
              onClick={() =>
                activationFirst(() =>
                  guard("receive", () => setRequestDraft({ amount: "", note: "" })),
                )
              }
            />
            <PrimaryGradientButton
              title={copy.actions.send}
              style={{ flex: 1 }}
              onClick={() =>
                guard("send", () =>
                  navigate(`/contacts/${idOrTag}/send`, {
                    state: { from: "detail", contact: entry, saved },
                  }),
                )
              }
            />
          </>
        )}

        {requestDraft && (
          <div
            ref={requestForm}
            onFocus={() => {
              if (phone && requestForm.current) void revealAboveKeyboard(requestForm.current)
            }}
            style={{ flex: 1, display: "flex", flexDirection: "column", gap: 12 }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <TwoPartyAmountCard
                role="youRequest"
                cornerStyle="top"
                className={[
                  "zkm-field-focus",
                  styles.requestCard,
                  requestAmountError && styles.chatRequestCardError,
                ]
                  .filter(Boolean)
                  .join(" ")}
                person={{
                  name: l2ContactLabel(entry) ?? handle,
                  handle: `@${handle}`,
                  saved,
                }}
                amount={
                  <input
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    autoFocus
                    inputMode="decimal"
                    placeholder="0.00"
                    value={requestDraft.amount}
                    onChange={(e) =>
                      setRequestDraft({ ...requestDraft, amount: decimalInput(e.target.value) })
                    }
                    aria-label={copy.requestForm.amount}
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
              <div
                className={`zkm-two-party-card ${styles.requestCard}`}
                style={{ borderRadius: "4px 4px 12px 12px" }}
              >
                <input
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="sentences"
                  spellCheck={true}
                  placeholder={copy.requestForm.note}
                  value={requestDraft.note}
                  onChange={(e) =>
                    setRequestDraft({
                      ...requestDraft,
                      note: truncateUtf8(e.target.value, TRANSFER_MEMO_MAX_BYTES),
                    })
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && validRequestAmount && !submitting) void submitRequest()
                  }}
                  aria-label={copy.requestForm.noteLabel}
                  style={{
                    width: "100%",
                    background: "transparent",
                    border: "none",
                    outline: "none",
                    color: "inherit",
                    font: "inherit",
                    fontSize: 15,
                  }}
                />
              </div>
            </div>
            {requestAmountError && (
              <p role="alert" className="zkm-field__error" style={{ margin: 0 }}>
                {requestAmountError}
              </p>
            )}
            <div style={{ display: "flex", gap: 12 }}>
              <PrimaryGradientButton
                title={copy.actions.cancel}
                buttonStyle="secondary"
                style={{ flex: 1 }}
                onClick={() => setRequestDraft(undefined)}
              />
              <PrimaryGradientButton
                title={submitting ? copy.actions.requesting : copy.actions.request}
                style={{ flex: 1 }}
                isDisabled={!validRequestAmount || submitting || upgraded !== true}
                onClick={() => void submitRequest()}
              />
            </div>
          </div>
        )}

        {renaming && (
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, marginBottom: 12 }}>{copy.rename}</div>
            <TextField
              label={copy.renameForm.name}
              placeholder={copy.renameForm.placeholder}
              autoCapitalize="words"
              autoFocus
              value={alias}
              onChange={setAlias}
              onSubmit={() => void saveRename()}
            />
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 8 }}>
              {isL1 ? copy.renameForm.blankAddress : fmt(copy.renameForm.blankTag, { handle })}
            </div>
            {renameError && (
              <p role="alert" className={styles.chatUnsavedError}>
                {renameError}
              </p>
            )}
            <div style={{ display: "flex", gap: 12, marginTop: 16 }}>
              <PrimaryGradientButton
                title={copy.actions.cancel}
                buttonStyle="secondary"
                style={{ flex: 1 }}
                isDisabled={savingAlias}
                onClick={() => setRenaming(false)}
              />
              <PrimaryGradientButton
                title={savingAlias ? copy.renameForm.saving : copy.renameForm.save}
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
              {fmt(copy.deleteConfirm.title, { name: header.title })}
            </div>
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 16 }}>
              {copy.deleteConfirm.body}
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <PrimaryGradientButton
                title={copy.deleteConfirm.keep}
                buttonStyle="secondary"
                style={{ flex: 1 }}
                onClick={() => setConfirmingDelete(false)}
              />
              <PrimaryGradientButton
                title={copy.deleteConfirm.delete}
                buttonStyle="danger"
                style={{ flex: 1 }}
                onClick={() => void remove()}
              />
            </div>
          </div>
        )}
      </div>

      {menuOpen && phone && (
        <Modal
          variant="bare"
          label={copy.menu.more}
          className={styles.sheet}
          onClose={() => setMenuOpen(false)}
        >
          <SheetDragHandle />
          <DropdownMenuList items={menuItems} onPick={() => setMenuOpen(false)} />
        </Modal>
      )}
      {explainerOpen && (
        <PrivacyRatedModal
          {...(kind === "friend" && { note: badgeCopy.friendNote })}
          onClose={() => setExplainerOpen(false)}
        />
      )}
      {requestDetail && (
        <RequestDetailModal
          requestId={requestDetail.id}
          initialStep={requestDetail.step}
          tag={handle}
          saved={saved}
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
      {withdrawing && bridge.routesKnown && (
        <WithdrawFlow
          entry={toWallet}
          routes={bridge.routes}
          l1ChainId={session.page.config.l1ChainId}
          onClose={() => setWithdrawing(false)}
        />
      )}
      {depositing && (
        <DepositScreen
          over={{
            saved: savedWallets.find(
              (w) => w.address.toLowerCase() === entry.address.toLowerCase(),
            ),
            onClose: () => setDepositing(false),
          }}
        />
      )}
      {depositDetail && (
        <DepositDetailModal
          session={session}
          readsFills={readsBridgeFills(session.page.config)}
          record={depositDetail.record}
          unit={depositUnit(assetUnits, depositDetail.record)}
          onClose={() => setDepositDetail(undefined)}
        />
      )}
    </div>
  )
}
