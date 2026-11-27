import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { Linking, StyleSheet, View } from "react-native"
import {
  Avatar,
  Button,
  type DetailItem,
  DetailRows,
  Disc,
  HashLink,
  Icon,
  Sheet,
  SheetHead,
  shortHash,
  size,
  space,
  StatusBadge,
  Text,
  usePalette,
} from "@obsidion/mobile-ds"
import { expiryLabel, figure, rowView, sheetHead, sheetStatus } from "../../logic/activity/activity"
import { fill } from "../../logic/fill/fill"
import { rowTime } from "../../logic/time/time"
import { sharePaylink } from "../ActivityItemRow/ActivityItemRow"
import { copy } from "./TxDetailSheet.copy"

/** A transaction's detail, as the web wallet's sheet shows it: what moved, when, its hash, its status. */
export function TxDetailSheet({
  item,
  onClose,
  contact,
  onRecover,
}: {
  item: ActivityItem
  onClose(): void
  /** Opens a stuck deposit's recovery. */
  onRecover?(): void
  /** The counterparty's contact page, which their avatar opens; absent when there is none to open. */
  contact?: { tag: string; open(): void }
}) {
  const now = Date.now()
  const head = sheetHead(item)
  const status = sheetStatus(item)
  const amount = figure(item)
  const { tx } = item
  const date = item.pending ? copy.noValue : rowTime(item.ts, now)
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
  const url = item.kind === "paylink" ? item.url : undefined
  const recoverable =
    item.kind === "deposit" &&
    ((item.deposit.stage === "stuck" && !!item.deposit.exit) || item.deposit.stage === "recovering")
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
      {recoverable && onRecover && (
        <Button buttonStyle="gradient" title={copy.recover} onPress={onRecover} />
      )}
    </Sheet>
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
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
  reason: { alignItems: "flex-end", gap: space[4], flexShrink: 1 },
})
