import type {
  ActivityItem,
  EngineFailure,
  EngineSavingsLine,
  RequestClaim,
} from "@obsidion/mobile-engine/protocol"
import { useRef, useState } from "react"
import { Alert, Linking, StyleSheet, View } from "react-native"
import {
  Announced,
  Avatar,
  Button,
  type DetailItem,
  DetailRows,
  Disc,
  HashLink,
  Icon,
  Notice,
  Sheet,
  SheetHead,
  shortHash,
  size,
  space,
  StatusBadge,
  Text,
  usePalette,
} from "@obsidion/mobile-ds"
import {
  expiryLabel,
  figure,
  openRequestLink,
  rowView,
  sheetHead,
  sheetStatus,
  signedFigure,
} from "../../logic/activity/activity"
import { dollars } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import type { SavingsMove } from "../../logic/savings/savings"
import { rowTime } from "../../logic/time/time"
import { useCopy } from "../../hooks/useCopy"
import { sharePaylink } from "../ActivityItemRow/ActivityItemRow"
import { CancelLink, useCancelLink } from "../CancelLink/CancelLink"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import requestCopy from "@obsidion/wallet-features/contacts/RequestDetailModal/RequestDetailModal.copy"
import splitCopy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { ConfirmPayment } from "../ConfirmPayment/ConfirmPayment"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./TxDetailSheet.copy"

/**
 * A transaction's detail, as the web wallet's sheet shows it: what moved, when, its hash, its
 * status. A paylink the account can still cancel offers Cancel link, whose confirmation takes the
 * sheet's place. An open request link offers Cancel request, which asks first in an alert, in the
 * web's words. A request whose payer says they paid another way offers Confirm, which takes the
 * sheet's place too. A request to a contact that failed to go out offers Retry. A deposit no sweep can move says so, and sends the person to the web wallet's
 * Recover.
 */
