import type { ReactNode } from "react"
import {
  Pressable,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from "react-native"
import { Announced } from "./Announced"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { SettingSwitch } from "./SettingsGroup"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface ListRowProps {
  /** Before the text: a disc, a spinner. */
  leading?: ReactNode
  title?: string
  subtitle?: string
  /** `regular` is an option on a page, on its own tile; `large` is a person in a list or what a search found. */
  size?: "regular" | "large"
  /** A `regular` row set apart from the options above it: a dashed rim in place of its tile. */
  dashed?: boolean
  /** VoiceOver reads the title out as it appears, such as a search result's. */
  announce?: boolean
  /** Before the chevron: a few words, such as Not a contact, or a CountBadge. */
  aside?: ReactNode
  /** Shows a chevron and makes the row a button. */
  onPress?(): void
  /**
   * The search result the keyboard's Go takes: the row takes the action fill, with white text, and
   * ends in this icon on a white disc in place of the chevron. Give its leading disc the `onBrand` tone.
   */
  hit?: IconName
  /**
   * Ends the row in a switch, as a setting a search found, in place of `onPress`. VoiceOver and
   * TalkBack read the switch by the title.
   */
  toggle?: { on: boolean; onChange(on: boolean): void }
  accessibilityLabel?: string
  accessibilityHint?: string
  /** What VoiceOver and TalkBack offer beside a tap, such as the Remove a swipe shows. */
  accessibilityActions?: readonly AccessibilityActionInfo[]
  onAccessibilityAction?(event: AccessibilityActionEvent): void
  /** In place of the title and subtitle. */
  children?: ReactNode
}

/** A row of a list: something to pick, or what a search found. */
export function ListRow({
  leading,
  title,
  subtitle,
  size: rowSize = "regular",
  dashed,
  announce,
  aside,
  onPress,
  hit,
  toggle,
  accessibilityLabel,
  accessibilityHint,
  accessibilityActions,
  onAccessibilityAction,
  children,
}: ListRowProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const body = (
    <>
      {leading}
      {children ?? (
        <View
          style={styles.text}
          importantForAccessibility={toggle && "no-hide-descendants"}
          accessibilityElementsHidden={!!toggle}
        >
          {title &&
            (announce ? (
              <Announced variant="label" tone={hit ? "white" : "primary"}>
                {title}
              </Announced>
            ) : (
              <Text variant="label" tone={hit ? "white" : "primary"}>
                {title}
              </Text>
            ))}
          {subtitle && (
            <Text
              variant="caption"
              tone={hit ? "white" : "secondary"}
              style={hit && styles.hitSubtitle}
            >
              {subtitle}
            </Text>
          )}
        </View>
      )}
      {typeof aside === "string" ? (
        <Text variant="caption" tone="secondary">
          {aside}
        </Text>
      ) : (
        aside
      )}
      {toggle && (
        <SettingSwitch
          label={accessibilityLabel ?? title ?? ""}
          on={toggle.on}
          onChange={toggle.onChange}
        />
      )}
      {hit ? (
        <View style={styles.go}>
          <Icon name={hit} size={size.rowActionIcon} color={color.action} />
        </View>
      ) : (
        onPress && <Icon name="chevron-right" size={16} color={color.textPrimary} />
      )}
    </>
  )
  const style = [
    styles.row,
    rowSize === "large" ? styles.large : styles.regular,
    dashed && styles.dashed,
    hit && styles.hit,
  ]
  if (!onPress) {
    return (
      <View
        style={style}
        accessible={!toggle && !!(title || accessibilityLabel)}
        accessibilityLabel={accessibilityLabel}
      >
        {body}
      </View>
    )
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      onPress={onPress}
      style={({ pressed }) => [style, pressed && pressable.pressed]}
    >
      {body}
    </Pressable>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  row: { flexDirection: "row", alignItems: "center", gap: space[16] },
  hit: { backgroundColor: color.action, backgroundImage: gradient.brand },
  hitSubtitle: { opacity: opacity.idle },
  go: {
    width: size.rowButton,
    height: size.rowButton,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.white,
  },
  regular: { padding: space[16], borderRadius: radius[16], backgroundColor: color.tile },
  dashed: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: color.hintRim,
  },
  large: {
    minHeight: size.row,
    paddingVertical: space[12],
    paddingHorizontal: space[8],
    borderRadius: radius[12],
  },
  text: { flex: 1, gap: space[4] },
}))
