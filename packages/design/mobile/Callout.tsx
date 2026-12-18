import { useEffect, type ReactNode } from "react"
import { AccessibilityInfo, Pressable, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface CalloutAction {
  title: string
  onPress(): void
}

interface CalloutWords {
  /** `bad` for a failure, `warn` for a wait or what can be tried again, `neutral` for a result. */
  tone?: "bad" | "warn" | "neutral"
  /** The glyph before the words, when the tone's own does not fit. */
  icon?: IconName
  title: string
  body?: string
  /** A slimmer tile, for one that sits over a page's own content, such as on Wallet. */
  compact?: boolean
  /** VoiceOver reads the title and the body as the tile appears, as for a failure after a tap. */
  announce?: boolean
}

export type CalloutProps = CalloutWords &
  (
    | {
        /** The next steps, under the words. */
        actions?: readonly CalloutAction[]
        /** Under the actions, such as the line that says a report was sent. */
        children?: ReactNode
        onPress?: never
      }
    | {
        /** Opens what the tile is about: the whole tile is a button, with a chevron at its end. */
        onPress(): void
        actions?: never
        children?: never
      }
  )

const GLYPHS = {
  bad: "alert-circle",
  warn: "clock-line",
  neutral: "info-outline",
} as const satisfies Record<NonNullable<CalloutProps["tone"]>, IconName>

/**
 * A tinted tile that says what went wrong, what waits, or what came of a request, with the next step
 * on its buttons. VoiceOver reads its title and body as one element, then each button.
 */
export function Callout({
  tone = "bad",
  icon,
  title,
  body,
  compact,
  announce,
  actions = [],
  onPress,
  children,
}: CalloutProps) {
  const styles = useStyles()
  const { color, callout } = usePalette()
  const ink = tone === "neutral" ? color.textPrimary : callout[tone].ink
  const label = [title, body].filter(Boolean).join(", ")
  useEffect(() => {
    if (announce) AccessibilityInfo.announceForAccessibility(label)
  }, [announce, label])
  const words = (
    <View style={[styles.line, !body && styles.centered]}>
      <Icon
        name={icon ?? GLYPHS[tone]}
        size={size.calloutGlyph}
        color={tone === "neutral" ? color.textSecondary : ink}
      />
      <View style={styles.words}>
        <Text variant="heading" style={{ color: ink }}>
          {title}
        </Text>
        {body && <Text variant="body">{body}</Text>}
      </View>
      {onPress && (
        <View style={styles.chevron}>
          <Icon name="chevron-right" size={size.calloutChevron} color={ink} />
        </View>
      )}
    </View>
  )
  const tile = [styles.tile, styles[tone], compact && styles.compact]
  if (onPress)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        style={({ pressed }) => [tile, pressed && pressable.pressed]}
      >
        {words}
      </Pressable>
    )
  return (
    <View style={tile}>
      <View accessible accessibilityLabel={label}>
        {words}
      </View>
      {actions.length > 0 && (
        <View style={styles.actions}>
          {actions.map((action) => (
            <Pressable
              key={action.title}
              accessibilityRole="button"
              accessibilityLabel={action.title}
              hitSlop={space[4]}
              onPress={action.onPress}
              style={({ pressed }) => [
                styles.button,
                tone === "neutral" ? styles.onTile : styles.onTint,
                pressed && pressable.pressed,
              ]}
            >
              <Text variant="bodyBold">{action.title}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {children && <View style={styles.under}>{children}</View>}
    </View>
  )
}

/** The words' indent under the glyph, so the actions line up with the title. */
const INDENT = size.calloutGlyph + space[12]

const useStyles = themedStyles(({ color, callout }) => ({
  tile: { gap: space[12], padding: space[16], borderRadius: radius[16] },
  compact: { paddingVertical: space[12] },
  bad: { backgroundColor: callout.bad.fill },
  warn: { backgroundColor: callout.warn.fill },
  neutral: { backgroundColor: color.tile },
  line: { flexDirection: "row", alignItems: "flex-start", gap: space[12] },
  centered: { alignItems: "center" },
  words: { flex: 1, gap: space[4] },
  chevron: { alignSelf: "center" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space[8], paddingLeft: INDENT },
  under: { paddingLeft: INDENT },
  button: {
    minHeight: size.calloutButton,
    justifyContent: "center",
    paddingHorizontal: space[16],
    borderRadius: radius.full,
  },
  onTint: { backgroundColor: callout.button },
  onTile: { backgroundColor: color.control },
}))
