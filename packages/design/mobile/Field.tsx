import { useState, type ReactNode } from "react"
import { Text as NativeText, TextInput, View, type TextInputProps } from "react-native"
import { Announced } from "./Announced"
import { Text } from "./Text"
import { radius, size, space, type } from "./tokens"
import { themedStyles, usePalette } from "./theme"
import { useSheetAutoFocus } from "./useSheetAutoFocus"

export interface FieldProps
  extends Pick<
    TextInputProps,
    | "value"
    | "onChangeText"
    | "onSubmitEditing"
    | "placeholder"
    | "keyboardType"
    | "autoFocus"
    | "autoCapitalize"
    | "editable"
  > {
  label: string
  /** Beside the label, at the other end: "Available: $12.00". */
  aside?: ReactNode
  /** Inside the box, after the text: a currency pill. */
  trailing?: ReactNode
  /** Inside the box, before the text: a currency sign. */
  leading?: string
  /** A capsule with no label over it, such as the message under an amount; VoiceOver still reads the label. */
  pill?: boolean
  error?: string
  autoCorrect?: boolean
}

/**
 * Keyboards with no return key. Over one, iOS puts a bar with a Done button when the field sets a
 * return key type.
 */
const NUMBER_PADS = new Set<TextInputProps["keyboardType"]>([
  "number-pad",
  "decimal-pad",
  "numeric",
  "phone-pad",
  "ascii-capable-number-pad",
])

/** A text field: its label over a tile, which a rim marks while it has focus. */
export function Field({
  label,
  aside,
  trailing,
  leading,
  pill,
  error,
  autoCorrect = false,
  ...input
}: FieldProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const [focused, setFocused] = useState(false)
  const focus = useSheetAutoFocus(input.autoFocus, input.editable)
  return (
    <View style={styles.field}>
      {!pill && (
        <View style={styles.head}>
          {/* VoiceOver reads the label once, as the input's own. */}
          <Text
            variant="field"
            tone="secondary"
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {label}
          </Text>
          {aside}
        </View>
      )}
      <View
        style={[styles.box, pill && styles.pill, focused && styles.focus, !!error && styles.error]}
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
          ref={focus.ref}
          autoFocus={focus.autoFocus}
          onChangeText={(text) => {
            focus.onTyped()
            input.onChangeText?.(text)
          }}
          accessibilityLabel={label}
          autoCorrect={autoCorrect}
          returnKeyType={NUMBER_PADS.has(input.keyboardType) ? undefined : "done"}
          onFocus={() => {
            focus.onFocus()
            setFocused(true)
          }}
          onBlur={() => {
            if (focus.onBlur()) setFocused(false)
          }}
          placeholderTextColor={color.textSecondary}
          selectionColor={color.fieldFocus}
          style={styles.input}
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

// No line height on either: iOS sets a typed line low in a box sized for one.
const INPUT = { fontFamily: type.input.fontFamily, fontSize: type.input.fontSize }

const useStyles = themedStyles(({ color }) => ({
  field: { gap: space[8] },
  head: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  box: {
    minHeight: size.field,
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingHorizontal: space[12],
    borderRadius: radius[12],
    borderWidth: 1,
    borderColor: color.tile,
    backgroundColor: color.tile,
  },
  pill: { borderRadius: radius.full, paddingHorizontal: space[20] },
  focus: { borderColor: color.fieldFocus },
  error: { borderColor: color.bad },
  leading: { ...INPUT, color: color.textSecondary },
  input: { ...INPUT, flex: 1, paddingVertical: space[12], color: color.textPrimary },
}))
