import type {
  EngineActivity,
  EngineSavings,
  EngineSavingsLine,
} from "@obsidion/mobile-engine/protocol"
import { Linking, Pressable, StyleSheet, View } from "react-native"
import {
  ActivityRow,
  ActivityRowSkeleton,
  Button,
  Card,
  CrossFade,
  Disc,
  Divider,
  EmptyState,
  GlyphShimmer,
  Icon,
  Menu,
  MoreButton,
  opacity,
  Shimmer,
  skeleton,
  SkeletonBlock,
  space,
  StatusPill,
  Text,
  usePalette,
} from "@obsidion/mobile-ds"
import { rowWhen, savingsRowView } from "../../logic/activity/activity"
import { dollars } from "../../logic/amount/amount"
import { fill } from "../../logic/fill/fill"
import {
  earnedFigure,
  savingsFigure,
  savingsMovable,
  savingsMoves,
  type SavingsMove,
} from "../../logic/savings/savings"
import { BalanceHead, type BalancePage, type BalancePager } from "../BalanceHead/BalanceHead"
import { copy } from "./SavingsScreen.copy"

interface Props {
  /** Absent until the page reads Savings: the page draws as skeletons. */
  savings?: EngineSavings
  /** The account's activity, whose moves between the wallet and Savings the page lists. */
  activity?: EngineActivity
  /** The figures show as dots, as the web wallet's eye hides them. */
  hidden: boolean
  onHide(hidden: boolean): void
  /** The tab bar's tabs, as dots under the figure. */
  pager: BalancePager
  onOpen(item: SavingsMove): void
  /** Opens Activity. */
  onViewAll(): void
  /** Opens Add to Savings and Move to Wallet, which stay off until a move can be priced. */
  moves: { onAdd(): void; onMoveOut(): void }
}

/** Savings' head: what Savings holds, with the money on its way in under it. */
export function savingsHead(savings: EngineSavings | undefined, hidden: boolean): BalancePage {
  const arriving = savings?.arriving && dollars(savings.arriving.atomic, savings.arriving.decimals)
  return {
    label: copy.label,
    spoken: copy.label,
    figure: savingsFigure(savings),
    note: arriving && (
      <StatusPill
        tone="pending"
        icon="circle-notch"
        label={fill(copy.arriving, { amount: hidden ? copy.hidden : arriving })}
      />
    ),
  }
}

/**
 * Savings' tab, after Paper's S1: what Savings holds, its combined rate and what it earned, each
 * vault with its rate, its figure and its terms, the newest moves between it and the wallet, and
 * Add to Savings and Move to Wallet.
 */
export function SavingsScreen({
  savings,
  activity,
  hidden,
  onHide,
  pager,
  onOpen,
  onViewAll,
  moves,
}: Props) {
  const { color } = usePalette()
  const rows = savingsMoves(activity?.items ?? [], ROWS)
  const now = Date.now()
  const shown = (text: string) => (hidden ? copy.hidden : text)
  const earned = savings?.earned && earnedFigure(savings.earned)
  const incomplete = !savings?.complete
  const movable = savingsMovable(savings)
  return (
    <>
      <BalanceHead hidden={hidden} onHide={onHide} pager={pager}>
        <View style={styles.actions}>
          <View style={styles.action}>
            <Button
              icon="arrow-down-left-bold"
              title={copy.add}
              isDisabled={!movable}
              onPress={moves.onAdd}
            />
          </View>
          <View style={styles.action}>
            <Button
              buttonStyle="secondary"
              icon="arrow-up-right-bold"
              title={copy.moveOut}
              isDisabled={!movable}
              onPress={moves.onMoveOut}
            />
          </View>
        </View>
      </BalanceHead>
      <Card style={styles.rates}>
        <View style={styles.rate} accessible>
          <Text variant="caption" tone="secondary">
            {copy.combined}
          </Text>
          <Text variant="section">
            {savings?.rateText ? fill(copy.yearly, { rate: savings.rateText }) : copy.noValue}
          </Text>
        </View>
        <View style={[styles.rule, { backgroundColor: color.divider }]} />
        <View style={styles.rate} accessible accessibilityState={{ busy: !!earned && incomplete }}>
          <Text variant="caption" tone="secondary">
            {copy.earned}
          </Text>
          <View style={styles.hug}>
            <GlyphShimmer active={!!earned && incomplete}>
              <Text variant="section" tone={earned?.gain && !hidden ? "good" : "primary"}>
                {earned ? shown(earned.text) : copy.noValue}
              </Text>
            </GlyphShimmer>
          </View>
        </View>
      </Card>
      <View style={styles.section}>
        <Text variant="section" accessibilityRole="header">
          {copy.vaults}
        </Text>
        <CrossFade
          ready={!!savings?.lines.length || !incomplete}
          placeholder={
            <Card>
              <ActivityRowSkeleton rows={2} />
            </Card>
          }
        >
          <Card>
            {savings?.lines.length ? (
              savings.lines.map((line, index) => (
                <View key={line.id}>
                  {index > 0 && <Divider />}
                  <VaultLine line={line} hidden={hidden} incomplete={incomplete} />
                </View>
              ))
            ) : (
              <EmptyState icon="bank" title={copy.empty.title} body={copy.empty.body} />
            )}
          </Card>
        </CrossFade>
      </View>
      {rows.length > 0 && (
        <View style={styles.section}>
          <View style={styles.bar}>
            <Text variant="section" accessibilityRole="header">
              {copy.activity}
            </Text>
            <MoreButton label={copy.viewAll} onPress={onViewAll} />
          </View>
          <View style={styles.rows}>
            {rows.map((item) => {
              const { counterparty, amount, status, mark, struck } = savingsRowView(item)
              return (
                <ActivityRow
                  key={item.id}
                  counterparty={counterparty}
                  amount={shown(amount)}
                  status={status}
                  mark={mark}
                  struck={struck}
                  timestamp={rowWhen(item, now)}
                  onPress={() => onOpen(item)}
                />
              )
            })}
          </View>
        </View>
      )}
    </>
  )
}

