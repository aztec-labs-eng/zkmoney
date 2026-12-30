import type { EngineSplitPage, EngineSplitShareRow } from "@obsidion/mobile-engine/protocol"
import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import {
  Avatar,
  Card,
  Disc,
  Divider,
  Text,
  TextButton,
  radius,
  size,
  space,
  usePalette,
} from "@obsidion/mobile-ds"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { shareLine } from "@obsidion/wallet-features/splits/shareWords"
import { fill } from "../../logic/fill/fill"
import { rowTime } from "../../logic/time/time"

interface Props {
  page: EngineSplitPage
  onConfirm(share: number): void
  onResend(share: number): void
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

/** Progress bar plus every paid share, owing share, and open place on the split. */
export function SplitSharesCard({ page, onConfirm, onResend }: Props) {
  const even = page.each !== undefined
  const now = Date.now()
  const open = page.openAmounts
  const row = (share: EngineSplitShareRow) => (
    <ShareRow
      key={share.share}
      row={share}
      even={even}
      now={now}
      busy={page.busy}
      onConfirm={() => onConfirm(share.share)}
      onResend={() => onResend(share.share)}
    />
  )
  return (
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

const styles = StyleSheet.create({
  card: { gap: space[16] },
  progress: { gap: space[8] },
  line: { flexDirection: "row", alignItems: "baseline", gap: space[8] },
  bar: { height: size.protectionBar, borderRadius: radius.full, overflow: "hidden" },
  filled: { height: "100%", borderRadius: radius.full },
  row: { flexDirection: "row", alignItems: "center", gap: space[12] },
  grow: { flex: 1 },
})
