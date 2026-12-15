import { useState } from "react"
import { Pressable, TextInput, View } from "react-native"
import { Announced } from "./Announced"
import { pressable } from "./pressable"
import { SIGN, withoutSign, withSign } from "./signedAmount"
import { Text } from "./Text"
import { radius, space, type } from "./tokens"
import { themedStyles, usePalette } from "./theme"
import { useSheetAutoFocus } from "./useSheetAutoFocus"

export interface AmountFieldProps {
  value: string
  onChangeText(text: string): void
  /** What VoiceOver calls the field. */
  label: string
  placeholder?: string
  autoFocus?: boolean
  /** Under the amount: what there is to spend, such as "Available: $12.00". */
  note?: string
  /** What VoiceOver says for the note, when its text does not read aloud, such as a hidden balance. */
  noteLabel?: string
  /** A chip beside the note, such as Max. */
  action?: { label: string; onPress(): void }
  error?: string
  /** False holds the amount, as a request fixes what paying it sends. */
  editable?: boolean
}

/** An amount to pay, large on its own tile, with what there is to spend under it. */
export function AmountField({
  value,
  onChangeText,
  label,
  placeholder = `${SIGN}0.00`,
  autoFocus,
  note,
  noteLabel,
  action,
  error,
  editable,
}: AmountFieldProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const [focused, setFocused] = useState(false)
  const focus = useSheetAutoFocus(autoFocus, editable)
  return (
    <View style={styles.field}>
      <View style={[styles.card, focused && styles.focus, !!error && styles.error]}>
        <TextInput
          ref={focus.ref}
          value={withSign(value)}
          onChangeText={(text) => {
            focus.onTyped()
            onChangeText(withoutSign(text))
          }}
          accessibilityLabel={label}
          placeholder={placeholder}
          keyboardType="decimal-pad"
          autoFocus={focus.autoFocus}
          editable={editable}
          autoCorrect={false}
          onFocus={() => {
            focus.onFocus()
            setFocused(true)
          }}
          onBlur={() => {
            if (focus.onBlur()) setFocused(false)
          }}
          placeholderTextColor={color.textSecondary}
          selectionColor={color.fieldFocus}
          style={styles.figure}
        />
        {(note || action) && (
          <View style={styles.under}>
            {note && (
              <Text variant="caption" tone="secondary" accessibilityLabel={noteLabel}>
                {note}
              </Text>
            )}
            {action && (
              <Pressable
                accessibilityRole="button"
                hitSlop={space[8]}
                onPress={action.onPress}
                style={({ pressed }) => [styles.chip, pressed && pressable.pressed]}
              >
                <Text variant="captionBold">{action.label}</Text>
              </Pressable>
            )}
          </View>
        )}
      </View>
      {error && (
        <Announced variant="caption" tone="bad" align="center">
          {error}
        </Announced>
      )}
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  field: { gap: space[8] },
  card: {
    alignItems: "center",
    gap: space[12],
    paddingVertical: space[24],
    paddingHorizontal: space[16],
    borderRadius: radius[16],
    borderWidth: 1,
    borderColor: color.tile,
    backgroundColor: color.tile,
  },
  focus: { borderColor: color.fieldFocus },
  error: { borderColor: color.bad },
  // No line height: iOS sets a typed line low in a box sized for one.
  figure: {
    alignSelf: "stretch",
    padding: 0,
    textAlign: "center",
    fontFamily: type.amount.fontFamily,
    fontSize: type.amount.fontSize,
    color: color.textPrimary,
  },
  under: { flexDirection: "row", alignItems: "center", gap: space[8] },
  chip: {
    paddingVertical: space[4],
    paddingHorizontal: space[10],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
}))
