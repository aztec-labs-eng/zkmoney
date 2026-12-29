import type {
  EngineSplitPage,
  EngineSplitShareRow,
  SplitPageAction,
} from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { Platform, Share, StyleSheet, View } from "react-native"
import {
  Announced,
  Avatar,
  Button,
  Card,
  DetailRows,
  Disc,
  Divider,
  GradientSpinner,
  NoteLine,
  Notice,
  QrCard,
  ScreenHeader,
  Sheet,
  SheetHead,
  Text,
  TextButton,
  radius,
  size,
  space,
  usePalette,
} from "@obsidion/mobile-ds"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import errors from "@obsidion/wallet-features/errorCatalog.copy"
import { codeWords, shareLine } from "@obsidion/wallet-features/splits/shareWords"
import { useCopy } from "../../hooks/useCopy"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { splitFailureWords } from "../../logic/splits/splits"
import { rowTime } from "../../logic/time/time"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { CodeAction, FullScreenCode } from "../FullScreenCode/FullScreenCode"
import { copy as txCopy } from "../TxDetailSheet/TxDetailSheet.copy"

interface Props {
  engine: EngineClient
  index: number
  /** The form just created it: Send again shows for each request that didn't reach its payer. */
  created?: boolean
  onBack(): void
}

/** The page's split, once it is the one asked for and its record is read. */
function usePage(engine: EngineClient, index: number): EngineSplitPage | undefined {
  const pages = engine.store("splitPage")
  const page = useSyncExternalStore(pages.subscribe, pages.get)
  return page?.index === index ? page : undefined
}

/** What ends a share's row on a split's page. */
type ShareEnd =
  | { kind: "paid"; amount: string }
  | { kind: "owed"; amount: string }
  | { kind: "confirm" }
  | { kind: "sendAgain" }

/** A share's row on a split's page, as the web's: the line under its title, and what ends it. */
interface ShareRowView {
  line?: string
  end?: ShareEnd
}

/**
 * A share's row as the web's split page words it. `even` is a split whose shares ask the same, so
 * an owed row shows no amount.
 */
function shareRow(row: EngineSplitShareRow, even: boolean, now: number): ShareRowView {
  const line = shareLine({
    status: row.status,
    ...(row.via && { via: row.via }),
    ...("tag" in row.who && { tag: row.who.tag }),
    ...(row.at !== undefined && { at: rowTime(row.at, now) }),
    amount: row.amount,
    ...(row.method && { method: row.method }),
    ...(row.unsent && { unsent: true }),
    even,
  })
  if (row.status === "paid" || row.status === "paidOutside")
    return { line, end: { kind: "paid", amount: fill(copy.plus, { amount: row.amount }) } }
  if (row.status === "claimed") return { line, end: { kind: "confirm" } }
  if (row.unsent) return { line, end: { kind: "sendAgain" } }
  return { line, ...(!even && { end: { kind: "owed", amount: row.amount } }) }
}

/** The confirm sheet's words for a share a payer says they paid another way. */
function confirmBody(row: EngineSplitShareRow): string {
  const values = { name: row.title, amount: row.amount }
  const { method } = row
  if (!method) return fill(copy.confirmBodyAnotherWay, values)
  return fill(method.kind === "bank" ? copy.confirmBody : copy.confirmBodyApp, {
    ...values,
    method: method.inline,
  })
}

const failedWords = (page: EngineSplitPage, kind: "confirm" | "cancel" | "resend", line: string) =>
  page.failed?.kind === kind
    ? splitFailureWords(page.failed, line, failureCopy, errors["contact.unregistered"])
    : undefined

/**
 * A split's page, as the web's: who has paid and who still owes, the one link every payer opens,
 * Send again for a request that didn't reach its payer, and Confirm for a payment made another way.
 */
