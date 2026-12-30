import type { EngineSplitForm, SplitFormAction } from "@obsidion/mobile-engine/protocol"
import { Fragment, type ReactNode } from "react"
import { StyleSheet, TextInput, View } from "react-native"
import {
  Text,
  TextButton,
  radius,
  size,
  space,
  type as typeStyles,
  usePalette,
} from "@obsidion/mobile-ds"
import copy from "@obsidion/wallet-features/splits/SplitFormScreen/SplitFormScreen.copy"
import { useEchoed } from "../../hooks/useEchoed"
import { fill } from "../../logic/fill/fill"
import { cutToBytes } from "../../logic/splits/splits"

/** Sends one of the form's actions; settles with the engine's reply and never rejects. */
export type Act = (action: SplitFormAction) => Promise<unknown>

/** `text` with each `{key}` replaced by its node, as the web's `fmtNodes`. */
export const fillNodes = (text: string, nodes: Readonly<Record<string, ReactNode>>) =>
  text
    .split(/\{(\w+)\}/)
    .map((part, i) => (i % 2 ? <Fragment key={i}>{nodes[part]}</Fragment> : part))

/** A figure in a line under the list, bold, and green for what the requester gets back. */
export const figure = (amount: string, back?: boolean) => (
  <Text variant="captionBold" {...(back && { tone: "good" as const })}>
    {amount}
  </Text>
)

/** Fill in: the one empty amount takes what is left of the bill. */
export function FillIn({
  form,
  at,
  act,
}: {
  form: EngineSplitForm
  at: number | "mine"
  act: Act
}) {
  const { figures } = form
  if (!form.custom || figures.fill !== at || figures.left === undefined) return null
  return (
    <View style={styles.fill}>
      <TextButton
        label={fill(copy.fillIn, { amount: figures.left })}
        tone="brand"
        onPress={() => act({ action: "fill", place: at })}
      />
    </View>
  )
}

/** A custom amount: a small box with its dollar sign. */
export function AmountInput({
  value,
  label,
  onChange,
}: {
  value: string
  label: string
  onChange(value: string): Promise<unknown>
}) {
  const { color } = usePalette()
  const [typed, setTyped] = useEchoed(value, onChange)
  return (
    <View style={[styles.amount, { backgroundColor: color.canvas }]}>
      <Text variant="bodyMed" tone="secondary">
        $
      </Text>
      <TextInput
        value={typed}
        onChangeText={setTyped}
        placeholder="0.00"
        accessibilityLabel={label}
        keyboardType="decimal-pad"
        placeholderTextColor={color.textSecondary}
        selectionColor={color.fieldFocus}
        style={[styles.input, { color: color.textPrimary }]}
      />
    </View>
  )
}

/**
 * A name typed in place on its row, which the form takes at each key. The form trims what it takes,
 * so the trimmed text is what is sent and echoed back.
 */
export function NameInput({
  value,
  placeholder,
  label,
  maxBytes,
  onChange,
}: {
  value: string
  placeholder: string
  label: string
  /** The longest name a split carries: the field cuts a longer one. */
  maxBytes: number
  onChange(value: string): Promise<unknown>
}) {
  const { color } = usePalette()
  const [typed, setTyped] = useEchoed(value, onChange, (text) => text.trim())
  return (
    <TextInput
      value={typed}
      onChangeText={(text) => setTyped(cutToBytes(text, maxBytes))}
      placeholder={placeholder}
      accessibilityLabel={label}
      autoCapitalize="words"
      autoCorrect={false}
      spellCheck={false}
      returnKeyType="done"
      placeholderTextColor={color.textSecondary}
      selectionColor={color.fieldFocus}
      style={[styles.name, { color: color.textPrimary }]}
    />
  )
}

export function FieldLabel({ children, grow }: { children: string; grow?: boolean }) {
  return (
    <Text variant="field" tone="secondary" style={grow && styles.grow}>
      {children}
    </Text>
  )
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  fill: { alignItems: "flex-end" },
  amount: {
    width: size.splitAmountBox,
    minHeight: size.inlineInput,
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingHorizontal: space[8],
    borderRadius: radius[8],
  },
  input: {
    flex: 1,
    paddingVertical: space[4],
    fontFamily: typeStyles.input.fontFamily,
    fontSize: typeStyles.input.fontSize,
  },
  name: {
    fontFamily: typeStyles.label.fontFamily,
    fontSize: typeStyles.label.fontSize,
    paddingVertical: space[4],
    paddingHorizontal: 0,
  },
})
