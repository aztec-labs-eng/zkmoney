import { Pressable, StyleSheet, View } from "react-native"
import {
  BalanceSkeleton,
  Button,
  CrossFade,
  GlyphShimmer,
  Icon,
  opacity,
  size,
  space,
  Text,
  type,
  usePalette,
} from "@obsidion/mobile-ds"
import { dollars, splitCents, type Figure } from "../../logic/amount/amount"
import { copy } from "./BalanceHead.copy"

interface Props {
  /** The word over the figure: the account it is, such as Wallet, or Total value. */
  label: string
  /** What VoiceOver calls the figure. */
  spoken: string
  /** Absent until it is read: the figure draws as a skeleton. */
  figure?: Figure
  /** No account yet, by the person's choice: the figure is $0, with a line on how to start. */
  guest?: boolean
  /** The figure shows as dots, as the web wallet's eye hides it. */
  hidden: boolean
  onHide(hidden: boolean): void
  /** Receive opens once the account does. */
  receive: boolean
  /** Send waits for the balance. */
  send: boolean
  onReceive(): void
  onSend(): void
}

/**
 * The head of a page with a balance, as Accounts and Wallet have: the figure under its name and
 * currency, with the eye that hides it, then Receive and Send. The figure draws as a skeleton until
 * it is read, and cross-fades in. While it can still climb, as while a deposit the chain holds may be
 * missing from it, it shimmers, as the web wallet's does, hidden or not.
 */
export function BalanceHead({
  label,
  spoken,
  figure,
  guest,
  hidden,
  onHide,
  receive,
  send,
  onReceive,
  onSend,
}: Props) {
  const { color } = usePalette()
  const text = figure
    ? dollars(figure.atomic, figure.decimals)
    : guest
    ? dollars("0", 0)
    : undefined
  const parts = text && splitCents(text)
  const incomplete = !!figure && !figure.complete
  return (
    <>
      <View style={styles.balance}>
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
            hidden ? copy.hiddenSpoken : text ?? copy.balanceLoading
          }`}
          accessibilityState={{ busy: !figure?.complete }}
        >
          {hidden ? (
            <GlyphShimmer active={incomplete}>
              <Text variant="heroFit" numberOfLines={1}>
                {copy.hidden}
              </Text>
            </GlyphShimmer>
          ) : (
            <CrossFade ready={!!parts} placeholder={<BalanceSkeleton />}>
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
        {guest && (
          <Text variant="caption" tone="secondary" align="center">
            {copy.start}
          </Text>
        )}
      </View>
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
    </>
  )
}

const styles = StyleSheet.create({
  balance: { alignItems: "center", gap: space[12], paddingTop: space[8] },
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
