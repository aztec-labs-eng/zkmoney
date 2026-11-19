import type { ReactNode } from "react"
import { TextInput, View } from "react-native"
import { Icon } from "./Icon"
import { Text } from "./Text"
import { radius, size, space, type } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface SearchFieldProps {
  value: string
  onChangeText(text: string): void
  focused: boolean
  onFocusChange(focused: boolean): void
  /** What VoiceOver calls the field. */
  label: string
  placeholder: string
  /** After the text: the domain a tag sits under, such as `.zk.money`. */
  suffix?: string
  /** A panel under the field, reaching under the top bar's button before it. */
  results?: ReactNode
  /** A page's own field, a capsule, rather than the top bar's: its panel spans the field alone. */
  alone?: boolean
}

/** The search: the top bar's tile, or a page's capsule, with what it found in a panel under it. */
export function SearchField({
  value,
  onChangeText,
  focused,
  onFocusChange,
  label,
  placeholder,
  suffix,
  results,
  alone,
}: SearchFieldProps) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <View style={[styles.search, alone && styles.alone, focused && styles.focused]}>
      <Icon name="search-field" size={18} color={color.textSecondary} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        onFocus={() => onFocusChange(true)}
        onBlur={() => onFocusChange(false)}
        accessibilityLabel={label}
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
      {suffix && (
        <Text variant="bodyMed" tone="secondary" maxFontSizeMultiplier={1.3}>
          {suffix}
        </Text>
      )}
      {results && (
        <View style={[styles.results, alone ? styles.resultsAlone : styles.resultsBar]}>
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
  alone: { minHeight: size.field, paddingHorizontal: space[20], borderRadius: radius.full },
  focused: { borderColor: color.fieldFocus },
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
}))
