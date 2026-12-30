import type {
  EngineActivity,
  EngineSavings,
  EngineSavingsLine,
} from "@obsidion/mobile-engine/protocol"
import { useState, type ReactNode } from "react"
import { Linking, Pressable, StyleSheet, View } from "react-native"
import {
  ActivityRow,
  ActivityRowSkeleton,
  Button,
  Card,
  CoinIcon,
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
  savingsRead,
  type SavingsMove,
} from "../../logic/savings/savings"
import { BalanceHead, type BalancePage, type BalancePager } from "../BalanceHead/BalanceHead"
import { copy as balanceCopy } from "../BalanceHead/BalanceHead.copy"
import { copy } from "./SavingsScreen.copy"

interface Props {
  /** Absent until the page reads Savings: the page draws as skeletons. */
  savings?: EngineSavings
  /** The account's activity, whose moves between the wallet and Savings the page lists. */
  activity?: EngineActivity
  /** The figures show as dots, as the web wallet's eye hides them. */
  hidden: boolean
  onHide(hidden: boolean): void
  /** A payment's notice, under Add to Savings and Move to Wallet. */
  notice?: ReactNode
  /** The tab bar's tabs, as dots under the figure. */
  pager: BalancePager
  onOpen(item: SavingsMove): void
  /** Opens a vault's details. */
  onVault(id: string): void
  /** Opens Activity on its Savings filter. */
  onViewAll(): void
  /** Opens Add to Savings and Move to Wallet, which stay off until a move can be priced. */
  moves: SavingsMoves
}

