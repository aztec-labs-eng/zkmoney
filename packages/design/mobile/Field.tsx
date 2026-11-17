import { useState, type ReactNode } from "react"
import { Text as NativeText, StyleSheet, TextInput, View, type TextInputProps } from "react-native"
import { Announced } from "./Announced"
import { Text } from "./Text"
import { color, radius, size, space, type } from "./tokens"

export interface FieldProps
  extends Pick<
    TextInputProps,
    "value" | "onChangeText" | "onSubmitEditing" | "placeholder" | "keyboardType" | "autoFocus"
  > {
  label: string
  /** Beside the label, at the other end: "Available: $12.00", "Optional". */
  aside?: ReactNode
  /** Inside the box, after the text: MAX, a currency pill. */
  trailing?: ReactNode
  /** Inside the box, before the text: a currency sign. */
  leading?: string
  /** The request page's large amount. */
  large?: boolean
  error?: string
  autoCorrect?: boolean
}

/** The web design system's `TextField`. */
export function Field({
  label,
  aside,
  trailing,
  leading,
  large,
  error,
  autoCorrect = false,
  ...input
}: FieldProps) {
  const [focused, setFocused] = useState(false)
  return (
    <View style={styles.field}>
      <View style={styles.head}>
        {/* VoiceOver reads the label once, as the input's own. */}
        <Text variant="field" accessibilityElementsHidden importantForAccessibility="no">
          {label}
        </Text>
        {aside}
      </View>
      <View
        style={[
          styles.box,
          large && styles.boxLarge,
          focused && styles.focus,
          !!error && styles.error,
        ]}
      >
        {leading && (
          <NativeText
            style={styles.leading}
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {leading}
          </NativeText>
        )}
        <TextInput
          {...input}
          accessibilityLabel={label}
          autoCorrect={autoCorrect}
          returnKeyType="done"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholderTextColor={color.textMuted}
          selectionColor={color.fieldFocus}
          style={[styles.input, large && styles.inputLarge]}
        />
        {trailing}
      </View>
      {error && (
        <Announced variant="caption" tone="bad">
          {error}
        </Announced>
      )}
    </View>
  )
}

const LARGE = { fontFamily: type.title.fontFamily, fontSize: 26 }

const styles = StyleSheet.create({
  field: { gap: space[8] },
  head: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  box: {
    minHeight: size.field,
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingHorizontal: space[16],
    borderRadius: radius[12],
    borderWidth: 1,
    borderColor: color.fieldRim,
    backgroundColor: color.field,
  },
  boxLarge: { minHeight: size.fieldLarge },
  focus: { borderColor: color.fieldFocus },
  error: { borderColor: color.bad },
  // No line height on either: iOS sets a typed line low in a box sized for one.
  leading: { ...LARGE, color: color.textSecondary },
  input: {
    flex: 1,
    paddingVertical: space[12],
    fontFamily: type.input.fontFamily,
    fontSize: type.input.fontSize,
    color: color.textPrimary,
  },
  inputLarge: LARGE,
})
