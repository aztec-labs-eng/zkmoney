import type { ReactNode } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { Announced } from "./Announced"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { StableText, type Variants } from "./StableText"
import { Text } from "./Text"
import { color, size, space } from "./tokens"

export interface ListRowProps {
  /** Before the text: a disc, a spinner. */
  leading?: ReactNode
  title?: string
  /** Wordings that wait on a read keep the line's height until one shows. */
  subtitle?: string | Variants
  /** `large` is a search result's row; `regular` is an option on a page. */
  size?: "regular" | "large"
  /** VoiceOver reads the title out as it appears, such as a search result's. */
  announce?: boolean
  /** Before the chevron: what the row's person is to the user, such as Not a contact. */
  aside?: string
  /** Shows a chevron and makes the row a button. */
  onPress?(): void
  accessibilityLabel?: string
  accessibilityHint?: string
  /** In place of the title and subtitle. */
  children?: ReactNode
}

/** A row of a list: something to pick, or what a search found. */
export function ListRow({
  leading,
  title,
  subtitle,
  size: rowSize = "regular",
  announce,
  aside,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  children,
}: ListRowProps) {
  const large = rowSize === "large"
  const titleVariant = large ? "label" : "bodyBold"
  const body = (
    <>
      {leading}
      {children ?? (
        <View style={[styles.text, large && styles.textLarge]}>
          {title &&
            (announce ? (
              <Announced variant={titleVariant}>{title}</Announced>
            ) : (
              <Text variant={titleVariant}>{title}</Text>
            ))}
          {typeof subtitle === "string" ? (
            <Text variant="caption" tone="secondary">
              {subtitle}
            </Text>
          ) : (
            subtitle && <StableText variant="caption" tone="secondary" {...subtitle} />
          )}
        </View>
      )}
      {aside && (
        <Text variant="caption" tone="secondary">
          {aside}
        </Text>
      )}
      {onPress && <Icon name="chevron-right" size={16} color={color.textSecondary} />}
    </>
  )
  const style = [styles.row, large && styles.large]
  if (!onPress) {
    return (
      <View
        style={style}
        accessible={!!(title || accessibilityLabel)}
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
      onPress={onPress}
      style={({ pressed }) => [style, pressed && pressable.pressed]}
    >
      {body}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space[8] },
  large: { gap: space[16], minHeight: size.row },
  text: { flex: 1, gap: space[4] },
  textLarge: { gap: space[2] },
})
