import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useState } from "react"
import { Linking, StyleSheet, View } from "react-native"
import {
  Avatar,
  Button,
  type DetailItem,
  DetailRows,
  Disc,
  haptic,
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
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { rowTime } from "../../logic/time/time"
import { sharePaylink } from "../ActivityItemRow/ActivityItemRow"
import { CancelLink, useCancelLink } from "../CancelLink/CancelLink"
import { COPIED_MS } from "../DepositScreen/DepositScreen"
import { copy } from "./TxDetailSheet.copy"

/**
 * A transaction's detail, as the web wallet's sheet shows it: what moved, when, its hash, its status.
 * A paylink the account can still cancel offers Cancel link, whose confirmation takes the sheet's
 * place. A deposit no sweep can move says so, and sends the person to the web wallet's Recover.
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
  /** The page its mark opens: the counterparty's, or the wallet a bridge moved funds with. */
  contact?: { name: string; open(): void }
}) {
  const [cancelling, setCancelling] = useState(false)
  const [copied, setCopied] = useState(false)
  const run = useCancelLink(engine, item)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])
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
  const now = Date.now()
  const head = sheetHead(item)
  const status = sheetStatus(item)
  const amount = figure(item)
  const { tx } = item
  // A bridge is dated from its L1 transfer or its burn, while it waits on the other side.
  const dated = !item.pending || item.kind === "withdrawal" || item.kind === "deposit"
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
  const cancellable = item.kind === "paylink" && item.cancellable
  const recovery = item.kind === "deposit" ? item.recovery : undefined
  const copyLink = async (link: string) => {
    await Clipboard.setStringAsync(link)
    haptic("success")
    onClose()
  }
  const copyAddress = async (address: string) => {
    await Clipboard.setStringAsync(address)
    haptic("success")
    setCopied(true)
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
      {cancellable && (
        <Button buttonStyle="danger" title={copy.cancelLink} onPress={() => setCancelling(true)} />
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
                icon={copied ? "check" : "copy"}
                title={copied ? copy.recovery.copied : copy.recovery.copyAddress}
                onPress={() => void copyAddress(recovery.address)}
              />
            </View>
          )}
        </>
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
  stack: { gap: space[12] },
  reason: { alignItems: "flex-end", gap: space[4], flexShrink: 1 },
})
