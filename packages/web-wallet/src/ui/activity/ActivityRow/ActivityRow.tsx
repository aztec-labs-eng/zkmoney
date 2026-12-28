import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  ActivityListRow,
  GradientInitialAvatar,
  TileBadge,
  type IconName,
  type StatusLabel,
  type TransactionRowAction,
} from "@obsidion/web-ds"
import {
  depositDetailId,
  isSettledSipaPhase,
  upgradeRunValue,
  withdrawalGroupAmount,
  worstWithdrawalPhase,
  type BridgeInRecord,
  type FeedItem,
  type WithdrawalExit,
  type WithdrawalRecord,
  bridgeInReturned,
} from "@obsidion/front-core"
import processingReasonCopy from "@obsidion/wallet-features/deposit/processingReason.copy"
import withdrawalPhaseCopy from "@obsidion/wallet-features/withdraw/withdrawalPhase.copy"
import { WITHDRAWAL_PHASE_COPY } from "@obsidion/wallet-features/withdraw/withdrawalPhase"
import { useEnsName, useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import remindCopy from "@obsidion/wallet-features/contacts/remind.copy"
import { contactDisplayName } from "@obsidion/wallet-features/contacts/contactsView"
import { taggedPayerName } from "@obsidion/wallet-features/splits/splitPayer"
import { SavingsMoveRow } from "../../savings/SavingsMoveRow/SavingsMoveRow"
import { paylinkRowShareUrl } from "@obsidion/wallet-features/flows/shortLinks"
import { upgradeRunTitle } from "@obsidion/wallet-features/migration/upgradeCopy"
import { bridgeInCoinFigure, bridgeInPaid } from "@obsidion/wallet-features/deposit/bridgeInView"
import { bridgeTokenLabel } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import { upgradeRunAccount } from "@obsidion/wallet-features/flows/migration/upgradeRunAccount"
import {
  oldVersionRefundOffer,
  withdrawalSent,
} from "@obsidion/wallet-features/flows/withdraw/oldVersionWithdrawals"
import { useL1Links } from "../../parts/detailRows"
import { rowTimestamp, shortL1Addr, tokenFigure, usdFigure } from "../../parts/format"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { ChainIcon } from "../../parts/ChainIcon/ChainIcon"
import {
  depositRowAmount,
  depositRowStatusLabel,
  requestAmountText,
  rowView,
  type RowItem,
  upgradeRowStatusLabel,
} from "../../parts/activityView"
import copy from "../../parts/ActivityRow.copy"
import dappCopy from "@obsidion/wallet-features/activity/dappCall.copy"
import { dappCallNames, dappSite } from "@obsidion/wallet-features/activity/dappCallView"
import { l2TxUrl } from "../../../lib/explorer"
import styles from "./ActivityRow.module.css"
import { backupFeeStatus, backupFundingTitle, backupHoldLine } from "../../parts/backupFee"
import { withdrawalHeroAmount } from "../../withdraw/WithdrawalDetailModal"
import { useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import { useContactDirectory } from "../../../session/contacts"
import { useNavigate } from "react-router-dom"
import { useClaimSources } from "@obsidion/wallet-features/flows/notifications/useClaimSources"
import { paidLinkFace } from "@obsidion/wallet-features/flows/activity/paidLinkFace"
import entryCopy from "../ActivityFeedEntry/ActivityFeedEntry.copy"

export type Of<K extends FeedItem["kind"]> = Extract<FeedItem, { kind: K }>

/** Feed-row wording per phase, from the shared copy table; a `done` withdrawal carries no status. */
export const phaseLabel = (phase: WithdrawalRecord["phase"]) =>
  WITHDRAWAL_PHASE_COPY[phase].pill as StatusLabel | undefined

const gradient = "gradient" as const

/** A release is sent by the user, as a stalled finalize is. */
export const exitTitle = (exit: WithdrawalExit): string =>
  exit === "refund" ? copy.action.recover : copy.action.finalize

/**
 * What a feed item's row opens, and the buttons it carries for what needs the user: a link's
 * recovery and share, a stuck exit, a deposit's sweep or recovery. An unpaid request's are its row's.
 */
export function useRowBehavior(item: FeedItem): {
  open: () => void
  actions: TransactionRowAction[]
} {
  const host = useActivityHost()
  const phone = usePhoneLayout()
  const { l1TxUrl } = useL1Links()
  const { page } = useSession()
  const now = useStore(page.wallClock)
  const navigate = useNavigate()
  switch (item.kind) {
    case "tx":
    case "link": {
      const row = rowView(item, localDay(now))
      const paylink = row.canShare ? row.paylink : undefined
      const figure = row.amount.replace(/^[+-]/, "")
      return {
        open: () => host.open({ kind: "tx", item }),
        actions: [
          ...(row.creatorAction
            ? [
                {
                  title:
                    row.creatorAction === "reclaim" ? copy.action.reclaim : copy.action.cancelLink,
                  onClick: () => host.linkRecovery(item),
                },
              ]
            : []),
          ...(paylink
            ? [
                phone
                  ? {
                      title: copy.action.share,
                      actionStyle: gradient,
                      onClick: () =>
                        host.shareLink(
                          paylinkRowShareUrl(host.links, paylink, host.network),
                          fmt(copy.shareText, { amount: figure }),
                        ),
                    }
                  : {
                      title:
                        host.copiedLinkId === row.id ? copy.action.copied : copy.action.copyLink,
                      actionStyle: gradient,
                      onClick: () =>
                        host.copyLink(
                          row.id,
                          paylinkRowShareUrl(host.links, paylink, host.network),
                        ),
                    },
              ]
            : []),
        ],
      }
    }
    case "withdrawal": {
      const { record, exit, delayed } = item
      const hash = record.l2TxHash
      return {
        open: () => host.open({ kind: "withdrawal", id: record.localId }),
        actions: [
          ...(delayed && hash
            ? [{ title: copy.action.checkAgain, onClick: () => host.checkAgain(hash) }]
            : []),
          ...(exit
            ? [
                {
                  title: exitTitle(exit),
                  actionStyle: gradient,
                  onClick: () => host.withdrawalExit(record, exit),
                },
              ]
            : []),
        ],
      }
    }
    case "withdrawalGroup": {
      const { exit } = item
      const hash = item.delayed?.l2TxHash
      return {
        open: () => host.open({ kind: "withdrawal", id: item.group.groupId }),
        actions: [
          ...(hash
            ? [{ title: copy.action.checkAgain, onClick: () => host.checkAgain(hash) }]
            : []),
          ...(exit
            ? [
                {
                  title: exitTitle(exit.exit),
                  actionStyle: gradient,
                  onClick: () => host.withdrawalExit(exit.record, exit.exit),
                },
              ]
            : []),
        ],
      }
    }
    case "deposit": {
      const { offer } = item
      return {
        open: () => host.open({ kind: "deposit", address: depositDetailId(item) }),
        actions: offer
          ? [
              {
                title: offer.action === "sweep" ? copy.action.sweepRow : copy.action.recover,
                actionStyle: gradient,
                onClick: () => host.depositExit(item),
              },
            ]
          : [],
      }
    }
    case "oldVersionWithdrawal": {
      const { record } = item
      const stuck = oldVersionRefundOffer(record, now)
      const hash = record.refunds.at(-1)?.l1TxHash
      const url = hash && l1TxUrl(hash)
      return {
        open: () => {
          if (url) window.open(url, "_blank", "noopener")
        },
        actions: stuck
          ? [
              {
                title: copy.action.processManually,
                actionStyle: gradient,
                onClick: () => host.oldVersionExit(record, stuck),
              },
            ]
          : [],
      }
    }
    case "request":
      return {
        open: () =>
          item.role === "outgoingLink"
            ? host.open({ kind: "requestLink", id: item.request.id })
            : item.role === "incoming"
            ? host.openReceived(item.request)
            : host.open({ kind: "sentRequest", id: item.request.id }),
        actions: [],
      }
    case "paidLink": {
      // A split's share opens the split, with everyone who splits the bill.
      const { split } = item.request
      return {
        open: split
          ? () => navigate(`/splits/${split.index}`)
          : () => host.open({ kind: "requestLink", id: item.id }),
        actions: [],
      }
    }
    case "upgrade":
      return { open: () => host.open({ kind: "upgradeRun", id: item.run.run }), actions: [] }
    case "dappCall": {
      // No detail screen: the transaction opens in the block explorer once it has a hash.
      const { txHash } = item.op
      const url = txHash && l2TxUrl(page.config.network, page.config.nodeUrl, txHash)
      return {
        open: () => {
          if (url) window.open(url, "_blank", "noopener")
        },
        actions: [],
      }
    }
    case "move":
      return { open: () => host.open({ kind: "savings", id: item.id }), actions: [] }
    case "registration":
      return { open: () => host.registration?.open(), actions: [] }
    case "bridgeIn":
      return { open: () => host.open({ kind: "bridgeIn", id: item.record.id }), actions: [] }
  }
}

/** Pending request: Decline/Send incoming, Cancel/Remind to a contact, Cancel/Copy link on a link. */
export function useRequestRow(item: Of<"request">) {
  const host = useActivityHost()
  const { request, role, contact } = item
  const link = role === "outgoingLink"
  const tag = request.contactTag
  const remind = host.remindState(request.id, request.remindedAt)
  const open = () =>
    link
      ? host.open({ kind: "requestLink", id: request.id })
      : role === "incoming"
      ? host.openReceived(request)
      : host.open({ kind: "sentRequest", id: request.id })
  const actions: TransactionRowAction[] =
    role === "incoming"
      ? [
          { title: copy.action.decline, onClick: () => host.decline(request.id) },
          { title: copy.action.pay, actionStyle: gradient, onClick: () => host.send(request) },
        ]
      : role === "outgoingContact"
      ? [
          {
            title: copy.action.cancelRequest,
            onClick: () => host.open({ kind: "cancelRequest", id: request.id }),
          },
          {
            title: remindCopy[remind],
            actionStyle: gradient,
            isLoading: remind === "sending",
            isDisabled: remind === "sent",
            onClick: () => host.remind(request.id),
          },
        ]
      : [
          {
            title: copy.action.cancelRequest,
            onClick: () => host.open({ kind: "cancelLink", id: request.id }),
          },
          {
            title: host.copiedLinkId === request.id ? copy.action.copied : copy.action.copyLink,
            actionStyle: gradient,
            onClick: () => {
              const url = host.requestUrl(request)
              if (url) host.copyLink(request.id, url)
            },
          },
        ]
  return {
    open,
    actions,
    link,
    tag,
    counterparty: link
      ? copy.counterparty.requestLink
      : contact
      ? contactDisplayName(contact)
      : fmt(copy.counterparty.tag, { tag }),
    status:
      role === "incoming"
        ? copy.status.youOwe
        : role === "outgoingContact"
        ? copy.status.owesYou
        : item.detected
        ? copy.status.paymentDetected
        : copy.status.unpaid,
    amount: requestAmountText(item.amount, role === "incoming" ? "-" : "+", link),
    anyAmount: link && item.amount.atomic === 0n,
  }
}

function RequestRow({
  item,
  compact,
  now,
}: {
  item: Of<"request">
  compact: boolean
  now: number
}) {
  const { open, actions, link, tag, counterparty, status, amount, anyAmount } = useRequestRow(item)
  return (
    <ActivityListRow
      counterparty={counterparty}
      counterpartyBadge={link ? undefined : copy.badge.requested}
      timestamp={rowTimestamp(item.ts, now)}
      amount={amount}
      amountMuted={anyAmount}
      statusLabel={status}
      avatarIcon={link ? "link" : undefined}
      avatar={
        tag ? (
          <GradientInitialAvatar
            name={(item.contact ? contactDisplayName(item.contact) : tag).replace(/^@/, "")}
            size={40}
            tone={item.contact ? "friend" : "other"}
          />
        ) : undefined
      }
      actions={compact ? [] : actions}
      onClick={open}
      ariaLabel={copy.aria.request}
    />
  )
}

function TxRow({ item, now }: { item: RowItem; now: number }) {
  const { open, actions } = useRowBehavior(item)
  const row = rowView(item, now)
  return (
    <ActivityListRow
      counterparty={row.counterparty}
      timestamp={row.timestamp}
      amount={row.amount}
      statusLabel={row.statusLabel}
      avatarIcon={row.avatarIcon}
      avatar={
        row.contact ? (
          <GradientInitialAvatar
            name={row.contact.name}
            size={40}
            tone={row.contact.addressKind === "ethereum-l1" ? "other" : "friend"}
          />
        ) : undefined
      }
      onClick={open}
      ariaLabel={copy.aria.transaction}
      actions={actions}
    />
  )
}

function WithdrawalRow({ item, now }: { item: Of<"withdrawal">; now: number }) {
  const { open, actions } = useRowBehavior(item)
  const { withdrawalUnit } = useActivityHost()
  const { record, intent, registrationTag, delayed, fee, cost } = item
  const migration = intent === "migration"
  // A burn to a backup passkey's deposit address pays for the key; the add has this one row.
  const backup = intent === "backup"
  const ensName = useEnsName(record.recipient, useSession().page.chain.ensName)
  return (
    <ActivityListRow
      counterparty={
        migration
          ? copy.counterparty.upgrade
          : backup
          ? backupFundingTitle(item, copy.counterparty.backupPasskeyFee)
          : registrationTag
          ? fmt(copy.counterparty.tag, { tag: registrationTag })
          : record.recipientAlias ?? ensName ?? shortL1Addr(record.recipient)
      }
      counterpartyBadge={
        // In flight, the status pill says where the exit is.
        migration
          ? record.phase === "done"
            ? copy.badge.leftOldVersion
            : undefined
          : backup
          ? undefined
          : registrationTag
          ? copy.badge.registration
          : record.source === "paylink"
          ? copy.badge.paylinkToEthereum
          : undefined
      }
      timestamp={
        delayed
          ? copy.stuck
          : (fee && backupHoldLine(fee, record.tokenDecimals)) ?? rowTimestamp(item.ts, now)
      }
      amount={withdrawalHeroAmount(record, fee?.amount ?? cost, withdrawalUnit(record))}
      statusLabel={backup ? backupFeeStatus(item) : phaseLabel(record.phase)}
      avatar={
        record.bridgeOut ? (
          <BridgeAvatar
            chainId={record.bridgeOut.chainId}
            name={record.bridgeOut.chainName}
            badge="tray-withdraw"
          />
        ) : migration || backup ? undefined : (
          <EthereumAvatar />
        )
      }
      avatarIcon={backup ? "key" : "wallet"}
      onClick={open}
      ariaLabel={
        item.running
          ? copy.aria.backupProgress
          : backup
          ? copy.aria.backupPasskey
          : copy.aria.withdrawal
      }
      actions={actions}
    />
  )
}

function GroupRow({ item, now }: { item: Of<"withdrawalGroup">; now: number }) {
  const { open, actions } = useRowBehavior(item)
  const { group, head, delayed } = item
  return (
    <ActivityListRow
      counterparty={head.recipientAlias ?? shortL1Addr(head.recipient)}
      counterpartyBadge={copy.badge.freshAddress}
      timestamp={delayed ? copy.stuck : rowTimestamp(item.ts, now)}
      amount={`-${usdFigure(withdrawalGroupAmount(group))}`}
      statusLabel={
        item.unsent ? withdrawalPhaseCopy.fundsUnsent : phaseLabel(worstWithdrawalPhase(group))
      }
      avatar={<EthereumAvatar />}
      avatarIcon="wallet"
      onClick={open}
      ariaLabel={copy.aria.withdrawal}
      actions={actions}
    />
  )
}

/** One upgrade: its batches and the deposits they bring, as one row until every one has arrived. */
function UpgradeRow({ item, now }: { item: Of<"upgrade">; now: number }) {
  const host = useActivityHost()
  const { run } = item
  const total = run.legs.length
  const value = upgradeRunValue(run, host.upgradePricing)
  return (
    <ActivityListRow
      counterparty={upgradeRunTitle[upgradeRunAccount(useSession().page.config, run.run)]}
      counterpartyBadge={
        run.complete
          ? total === 1
            ? copy.badge.oneTransfer
            : fmt(copy.badge.transfers, { count: total })
          : fmt(copy.badge.arrivedOf, { arrived: run.arrived, total })
      }
      timestamp={rowTimestamp(run.time, now)}
      amount={
        value === undefined
          ? copy.amount.unknown
          : `+${usdFigure(formatUnits(value, DEFAULT_DECIMALS))}`
      }
      statusLabel={upgradeRowStatusLabel(run)}
      avatarIcon="wallet"
      onClick={() => host.open({ kind: "upgradeRun", id: run.run })}
      ariaLabel={copy.aria.upgrade}
    />
  )
}

function DepositRow({ item, now }: { item: Of<"deposit">; now: number }) {
  const host = useActivityHost()
  const { open, actions } = useRowBehavior(item)
  const { record, offer, subline, arriving, intent } = item
  return (
    <ActivityListRow
      counterparty={
        intent === "registration"
          ? fmt(copy.counterparty.tag, { tag: item.tag! })
          : intent === "migration"
          ? copy.counterparty.upgrade
          : intent === "backup"
          ? backupFundingTitle(item)
          : item.bridgeIn
          ? copy.counterparty.bridgeIn
          : copy.counterparty.deposit
      }
      counterpartyBadge={
        intent === "registration"
          ? copy.badge.registration
          : (intent === "migration" || intent === "backup") &&
            !item.stopped &&
            isSettledSipaPhase(record.phase)
          ? copy.badge.arrived
          : undefined
      }
      timestamp={
        subline === "stuck"
          ? copy.stuck
          : subline
          ? processingReasonCopy[subline.reason].short
          : rowTimestamp(item.ts, now)
      }
      amount={
        arriving
          ? arriving.net !== undefined
            ? `+${usdFigure(formatUnits(arriving.net, DEFAULT_DECIMALS))}`
            : ""
          : depositRowAmount(
              record,
              !!offer,
              host.depositDecimals(record.tokenAddress),
              host.depositUnit(record),
            )
      }
      statusLabel={arriving ? copy.status.pending : depositRowStatusLabel(record)}
      avatar={
        item.bridgeIn && (
          <BridgeAvatar
            chainId={item.bridgeIn.originChainId}
            name={host.chainName(item.bridgeIn.originChainId)}
            badge="arrow-down-circle"
          />
        )
      }
      avatarIcon="arrow-down-circle"
      onClick={open}
      ariaLabel={copy.aria.deposit}
      actions={actions}
    />
  )
}

/** A "Withdraw to Ethereum" run from old versions; it opens its last refund on Ethereum. */
function OldVersionWithdrawalRow({ item }: { item: Of<"oldVersionWithdrawal"> }) {
  const { open, actions } = useRowBehavior(item)
  const { page } = useSession()
  const { record } = item
  const now = useStore(page.wallClock)
  return (
    <ActivityListRow
      counterparty={shortL1Addr(record.to)}
      counterpartyBadge={copy.badge.oldVersion}
      timestamp={
        oldVersionRefundOffer(record, now) ? copy.stuck : rowTimestamp(record.startTime, now)
      }
      amount={`-${usdFigure(formatUnits(withdrawalSent(record), DEFAULT_DECIMALS))}`}
      statusLabel={record.phase === "done" ? undefined : copy.status.releasing}
      avatar={<EthereumAvatar />}
      avatarIcon="arrow.up.right"
      onClick={open}
      ariaLabel={copy.aria.oldVersionWithdrawal}
      actions={actions}
    />
  )
}

export const BRIDGE_IN_LABEL: Record<BridgeInRecord["status"], StatusLabel> = {
  signing: "Pending",
  pending: "Pending",
  filled: "Receiving",
  refunded: "Refunded",
  expired: "Expired",
  failed: "Failed",
}

/** A cross-chain row's avatar: the other chain, badged with the direction. */
function BridgeAvatar({
  chainId,
  name,
  badge,
}: {
  chainId: number
  name: string
  badge: IconName
}) {
  return (
    <span className={styles.avatar}>
      <ChainIcon chainId={chainId} name={name} size={40} />
      <TileBadge state="brand" icon={badge} />
    </span>
  )
}

/** A withdrawal to Ethereum. */
function EthereumAvatar() {
  const { l1ChainId } = useActivityHost()
  return <BridgeAvatar chainId={l1ChainId} name={copy.ethereum} badge="tray-withdraw" />
}

/**
 * A bridge-in from another chain: what lands while it bridges, what it returns once it ends short.
 * One that pays someone else is a payment to them.
 */
function BridgeInRow({ item, now }: { item: Of<"bridgeIn">; now: number }) {
  const host = useActivityHost()
  const { page } = useSession()
  const { record, pays } = item
  const { contacts } = useContactDirectory()
  const back = record.status !== "pending" && record.status !== "filled"
  const returned = bridgeInReturned(record)
  return (
    <ActivityListRow
      counterparty={pays ? taggedPayerName(pays.payee, contacts) : copy.counterparty.bridgeIn}
      timestamp={rowTimestamp(record.startTime, now)}
      amount={
        back
          ? tokenFigure(
              formatUnits(returned.amount, returned.decimals),
              bridgeTokenLabel(page.config, "in", record.originChainId, returned.symbol),
            )
          : `${pays ? "-" : "+"}${
              bridgeInCoinFigure(record) ??
              usdFigure(formatUnits(BigInt(record.outputAmount), record.outputDecimals))
            }`
      }
      statusLabel={bridgeInPaid(record) ? copy.status.paid : BRIDGE_IN_LABEL[record.status]}
      avatar={
        <BridgeAvatar
          chainId={record.originChainId}
          name={host.chainName(record.originChainId)}
          badge={pays ? "arrow-up-circle" : "arrow-down-circle"}
        />
      }
      onClick={() => host.open({ kind: "bridgeIn", id: record.id })}
      ariaLabel={copy.aria.bridgeIn}
    />
  )
}

/** A paid request link: who paid it, and how where the money did not come into the account. */
function PaidLinkRow({ item, now }: { item: Of<"paidLink">; now: number }) {
  const host = useActivityHost()
  const { open } = useRowBehavior(item)
  const { contacts } = useContactDirectory()
  const claims = useClaimSources(useSession(), contacts)
  const face = paidLinkFace(item.request, host.feed.csv.transactions, claims)
  return (
    <ActivityListRow
      counterparty={face.payer ?? entryCopy.title.someoneViaLink}
      timestamp={[face.method, rowTimestamp(item.ts, now)].filter(Boolean).join(" · ")}
      amount={requestAmountText(item.amount, face.outside ? "" : "+", true)}
      amountMuted={item.amount.atomic === 0n}
      statusLabel={copy.status.paid}
      avatarIcon="link"
      onClick={open}
      ariaLabel={copy.aria.requestLink}
    />
  )
}

/** A connected dapp's transaction: the site, the calls it ran, and its state while it runs. */
function DappCallRow({ item, now }: { item: Of<"dappCall">; now: number }) {
  const { open } = useRowBehavior(item)
  const { origin, calls } = item.op.payload
  const status =
    item.op.state === "failed" ? copy.status.failed : item.pending ? copy.status.pending : undefined
  return (
    <ActivityListRow
      counterparty={dappSite(origin)}
      counterpartyBadge={dappCopy.app}
      timestamp={[dappCallNames(calls), rowTimestamp(item.ts, now)].join(" · ")}
      amount=""
      statusLabel={status}
      avatarIcon="plugs-connected"
      onClick={open}
      ariaLabel={copy.aria.dappCall}
    />
  )
}

/** The rows a feed item draws. `compact`: an unpaid request as a plain row that opens its detail. */
export function ActivityRow({ item, compact = false }: { item: FeedItem; compact?: boolean }) {
  const host = useActivityHost()
  const today = useStore(useSession().page.wallClock, localDay)
  switch (item.kind) {
    case "request":
      return <RequestRow item={item} compact={compact} now={today} />
    case "paidLink":
      return <PaidLinkRow item={item} now={today} />
    case "tx":
    case "link":
      return <TxRow item={item} now={today} />
    case "upgrade":
      return <UpgradeRow item={item} now={today} />
    case "dappCall":
      return <DappCallRow item={item} now={today} />
    case "withdrawalGroup":
      return <GroupRow item={item} now={today} />
    case "withdrawal":
      return <WithdrawalRow item={item} now={today} />
    case "move":
      return (
        <SavingsMoveRow
          move={item.move}
          state={item.state}
          perspective="main"
          now={today}
          price={host.movePrice(item.move.holdingId)}
          into={host.movePrice(item.move.intoHoldingId)}
          eta={host.savingsEta(item.move, item.burn)}
          onOpen={() => host.open({ kind: "savings", id: item.id })}
        />
      )
    case "deposit":
      return <DepositRow item={item} now={today} />
    case "registration": {
      const entry = host.registration
      return entry ? (
        <ActivityListRow
          counterparty={fmt(copy.counterparty.tag, { tag: entry.tag })}
          counterpartyBadge={copy.badge.registration}
          timestamp={rowTimestamp(entry.ts, today)}
          amount={entry.amount}
          statusLabel={copy.status.pending}
          avatarIcon="arrow-down-circle"
          onClick={entry.open}
          ariaLabel={copy.aria.registration}
        />
      ) : null
    }
    case "oldVersionWithdrawal":
      return <OldVersionWithdrawalRow item={item} />
    case "bridgeIn":
      return <BridgeInRow item={item} now={today} />
  }
}