export function SplitScreen({ engine, index, created, onBack }: Props) {
  const view = usePage(engine, index)
  const page = view?.loaded ? view : undefined
  const { copied, copyText } = useCopy()
  useEffect(() => {
    void engine.request("splitPageAction", {
      action: "open",
      index,
      ...(created && { created: true as const }),
    })
    return () => void engine.request("splitPageAction", { action: "close" })
  }, [engine, index, created])
  // The device holds no such split, or an active split was cancelled here: back to Activity.
  // An already-cancelled split opened from the bell stays on screen to show its cancelled notice.
  const missing = !!view?.missing
  const active = !!page && !page.cancelled
  const cancelled = !!page?.cancelled
  const wasActive = useRef(false)
  const left = useRef(false)
  const leave = useRef(onBack)
  leave.current = onBack
  useEffect(() => {
    if (active) wasActive.current = true
    if ((missing || (wasActive.current && cancelled)) && !left.current) {
      left.current = true
      leave.current()
    }
  }, [missing, active, cancelled])
  const act = (action: SplitPageAction) => void engine.request("splitPageAction", action)

  if (!page)
    return (
      <>
        <ScreenHeader title={copy.untitled} backLabel={copy.back} onBack={onBack} />
        <View style={styles.wait}>
          <GradientSpinner />
        </View>
      </>
    )
  const even = page.each !== undefined
  const now = Date.now()
  const code = codeWords(page.each, page.hasWays)
  const resendFailed = failedWords(page, "resend", copy.notSent)
  const url = page.url
  const onShare = async () => {
    if (!url) return
    try {
      const title = page.note || copy.shareTitle
      // Android drops `url`, so there the link goes in the message.
      await Share.share(
        Platform.OS === "ios" ? { message: title, url } : { message: `${title}\n${url}` },
      )
    } catch {
      // The sheet could not open: Copy link and the code are still there.
    }
  }
  const row = (share: EngineSplitShareRow) => (
    <ShareRow
      key={share.share}
      row={share}
      even={even}
      now={now}
      busy={page.busy}
      onConfirm={() => act({ action: "openConfirm", share: share.share })}
      onResend={() => act({ action: "resend", share: share.share })}
    />
  )
  const open = page.openAmounts
  return (
    <>
      <ScreenHeader title={page.note || copy.untitled} backLabel={copy.back} onBack={onBack} />
      <Card padding={space[16]} style={styles.card}>
        <Progress page={page} />
        {page.paidRows.map(row)}
        {page.paidRows.length > 0 && (page.owing.length > 0 || open.length > 0) && <Divider />}
        {page.owing.map(row)}
        {even
          ? open.length > 0 && (
              <Line
                lead={<Disc icon="link" tone="control" size={size.pickMark} />}
                title={
                  open.length === 1
                    ? copy.openPlace
                    : fill(copy.openPlaces, { count: String(open.length) })
                }
              />
            )
          : open.map((amount, i) => (
              <Line
                key={i}
                lead={<Disc icon="link" tone="control" size={size.pickMark} />}
                title={copy.anyoneCanPay}
                end={<Text variant="label">{amount}</Text>}
              />
            ))}
      </Card>
      {resendFailed && <Announced tone="bad">{resendFailed}</Announced>}
      {page.cancelled ? (
        <Notice icon="info" title={copy.cancelled} />
      ) : page.everyonePaid ? (
        <View style={styles.foot}>
          <NoteLine icon="check" label={copy.fullyPaid} />
          <Button title={copy.done} onPress={onBack} />
        </View>
      ) : (
        <>
          <QrCard
            value={url}
            busy={!url}
            label={code.title}
            title={code.title}
            lead={code.body}
            action={
              <View style={styles.actions}>
                <FullScreenCode value={url} label={code.title} />
                <CodeAction
                  icon="share-forward"
                  label={copy.share}
                  disabled={!url}
                  onPress={() => void onShare()}
                />
              </View>
            }
          />
          <View style={styles.foot}>
            <View style={styles.buttons}>
              <View style={styles.half}>
                <Button
                  buttonStyle="secondary"
                  title={copy.cancel}
                  isDisabled={page.busy}
                  onPress={() => act({ action: "openCancel" })}
                />
              </View>
              <View style={styles.half}>
                <Button
                  icon={copied ? "check" : "copy"}
                  title={copied ? copy.copied : copy.copyLink}
                  isDisabled={!url}
                  onPress={() => url && void copyText(url, url)}
                />
              </View>
            </View>
          </View>
        </>
      )}
    </>
  )
}

/** How many have paid, how much of the bill, and its bar. */
function Progress({ page }: { page: EngineSplitPage }) {
  const { color } = usePalette()
  return (
    <View style={styles.progress}>
      <View style={styles.line}>
        <Text variant="bodyBold" style={styles.grow}>
          {page.everyonePaid
            ? copy.everyonePaid
            : fill(copy.paidCount, {
                paid: String(page.paidCount),
                count: String(page.count),
              })}
        </Text>
        <Text variant="caption" tone="secondary">
          <Text variant="captionBold" tone="good">
            {page.paid}
          </Text>
          {fill(copy.paidOfOwed, { paid: "", owed: page.owed })}
        </Text>
      </View>
      <View
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(page.paidPercent) }}
        style={[styles.bar, { backgroundColor: color.control }]}
      >
        <View
          style={[styles.filled, { width: `${page.paidPercent}%`, backgroundColor: color.good }]}
        />
      </View>
    </View>
  )
}

