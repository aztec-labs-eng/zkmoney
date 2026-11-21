import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useState } from "react"
import { Linking, StyleSheet, View } from "react-native"
import {
  Announced,
  Avatar,
  Button,
  type DetailItem,
  DetailRows,
  Disc,
  GradientSpinner,
  HashLink,
  Icon,
  Sheet,
  SheetHead,
  size,
  space,
  StatusBadge,
  Text,
  usePalette,
} from "@obsidion/mobile-ds"
import {
  expiryLabel,
  figure,
  rowView,
  sheetHead,
  sheetStatus,
  truncateMiddle,
} from "../../logic/activity/activity"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { debugText } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import {
  afterTakeBack,
  confirmView,
  DETAIL,
  takeBackDetail,
  type TakeBack,
  type TakeBackStep,
} from "../../logic/takeBack/takeBack"
import { copy as takeBackCopy } from "../../logic/takeBack/takeBack.copy"
import { rowTime } from "../../logic/time/time"
import { sharePaylink } from "../ActivityItemRow/ActivityItemRow"
import { Debug, FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./TxDetailSheet.copy"

/**
 * A transaction's detail, as the web wallet's sheet shows it: what moved, when, its hash, its status.
 * A paylink this account made also offers to take its funds back, through a confirm step.
 */
export function TxDetailSheet({
  engine,
  item,
  onClose,
  contact,
}: {
  engine: EngineClient
  item: ActivityItem
  onClose(): void
  /** The counterparty's contact page, which their avatar opens; absent when there is none to open. */
  contact?: { tag: string; open(): void }
}) {
  const [step, setStep] = useState<TakeBackStep>(DETAIL)
  const made = item.kind === "paylink" && item.created
  // The page reads the account's links from the chain again, so the take-back on offer is current.
  useEffect(() => {
    if (made) void engine.request("recheckLinks", null)
  }, [engine, made, item.id])

  const now = Date.now()
  const takeBack = takeBackDetail(item, step)
  const { offer } = takeBack

  const onTakeBack = async (action: TakeBack) => {
    const working: TakeBackStep = {
      name: "working",
      action,
      ...(item.kind === "paylink" && item.label !== undefined && { label: item.label }),
    }
    setStep(working)
    const next = afterTakeBack(
      working,
      await engine.requestSigned("recoverPaylink", { id: item.id }),
    )
    // The chain says the link moved on: the page reads it again for the sheet to show.
    if (next.name === "detail" && next.refusal) void engine.request("recheckLinks", null)
    setStep(next)
  }

  if (step.name === "working") {
    return (
      <Sheet>
        <Working />
      </Sheet>
    )
  }

  if (step.name === "confirm" && offer) {
    const view = confirmView(item, offer, now)
    return (
      <Sheet onClose={onClose}>
        <SheetHead
          title={view.title}
          subtitle={view.explainer}
          onBack={() => setStep(DETAIL)}
          onClose={onClose}
        />
        <DetailRows rows={view.rows} />
        {step.failure && <FailureMessage failure={step.failure} />}
        <Button title={view.cta} onPress={() => void onTakeBack(offer)} />
      </Sheet>
    )
  }

  const head = sheetHead(item)
  const status = takeBack.status ?? sheetStatus(item)
  const amount = figure(item)
  const { tx } = item
  const date = item.pending ? copy.noValue : rowTime(item.ts, now)
  const hash: DetailItem = tx
    ? {
        label: copy.row.txHash,
        value: <HashLink hash={tx.hash} onPress={() => void Linking.openURL(tx.url)} />,
        spoken: truncateMiddle(tx.hash, 12),
      }
    : [copy.row.txHash, copy.noValue]
  const badge: DetailItem = {
    label: copy.row.status,
    value: <StatusBadge {...status} />,
    spoken: status.label,
  }
  const note: DetailItem[] = item.note ? [[copy.row.note, item.note]] : []
  const rows: DetailItem[] =
    item.kind === "paylink" && item.created
      ? [
          ...note,
          [copy.row.dateCreated, date],
          hash,
          "divider",
          [copy.row.amount, amount],
          badge,
          ...(item.state === "failed"
            ? []
            : [[copy.row.linkExpiry, expiryLabel(item.claimableUntil, now)] as const]),
        ]
      : [[copy.row.amount, amount], ...note, [copy.row.date, date], hash, "divider", badge]
  const url = item.kind === "paylink" && !takeBack.sending ? item.url : undefined
  const copyLink = async (link: string) => {
    await Clipboard.setStringAsync(link)
    onClose()
  }
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={head.title}
        subtitle={head.subtitle}
        mark={<Mark item={item} />}
        markAction={
          contact && "name" in rowView(item).avatar
            ? { label: fill(copy.openContact, { tag: contact.tag }), onPress: contact.open }
            : undefined
        }
        onClose={onClose}
      />
      <DetailRows rows={rows} />
      {takeBack.note?.failure ? (
        <View style={styles.refusal}>
          <Announced tone="bad">{takeBack.note.words}</Announced>
          <Debug text={debugText(takeBack.note.failure)} />
        </View>
      ) : (
        takeBack.note && (
          <Announced variant="caption" tone="secondary" align="center">
            {takeBack.note.words}
          </Announced>
        )
      )}
      {(url || offer) && (
        <View style={styles.actions}>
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
          {offer && (
            <Button
              buttonStyle={url ? "secondary" : "gradient"}
              title={takeBackCopy.action[offer]}
              onPress={() => setStep({ name: "confirm" })}
            />
          )}
        </View>
      )}
    </Sheet>
  )
}

/** While the take-back is proved and sent, in a sheet that stays up, as the pay sheet's does. */
function Working() {
  return (
    <View
      style={styles.working}
      accessible
      accessibilityLabel={[copy.working.stage, copy.working.hint, ...copy.working.warn].join(" ")}
    >
      <GradientSpinner />
      <Text>{copy.working.stage}</Text>
      <Text variant="caption" tone="secondary" align="center">
        {copy.working.hint}
      </Text>
      <Text variant="fine" tone="warn" align="center" style={styles.warn}>
        {copy.working.warn.join("\n")}
      </Text>
    </View>
  )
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
  refusal: { gap: space[4] },
  actions: { gap: space[12] },
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
  working: { alignItems: "center", gap: space[16], paddingBottom: space[8] },
  warn: { marginTop: space[40] },
})
