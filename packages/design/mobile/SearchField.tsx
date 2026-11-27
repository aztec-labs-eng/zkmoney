import type { ReactNode } from "react"
import { LayoutAnimation, Pressable, TextInput, View } from "react-native"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { useReduceMotion } from "./reduceMotion"
import { Text } from "./Text"
import { motion, radius, size, space, type } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface SearchFieldProps {
  value: string
  onChangeText(text: string): void
  focused: boolean
  onFocusChange(focused: boolean): void
  /** What VoiceOver calls the field. */
  label: string
  placeholder: string
  /** A capsule after the text that empties the field, shown while it holds text. */
  clear?: { label: string; onPress(): void }
  /** A capsule after the text that closes the search, shown while it is passed. */
  cancel?: { label: string; onPress(): void }
  /** The keyboard's Search key. */
  onSubmit?(): void
  /**
   * The panel fills this height under the field, as while the top bar's search is open. Focus and
   * Cancel then ease the layout change, unless Reduce Motion is on.
   */
  fill?: number
  /** A panel under the field, reaching under the top bar's button before it. */
  results?: ReactNode
  /** A page's own field, a capsule, rather than the top bar's: its panel spans the field alone. */
  alone?: boolean
  /** It takes no typing, as while the account it would search for has not opened. */
  disabled?: boolean
}

/** The search: the top bar's tile, or a page's capsule, with what it found in a panel under it. */
export function SearchField({
  value,
  onChangeText,
  focused,
  onFocusChange,
  label,
  placeholder,
  clear,
  cancel,
  onSubmit,
  fill,
  results,
  alone,
  disabled,
}: SearchFieldProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const reduce = useReduceMotion()
  const animate = () => {
    if (fill !== undefined && !reduce)
      LayoutAnimation.configureNext(
        LayoutAnimation.create(motion.search, "easeInEaseOut", "opacity"),
      )
  }
  const capsule = cancel ?? (clear && value !== "" ? clear : undefined)
  return (
    <View
      onAccessibilityEscape={cancel?.onPress}
      style={[
        styles.search,
        alone && styles.alone,
        capsule && styles.clearing,
        focused && styles.focused,
      ]}
    >
      <Icon name="search-field" size={alone ? 20 : 18} color={color.textSecondary} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        onFocus={() => {
          animate()
          onFocusChange(true)
        }}
        onBlur={() => {
          animate()
          onFocusChange(false)
        }}
        onSubmitEditing={onSubmit}
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        editable={!disabled}
        placeholder={placeholder}
        placeholderTextColor={color.textSecondary}
        maxFontSizeMultiplier={1.3}
        selectionColor={color.fieldFocus}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="search"
        style={styles.input}
      />
      {capsule && (
        <Pressable
          accessibilityRole="button"
          hitSlop={space[8]}
          onPress={() => {
            if (capsule === cancel) animate()
            capsule.onPress()
          }}
          style={({ pressed }) => [styles.clear, pressed && pressable.pressed]}
        >
          <Text variant="captionMed" maxFontSizeMultiplier={1.3}>
            {capsule.label}
          </Text>
        </Pressable>
      )}
      {results && (
        <View
          style={[
            styles.results,
            fill !== undefined
              ? [styles.resultsFill, { height: fill }]
              : alone
              ? styles.resultsAlone
              : styles.resultsBar,
          ]}
        >
          {results}
        </View>
      )}
    </View>
  )
}

const useStyles = themedStyles(({ color, shadow }) => ({
  search: {
    flex: 1,
    minHeight: size.iconButton + space[4],
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingHorizontal: space[16],
    borderRadius: radius[12],
    borderWidth: 1,
    borderColor: color.tile,
    backgroundColor: color.tile,
  },
  alone: {
    minHeight: size.field,
    gap: space[12],
    paddingHorizontal: space[20],
    borderRadius: radius.full,
  },
  clearing: { paddingRight: space[12] },
  focused: { borderColor: color.fieldFocus },
  clear: {
    paddingVertical: space[6],
    paddingHorizontal: space[12],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
  input: {
    flex: 1,
    alignSelf: "stretch",
    fontFamily: type.bodyMed.fontFamily,
    fontSize: type.bodyMed.fontSize,
    color: color.textPrimary,
  },
  results: {
    position: "absolute",
    padding: space[8],
    gap: space[4],
    borderRadius: radius[16],
    borderWidth: 1,
    borderColor: color.menuRim,
    backgroundColor: color.menu,
    boxShadow: shadow.float,
  },
  resultsBar: {
    top: size.iconButton + space[12],
    left: -(size.iconButton + space[16]),
    right: 0,
  },
  resultsAlone: { top: size.field + space[8], left: 0, right: 0 },
  resultsFill: { top: size.iconButton + space[12], left: 0, right: 0 },
}))