/** Opens Add to Savings and Move to Wallet. */
export interface SavingsMoves {
  onAdd(): void
  onMoveOut(): void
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
 * vault with its coin, its rate, its figure and its terms, which opens its details, the newest
 * moves between it and the wallet, and Add to Savings and Move to Wallet, with a payment's notice
 * under them.
 */
export function SavingsScreen({
  savings,
  activity,
  hidden,
  onHide,
  notice,
  pager,
  onOpen,
  onVault,
  onViewAll,
  moves,
}: Props) {
  const { color } = usePalette()
  const rows = savingsMoves(activity?.items ?? [], ROWS)
  const now = Date.now()
  const shown = (text: string) => (hidden ? copy.hidden : text)
  const earned = savings?.earned && earnedFigure(savings.earned)
  const incomplete = !savingsRead(savings)
  const movable = savingsMovable(savings)
  return (
    <>
      <BalanceHead hidden={hidden} onHide={onHide} pager={pager}>
        <MoveButtons moves={moves} disabled={!movable} />
      </BalanceHead>
      {notice}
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
                  <VaultLine
                    line={line}
                    hidden={hidden}
                    incomplete={incomplete}
                    onOpen={() => onVault(line.id)}
                  />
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
 * Add to Savings and Move to Wallet side by side, as Paper's S1 and P1 draw them. Without `add`,
 * Move to Wallet stands alone; `outDisabled` turns it off, and `disabled` turns them all off.
 */
export function MoveButtons({
  moves,
  add = true,
  outDisabled,
  disabled,
}: {
  moves: SavingsMoves
  add?: boolean
  outDisabled?: boolean
  disabled?: boolean
}) {
  return (
    <View style={styles.actions}>
      {add && (
        <View style={styles.action}>
          <Button
            icon="arrow-down-left-bold"
            title={copy.add}
            isDisabled={disabled}
            onPress={moves.onAdd}
          />
        </View>
      )}
      <View style={styles.action}>
        <Button
          buttonStyle="secondary"
          icon="arrow-up-right-bold"
          title={copy.moveOut}
          isDisabled={disabled || outDisabled}
          onPress={moves.onMoveOut}
        />
      </View>
    </View>
  )
}

/**
 * A vault's mark: the coin it holds, as design-core draws it, or a bank until its asset is read. It
 * takes no press, and VoiceOver and TalkBack skip it, since the vault's name always comes with it.
 */
export function VaultMark({ line, size = DISC }: { line: EngineSavingsLine; size?: number }) {
  return (
    <View style={{ width: size, height: size }} pointerEvents="none" {...UNSPOKEN}>
      {line.symbol ? (
        <CoinIcon symbol={line.symbol} size={size} />
      ) : (
        <Disc icon="bank" size={size} shape="tile" tone="control" />
      )}
    </View>
  )
}

/**
 * A vault's words: its name, its yearly rate, its figure as shown, dots while hidden, and what
 * VoiceOver and TalkBack say for them, with `tag` after the name.
 */
export function vaultWords(line: EngineSavingsLine, hidden: boolean, tag?: string | false) {
  const name = line.name ?? copy.unnamed
  const rate = line.rateText && fill(copy.yearly, { rate: line.rateText })
  const figure = line.balance && dollars(line.balance.atomic, line.balance.decimals)
  const spoken = [name, tag, rate, figure && (hidden ? balanceCopy.hiddenSpoken : figure)]
  return {
    name,
    rate,
    figure: figure && (hidden ? copy.hidden : figure),
    spoken: spoken.filter(Boolean).join(", "),
  }
}

/**
 * A vault's figure, or a shimmer until it is read. While `incomplete`, the figure may still change
 * until this session reads every vault, so it shimmers as the Savings head does.
 */
export function VaultFigure({
  figure,
  incomplete = false,
}: {
  figure: string | undefined
  incomplete?: boolean
}) {
  return figure ? (
    <GlyphShimmer active={incomplete}>
      <Text variant="label">{figure}</Text>
    </GlyphShimmer>
  ) : (
    <Shimmer style={skeleton.amount}>
      <SkeletonBlock {...skeleton.amount} />
    </Shimmer>
  )
}

/**
 * A vault Savings lists: its coin, its name over its yearly rate, its figure and its terms. A press
 * opens its details. Terms opens its one document, or a menu of them when the provider has several,
 * such as Sky's Terms of Use and User Risks. The press lies under the row, so Terms keeps its own
 * press and VoiceOver and TalkBack reach it apart from the row.
 */
function VaultLine({
  line,
  hidden,
  incomplete,
  onOpen,
}: {
  line: EngineSavingsLine
  hidden: boolean
  incomplete: boolean
  onOpen(): void
}) {
  const [pressed, setPressed] = useState(false)
  const { name, rate, figure, spoken } = vaultWords(line, hidden)
  const [terms, ...more] = line.terms
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={spoken}
        accessibilityState={{ busy: !!figure && incomplete }}
        onPress={onOpen}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        style={StyleSheet.absoluteFill}
      />
      <View style={[styles.line, pressed && styles.pressed]} pointerEvents="box-none">
        <VaultMark line={line} />
        <View style={styles.text} pointerEvents="none" {...UNSPOKEN}>
          <Text variant="label">{name}</Text>
          {rate && (
            <Text variant="captionMed" tone="good">
              {rate}
            </Text>
          )}
        </View>
        <View style={styles.end} pointerEvents="box-none">
          <View pointerEvents="none" {...UNSPOKEN}>
            <VaultFigure figure={figure} incomplete={incomplete} />
          </View>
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
                // Short of the figure above it, which opens the details.
                hitSlop={{ top: space[2], bottom: space[8], left: space[8], right: space[8] }}
                onPress={() => void Linking.openURL(terms.url)}
                style={({ pressed }) => pressed && styles.pressed}
              >
                <TermsFace />
              </Pressable>
            )
          )}
        </View>
      </View>
    </View>
  )
}

/** Hides what the row's press or the vault's name already says from VoiceOver and TalkBack. */
const UNSPOKEN = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const

/**
 * A vault's Terms, or one of them, in the action color with the mark of a page that opens outside
 * the app.
 */
export function TermsFace({
  label = copy.terms,
  variant = "captionMed",
}: {
  label?: string
  variant?: "captionMed" | "bodyMed"
}) {
  const { color } = usePalette()
  return (
    <View style={styles.terms}>
      <Text variant={variant} style={{ color: color.action }}>
        {label}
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
