import type { ReactNode } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import {
  BalanceSkeleton,
  Button,
  CrossFade,
  GlyphShimmer,
  Icon,
  opacity,
  PageStrip,
  type PageDotsProps,
  size,
  space,
  Text,
  type,
  usePalette,
} from "@obsidion/mobile-ds"
import { dollars, splitCents, type Figure } from "../../logic/amount/amount"
import { copy } from "./BalanceHead.copy"

/** What shows in a figure's place when there is none to load, and what VoiceOver says for it. */
export interface NoFigure {
  text: string
  spoken: string
}

/** One page's head, which the dots slide to: its figure under its name, and a line under that. */
export interface BalancePage {
  /** The word over the figure: the account it is, such as Wallet, or Total value. */
  label: string
  /** What VoiceOver calls the figure. */
  spoken: string
  /** Absent until it is read: the figure draws as a skeleton. */
  figure?: Figure
  /** In the figure's place, once none is loading. */
  noFigure?: NoFigure
  /** A line under the figure, such as the money on its way to Savings. */
  note?: ReactNode
}

/** The tab bar's tabs as page dots under the figure, with each tab's head in the same order. */
export interface BalancePager extends PageDotsProps {
  heads: readonly BalancePage[]
}

interface Props {
  /** The figures show as dots, as the web wallet's eye hides them. */
  hidden: boolean
  onHide(hidden: boolean): void
  /** The tabs' heads side by side, which a sideways swipe on the head or a tap on a dot slides between. */
  pager: BalancePager
  /** The buttons under the head, such as Receive and Send. */
  children?: ReactNode
}

/**
 * The head of a tab bar's page with a balance, as Accounts, Wallet and Savings have: the figure
 * under its name and currency, with the eye that hides it, the dots that page between the tabs, then
 * the page's buttons. The figure draws as a skeleton until it is read, and cross-fades in. While it
 * can still climb, as while a deposit the chain holds may be missing from it, it shimmers, as the web
 * wallet's does, hidden or not.
 */
export function BalanceHead({ hidden, onHide, pager, children }: Props) {
  return (
    <>
      <View style={styles.balance}>
        <PageStrip pager={pager}>
          {(index) => <Head page={pager.heads[index]!} hidden={hidden} onHide={onHide} />}
        </PageStrip>
      </View>
      {children}
    </>
  )
}

function Head({
  page: { label, spoken, figure, noFigure, note },
  hidden,
  onHide,
}: {
  page: BalancePage
  hidden: boolean
  onHide(hidden: boolean): void
}) {
  const { color } = usePalette()
  const text = figure && dollars(figure.atomic, figure.decimals)
  const parts = text && splitCents(text)
  const incomplete = !!figure && !figure.complete
  const instead = figure ? undefined : noFigure
  return (
    <View style={styles.head}>
      <View style={styles.label}>
        <Text variant="stage">{label}</Text>
        <Text variant="stage" tone="secondary">
          {copy.currency}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={hidden ? copy.show : copy.hide}
          hitSlop={space[12]}
          onPress={() => onHide(!hidden)}
          style={({ pressed }) => pressed && styles.pressed}
        >
          <Icon
            name={hidden ? "eye-off" : "eye"}
            size={size.balanceEye}
            color={color.textSecondary}
          />
        </Pressable>
      </View>
      {/* One height for the skeleton and the figure, so the page keeps it when the figure arrives. */}
      <View
        style={styles.figureBox}
        accessible
        accessibilityLabel={`${spoken}, ${
          hidden ? copy.hiddenSpoken : text ?? instead?.spoken ?? copy.balanceLoading
        }`}
        accessibilityState={{ busy: !figure?.complete && !instead }}
      >
        {hidden ? (
          <GlyphShimmer active={incomplete}>
            <Text variant="heroFit" numberOfLines={1}>
              {copy.hidden}
            </Text>
          </GlyphShimmer>
        ) : (
          <CrossFade ready={!!parts || !!instead} placeholder={<BalanceSkeleton />}>
            {instead && (
              <Text variant="title" align="center">
                {instead.text}
              </Text>
            )}
            {parts && (
              <GlyphShimmer active={incomplete}>
                <Text variant="heroFit" adjustsFontSizeToFit numberOfLines={1}>
                  {parts.whole}
                  <Text variant="cents" tone="secondary">
                    {parts.cents}
                  </Text>
                </Text>
              </GlyphShimmer>
            )}
          </CrossFade>
        )}
      </View>
      {note}
    </View>
  )
}

/** Receive and Send, under the head of Accounts and Wallet. */
export function ReceiveSend({
  receive,
  send,
  onReceive,
  onSend,
}: {
  /** Receive opens once the account does. */
  receive: boolean
  /** Send waits for the balance. */
  send: boolean
  onReceive(): void
  onSend(): void
}) {
  return (
    <View style={styles.actions}>
      <View style={styles.action}>
        <Button
          icon="arrow-down-left-bold"
          title={copy.receive}
          isDisabled={!receive}
          onPress={onReceive}
        />
      </View>
      <View style={styles.action}>
        <Button
          buttonStyle="secondary"
          icon="arrow-up-right-bold"
          title={copy.send}
          isDisabled={!send}
          onPress={onSend}
        />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  balance: { paddingTop: space[8] },
  head: { alignItems: "center", gap: space[12] },
  label: { flexDirection: "row", alignItems: "center", gap: space[6] },
  pressed: { opacity: opacity.pressed },
  figureBox: {
    minHeight: type.hero.lineHeight,
    justifyContent: "center",
    alignItems: "center",
  },
  actions: { flexDirection: "row", gap: space[16] },
  action: { flex: 1 },
})