/**
 * A vault Savings lists: its mark, its name over its yearly rate, its figure and its terms. Terms
 * opens its one document, or a menu of them when the provider has several, such as Sky's Terms of
 * Use and User Risks. The figure shimmers while Savings is incomplete, as its head does.
 */
function VaultLine({
  line,
  hidden,
  incomplete,
}: {
  line: EngineSavingsLine
  hidden: boolean
  incomplete: boolean
}) {
  const { color } = usePalette()
  const name = line.name ?? copy.unnamed
  const rate = line.rateText && fill(copy.yearly, { rate: line.rateText })
  const figure = line.balance && dollars(line.balance.atomic, line.balance.decimals)
  const [terms, ...more] = line.terms
  return (
    <View style={styles.line}>
      <Disc icon="bank" size={DISC} shape="tile" tone="control" />
      <View
        style={styles.text}
        accessible
        accessibilityLabel={[name, rate].filter(Boolean).join(", ")}
      >
        <Text variant="label">{name}</Text>
        {rate && (
          <Text variant="captionMed" tone="good">
            {rate}
          </Text>
        )}
      </View>
      <View style={styles.end}>
        {figure ? (
          <GlyphShimmer active={incomplete}>
            <Text variant="label" accessibilityState={{ busy: incomplete }}>
              {hidden ? copy.hidden : figure}
            </Text>
          </GlyphShimmer>
        ) : (
          <Shimmer style={skeleton.amount}>
            <SkeletonBlock {...skeleton.amount} />
          </Shimmer>
        )}
        {terms && more.length > 0 ? (
          <Menu
            label={fill(copy.termsOf, { name })}
            actions={line.terms.map(({ label, url }) => ({
              icon: "doc.text",
              label,
              onPress: () => void Linking.openURL(url),
            }))}
          >
            <TermsFace />
          </Menu>
        ) : (
          terms && (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={fill(copy.termsOf, { name })}
              hitSlop={space[8]}
              onPress={() => void Linking.openURL(terms.url)}
              style={({ pressed }) => pressed && styles.pressed}
            >
              <TermsFace />
            </Pressable>
          )
        )}
      </View>
    </View>
  )
}

/** A vault's Terms, in the action color with the mark of a page that opens outside the app. */
function TermsFace() {
  const { color } = usePalette()
  return (
    <View style={styles.terms}>
      <Text variant="captionMed" style={{ color: color.action }}>
        {copy.terms}
      </Text>
      <Icon name="share-box" size={TERMS_ICON} color={color.action} />
    </View>
  )
}

/** How many moves the page lists, as Paper's S1 draws them. */
const ROWS = 3

/** Paper's vault mark and the glyph after Terms, in points. */
const DISC = 40
const TERMS_ICON = 12

const styles = StyleSheet.create({
  actions: { flexDirection: "row", gap: space[16] },
  action: { flex: 1 },
  rates: { flexDirection: "row", paddingVertical: space[16] },
  rate: { flex: 1, gap: space[4], paddingHorizontal: space[16] },
  hug: { alignSelf: "flex-start" },
  rule: { width: StyleSheet.hairlineWidth },
  section: { gap: space[12] },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  rows: { gap: space[8] },
  line: { flexDirection: "row", alignItems: "center", gap: space[16], padding: space[16] },
  text: { flex: 1, gap: space[2] },
  end: { alignItems: "flex-end", gap: space[2] },
  terms: { flexDirection: "row", alignItems: "center", gap: space[4] },
  pressed: { opacity: opacity.pressed },
})