function ShareRow({
  row,
  even,
  now,
  busy,
  onConfirm,
  onResend,
}: {
  row: EngineSplitShareRow
  even: boolean
  now: number
  busy: boolean
  onConfirm(): void
  onResend(): void
}) {
  const { line, end } = shareRow(row, even, now)
  const face =
    "address" in row.who || "open" in row.who ? (
      <Disc icon="wallet" tone="control" size={size.pickMark} />
    ) : (
      <Avatar name={row.title} size={size.pickMark} />
    )
  return (
    <Line
      lead={face}
      title={row.title}
      line={line}
      end={
        end?.kind === "paid" ? (
          <Text variant="label" tone="good">
            {end.amount}
          </Text>
        ) : end?.kind === "owed" ? (
          <Text variant="label">{end.amount}</Text>
        ) : end ? (
          <TextButton
            label={end.kind === "confirm" ? copy.confirm : copy.sendAgain}
            accessibilityLabel={`${end.kind === "confirm" ? copy.confirm : copy.sendAgain} ${
              row.title
            }`}
            disabled={busy}
            onPress={end.kind === "confirm" ? onConfirm : onResend}
          />
        ) : undefined
      }
    />
  )
}

/** A row of the card: a face, a title with its line, and what ends it. */
function Line({
  lead,
  title,
  line,
  end,
}: {
  lead: ReactNode
  title: string
  line?: string
  end?: ReactNode
}) {
  return (
    <View style={styles.row}>
      {lead}
      <View style={styles.grow}>
        <Text variant="label" numberOfLines={1}>
          {title}
        </Text>
        {line && (
          <Text variant="caption" tone="secondary" numberOfLines={2}>
            {line}
          </Text>
        )}
      </View>
      {end}
    </View>
  )
}

/**
 * The sheet over a split's page, which the page holds: a payment made another way to confirm, or
 * the split to cancel. A saved cancel leaves the page while its publish goes on, as the web's.
 */
export function SplitPageSheet({
  engine,
  page,
  sheet,
}: {
  engine: EngineClient
  page: EngineSplitPage
  sheet: NonNullable<EngineSplitPage["sheet"]>
}) {
  // Kept while the sheet shows: a confirmed or paid share leaves `owing` before the sheet closes,
  // and iOS can't present another sheet after one that unmounts while it shows.
  const [row] = useState(() =>
    sheet.kind === "confirm" ? page.owing.find((r) => r.share === sheet.share) : undefined,
  )
  const busy = page.busy
  const actingRef = useRef(false)
  const runOnce = async (action: "cancel" | "confirm") => {
    if (actingRef.current) return
    actingRef.current = true
    try {
      await engine.request("splitPageAction", { action })
    } finally {
      actingRef.current = false
    }
  }
  // A share paid before the sheet could show has nothing to confirm, and an open sheet holds back.
  const nothing = sheet.kind === "confirm" && !row && !busy
  useEffect(() => {
    if (nothing) void engine.request("splitPageAction", { action: "closeSheet" })
  }, [engine, nothing])
  const close = busy
    ? undefined
    : () => void engine.request("splitPageAction", { action: "closeSheet" })
  const pair = (secondary: string, primary: string, danger: boolean, onPrimary: () => void) => (
    <View style={styles.buttons}>
      <View style={styles.half}>
        <Button
          buttonStyle="secondary"
          title={secondary}
          isDisabled={busy}
          onPress={() => close?.()}
        />
      </View>
      <View style={styles.half}>
        <Button
          {...(danger && { buttonStyle: "danger" as const })}
          title={primary}
          busy={busy}
          onPress={onPrimary}
        />
      </View>
    </View>
  )
  if (sheet.kind === "cancel") {
    const failed = failedWords(page, "cancel", copy.cancelFailed)
    return (
      <Sheet onClose={close}>
        <SheetHead title={txCopy.cancelRequest.title} />
        <Text tone="secondary" align="center">
          {txCopy.cancelRequest.warning}
        </Text>
        {failed && <Announced tone="bad">{failed}</Announced>}
        {pair(
          txCopy.cancelRequest.keep,
          txCopy.cancelRequest.cancel,
          true,
          () => void runOnce("cancel"),
        )}
      </Sheet>
    )
  }
  if (!row) return null
  const failed = failedWords(page, "confirm", copy.confirmFailed)
  return (
    <Sheet onClose={close}>
      <SheetHead title={copy.confirmTitle} />
      <Text tone="secondary">{confirmBody(row)}</Text>
      <DetailRows
        rows={[
          [copy.from, row.title],
          [copy.amount, row.amount],
          ...(row.method ? [[copy.paidInto, row.method.account] as const] : []),
        ]}
      />
      {failed && <Announced tone="bad">{failed}</Announced>}
      {pair(copy.notYet, copy.yesArrived, false, () => void runOnce("confirm"))}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  wait: { alignItems: "center", paddingVertical: space[40] },
  card: { gap: space[16] },
  progress: { gap: space[8] },
  line: { flexDirection: "row", alignItems: "baseline", gap: space[8] },
  bar: { height: size.protectionBar, borderRadius: radius.full, overflow: "hidden" },
  filled: { height: "100%", borderRadius: radius.full },
  row: { flexDirection: "row", alignItems: "center", gap: space[12] },
  grow: { flex: 1 },
  actions: { flexDirection: "row", gap: space[16] },
  // The buttons sit at the foot of the page, as Request link's do.
  foot: { flexGrow: 1, justifyContent: "flex-end", gap: space[12] },
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