export function TxDetailSheet({
  engine,
  item,
  onClose,
  contact,
  vaults,
}: {
  engine: EngineClient
  item: ActivityItem
  onClose(): void
  /** The page its mark opens: the counterparty's, or the wallet a bridge moved funds with. */
  contact?: { name: string; open(): void }
  /** Savings' lines, which name the vault a move went into or out of. */
  vaults?: readonly EngineSavingsLine[]
}) {
  const [cancelling, setCancelling] = useState(false)
  const { copied, copyText } = useCopy()
  const run = useCancelLink(engine, item)
  const request = useCancelRequest(engine, item.id, onClose)
  const retry = useRetryRequest(engine, item.id)
  const confirm = useConfirmRequest(engine, item.id, onClose)
  /** The claim being confirmed, kept while the sheet shows: a confirmed request holds none. */
  const [confirming, setConfirming] = useState<RequestClaim>()
  // One Sheet from the detail to the cancel and back: iOS can't take a sheet from under itself.
  if (cancelling) {
    return (
      <Sheet onClose={run.closable ? onClose : undefined}>
        <CancelLink
          run={run}
          item={item}
          reports={engine.reports}
          onKeep={() => setCancelling(false)}
          onClose={onClose}
        />
      </Sheet>
    )
  }
  if (confirming) {
    const back = () => setConfirming(undefined)
    return (
      <Sheet onClose={confirm.busy ? undefined : onClose}>
        <ConfirmPayment
          claim={confirming}
          busy={confirm.busy}
          failure={
            confirm.gone ? (
              <Announced tone="secondary">{copy.cancelRequest.gone}</Announced>
            ) : (
              confirm.failure && (
                <FailureMessage failure={confirm.failure} reports={engine.reports} />
              )
            )
          }
          onConfirm={() => void confirm.run()}
          onClose={back}
        />
      </Sheet>
    )
  }
  const now = Date.now()
  const head = sheetHead(item, vaults)
  const status = sheetStatus(item)
  const amount = figure(item)
  const shown = signedFigure(item)
  const { tx } = item
  // A bridge, and a move between the wallet and Savings, is dated from its L1 transfer or its burn,
  // while it waits on the other side.
  const dated =
    !item.pending ||
    item.kind === "withdrawal" ||
    item.kind === "deposit" ||
    item.kind === "savingsMove"
  const date = dated ? rowTime(item.ts, now) : copy.noValue
  const hash: DetailItem = tx
    ? {
        label: copy.row.txHash,
        value: <HashLink hash={tx.hash} onPress={() => void Linking.openURL(tx.url)} />,
        spoken: shortHash(tx.hash),
      }
    : [copy.row.txHash, copy.noValue]
  const error = item.kind === "transfer" || item.kind === "paylink" ? item.error : undefined
  const badge: DetailItem = {
    label: copy.row.status,
    value: error ? (
      <View style={styles.reason}>
        <StatusBadge {...status} />
        <Text variant="caption" tone="secondary" align="right">
          {error}
        </Text>
      </View>
    ) : (
      <StatusBadge {...status} />
    ),
    spoken: error ? `${status.label}, ${error}` : status.label,
  }
  const note: DetailItem[] = item.note ? [[copy.row.note, item.note]] : []
  // Where a withdrawal landed and as what, Ethereum included, so a send reads the same on any chain.
  const network: DetailItem[] =
    item.kind === "withdrawal"
      ? [
          [copy.row.network, item.network ?? chainsCopy.ethereum],
          ...(item.coin ? [[copy.row.token, item.coin] as const] : []),
        ]
      : []
  const rows: DetailItem[] =
    item.kind === "savingsMove"
      ? [
          ...moveFigures(item, shown),
          [copy.move.started, date],
          ...moveTimes(item, now),
          hash,
          "divider",
          badge,
        ]
      : item.kind === "paylink" && item.created
      ? [
          ...note,
          [copy.row.dateCreated, date],
          hash,
          "divider",
          [copy.row.amount, shown],
          badge,
          ...(item.state === "failed"
            ? []
            : [[copy.row.linkExpiry, expiryLabel(item.claimableUntil, now)] as const]),
        ]
      : [
          [copy.row.amount, shown],
          ...note,
          ...network,
          [copy.row.date, date],
          hash,
          "divider",
          badge,
        ]
  const claim = item.kind === "request" && !item.paid ? item.claim : undefined
  const url = item.kind === "paylink" ? item.url : undefined
  const cancellable = item.kind === "paylink" && item.cancellable
  const recovery = item.kind === "deposit" ? item.recovery : undefined
  // A move an old version left unfinished is recovered on the web, as a stuck deposit is.
  const stuck = item.kind === "savingsMove" ? item.recovery : undefined
  const copyLink = async (link: string) => {
    if (await copyText("link", link)) onClose()
  }
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={head.title}
        subtitle={head.subtitle}
        mark={<Mark item={item} />}
        markAction={
          // A pending transfer's mark is a clock, not the person.
          contact && (item.kind !== "transfer" || "name" in rowView(item).avatar)
            ? { label: fill(copy.openContact, { name: contact.name }), onPress: contact.open }
            : undefined
        }
      />
      <DetailRows rows={rows} />
      {item.kind === "savingsMove" && <MoveNotice item={item} />}
      {stuck && (
        <Button
          icon="share-box"
          title={copy.recovery.open}
          onPress={() => void Linking.openURL(stuck.url)}
        />
      )}
      {url && (
        <View style={styles.buttons}>
          <View style={styles.half}>
            <Button
              buttonStyle="secondary"
              icon="share-forward"
              title={copy.share}
              onPress={() => void sharePaylink(url, amount)}
            />
          </View>
          <View style={styles.half}>
            <Button icon="copy" title={copy.copyPaylink} onPress={() => void copyLink(url)} />
          </View>
        </View>
      )}
      {cancellable && (
        <Button buttonStyle="danger" title={copy.cancelLink} onPress={() => setCancelling(true)} />
      )}
      {claim && (
        <>
          <Text tone="secondary" align="center">
            {claim.line}
          </Text>
          <Button title={splitCopy.confirm} onPress={() => setConfirming(claim)} />
        </>
      )}
      {openRequestLink(item) &&
        (request.gone ? (
          <Announced tone="secondary">{copy.cancelRequest.gone}</Announced>
        ) : (
          <>
            {request.failure && (
              <FailureMessage failure={request.failure} reports={engine.reports} />
            )}
            <Button
              buttonStyle="danger"
              title={copy.cancelRequest.cancel}
              busy={request.busy}
              onPress={request.confirm}
            />
          </>
        ))}
      {item.kind === "request" && item.post === "failed" && (
        <>
          {retry.failure && <FailureMessage failure={retry.failure} reports={engine.reports} />}
          <Button title={requestCopy.retry} busy={retry.busy} onPress={() => void retry.run()} />
        </>
      )}
      {recovery && (
        <>
          <View style={styles.stack}>
            <Text tone="secondary">
              <Text variant="bodyBold">{fill(copy.recovery.lead, { amount })}</Text>{" "}
              {copy.recovery.body}
            </Text>
            <Text tone="secondary">
              {"address" in recovery ? copy.recovery.next : copy.recovery.pending}
            </Text>
          </View>
          {"address" in recovery && (
            <View style={styles.stack}>
              <Button
                title={copy.recovery.open}
                onPress={() => void Linking.openURL(recovery.url)}
              />
              <Button
                buttonStyle="secondary"
                icon={copied === "address" ? "check" : "copy"}
                title={copied === "address" ? copy.recovery.copied : copy.recovery.copyAddress}
                onPress={() => void copyText("address", recovery.address)}
              />
            </View>
          )}
        </>
      )}
    </Sheet>
  )
}

/**
 * Cancels an open request link once the person confirms, in the web's words. The sheet closes once
 * the page confirms, and Activity stops listing the request. A request already paid or cancelled
 * says so in place of the button.
 */
function useCancelRequest(engine: EngineClient, id: string, onClose: () => void) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<EngineFailure>()
  const [gone, setGone] = useState(false)
  // One question at a time: a second tap before the first shows would ask twice.
  const asking = useRef(false)
  const cancel = async () => {
    setBusy(true)
    setFailure(undefined)
    const reply = await engine.request("cancelRequest", { id })
    setBusy(false)
    if (!reply.ok) return setFailure(reply.failure)
    if (!reply.value) return setGone(true)
    onClose()
  }
  const confirm = () => {
    if (asking.current) return
    asking.current = true
    const answered = () => {
      asking.current = false
    }
    Alert.alert(copy.cancelRequest.title, copy.cancelRequest.warning, [
      { text: copy.cancelRequest.keep, style: "cancel", onPress: answered },
      {
        text: copy.cancelRequest.cancel,
        style: "destructive",
        onPress: () => {
          answered()
          void cancel()
        },
      },
    ])
  }
  return { busy, failure, gone, confirm }
}

/** Marks a request paid once the person confirms its payment arrived. The sheet closes on it. */
function useConfirmRequest(engine: EngineClient, id: string, onClose: () => void) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<EngineFailure>()
  const [gone, setGone] = useState(false)
  const run = async () => {
    if (busy) return
    setBusy(true)
    setFailure(undefined)
    const reply = await engine.request("confirmRequest", { id })
    setBusy(false)
    if (!reply.ok) return setFailure(reply.failure)
    if (!reply.value) return setGone(true)
    onClose()
  }
  return { busy, failure, gone, run }
}

/** Sends a request to a contact again. The sheet shows it as Sending once the page has begun. */
function useRetryRequest(engine: EngineClient, id: string) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<EngineFailure>()
  const run = async () => {
    if (busy) return
    setBusy(true)
    setFailure(undefined)
    const reply = await engine.request("retryRequest", { id })
    setBusy(false)
    if (!reply.ok) setFailure(reply.failure)
  }
  return { busy, failure, run }
}

/**
 * A move's figures, Paper's S4: what left one side, then, while it is on its way or once it landed,
 * what reaches the other. A move that never left shows its figure alone, as does a switch between
 * two vaults.
 */
function moveFigures(item: SavingsMove, shown: string): DetailItem[] {
  const fee: DetailItem[] = item.fee
    ? [
        [
          copy.move.fee,
          fill(copy.move.feeAmount, { amount: dollars(item.fee.atomic, item.fee.decimals) }),
        ],
      ]
    : []
  if (item.move === "switch") return [[copy.row.amount, shown], ...fee]
  const into = item.move === "in"
  const out = into ? shown : item.savings.amount
  const lands = into ? item.savings.amount : shown
  const left = item.state !== "failed" && item.state !== "recovered"
  const words = into ? copy.move.toSavings : copy.move.toWallet
  const landing =
    item.state === "done"
      ? words.landed
      : item.state === "moving" || item.state === "delayed"
      ? words.lands
      : undefined
  return [
    [into || !left ? copy.row.amount : copy.move.leftSavings, out],
    ...fee,
    ...(landing ? [[landing, lands] as const] : []),
  ]
}

/** A move's time left while it is on its way, and when it landed once it has, Paper's S4. */
function moveTimes(item: SavingsMove, now: number): DetailItem[] {
  if (item.state === "moving" && item.eta) return [[copy.move.time, item.eta]]
  if (item.state === "done" && item.endedAt !== undefined)
    return [[copy.move.arrived, rowTime(item.endedAt, now)]]
  return []
}

/**
 * What a move that is late, failed or stuck means for its money, Paper's S4: a late one is still on
 * its way, a failed one stayed where it was, and a stuck one is recovered from the web wallet.
 */
function MoveNotice({ item }: { item: SavingsMove }) {
  if (item.move === "switch") return null
  const into = item.move === "in"
  const words = into ? copy.move.toSavings : copy.move.toWallet
  // Savings' figure for a move out is unknown until its vault is priced.
  const own = item.savings.amount.replace(/^[+-]/, "")
  const amount = into || !own.startsWith("$") ? figure(item) : own
  if (item.state === "delayed")
    return <Notice icon="clock" tone="warn" title={copy.move.delayed} body={words.delayed} />
  if (item.state === "failed")
    return (
      <Notice
        icon="alert"
        tone="bad"
        title={copy.move.failed}
        body={fill(words.failed, { amount })}
      />
    )
  if (item.state === "stranded")
    return (
      <Notice
        icon="alert"
        tone="bad"
        title={copy.move.stranded}
        body={fill(words.stranded, { amount })}
      />
    )
  return null
}

/** Over the title: a made link's mark, the item's glyph, else whoever the funds moved with. */
function Mark({ item }: { item: ActivityItem }) {
  const { color } = usePalette()
  if (item.kind === "paylink" && item.created) return <Disc icon="link" size={size.optionMark} />
  const { avatar } = rowView(item)
  if ("icon" in avatar) {
    return <Icon name={avatar.icon} size={size.sheetGlyph} color={color.textPrimary} />
  }
  return <Avatar name={avatar.name} size={size.sheetAvatar} />
}

const styles = StyleSheet.create({
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
  stack: { gap: space[12] },
  reason: { alignItems: "flex-end", gap: space[4], flexShrink: 1 },
})
