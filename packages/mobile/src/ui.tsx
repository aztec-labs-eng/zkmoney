import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, type ReactNode } from "react"
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { debugText, failureWords } from "./failure"
import { copy as failureCopy } from "./failure.copy"
import { color, gradient, opacity, radius, size, space, typography } from "./theme"

export const shortAddress = (address: string) => `${address.slice(0, 10)}…${address.slice(-8)}`

/** A scrolling screen inside the safe area. `spread` pushes its last child to the bottom. */
export function Screen({ children, spread }: { children: ReactNode; spread?: boolean }) {
  const insets = useSafeAreaInsets()
  return (
    <ScrollView
      style={styles.screen}
      // A field under the keyboard scrolls into view, and a tap on a button reaches it.
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      // A decimal pad has no return key, so a drag closes it.
      keyboardDismissMode="on-drag"
      contentContainerStyle={[
        {
          paddingTop: insets.top + space[24],
          paddingBottom: insets.bottom + space[24],
          paddingHorizontal: space[16],
          gap: space[16],
        },
        spread && styles.spread,
      ]}
    >
      {children}
    </ScrollView>
  )
}

/** A screen's title and the line under it. */
export function Header({ title, lead }: { title: string; lead: string }) {
  return (
    <View style={styles.header}>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.lead}>{lead}</Text>
    </View>
  )
}

interface CtaProps {
  label: string
  /**
   * `gradient` for a screen's one main action, `plain` for any other. The design system's glass
   * capsules have no React Native form, so `plain` stands in for them.
   */
  kind: "gradient" | "plain"
  busy?: boolean
  disabled?: boolean
  onPress(): void
}

/** The design system's primary capsule. */
export function Cta({ label, kind, busy, disabled, onPress }: CtaProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.cta,
        styles[kind],
        disabled && kind === "gradient" && styles.gradientOff,
        pressed && pressable.pressed,
      ]}
    >
      <Text style={[styles.ctaLabel, disabled && styles.ctaLabelOff, busy && pressable.hidden]}>
        {label}
      </Text>
      {busy && <ActivityIndicator style={StyleSheet.absoluteFill} color={color.textPrimary} />}
    </Pressable>
  )
}

/** A text-only button, for an action a screen does not lead with. */
export function TextButton({ label, onPress }: { label: string; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      hitSlop={space[12]}
      style={({ pressed }) => [styles.textButton, pressed && pressable.pressed]}
    >
      <Text style={styles.textButtonLabel}>{label}</Text>
    </Pressable>
  )
}

/** What the app knows of a field's text. */
export interface Hint {
  text: string
  tone: "good" | "bad" | "plain"
}

interface FieldProps
  extends Pick<
    TextInputProps,
    | "value"
    | "onChangeText"
    | "placeholder"
    | "keyboardType"
    | "autoCapitalize"
    | "autoCorrect"
    | "editable"
  > {
  label: string
  /** Shown before the text, such as a currency sign. */
  prefix?: string
  hint?: Hint
}

/** A labeled line of text the user types. */
export function Field({ label, prefix, hint, autoCorrect = false, ...input }: FieldProps) {
  return (
    <View style={styles.field}>
      {/* VoiceOver reads the label once, as the input's own. */}
      <Text style={styles.fieldLabel} accessibilityElementsHidden importantForAccessibility="no">
        {label}
      </Text>
      <View style={styles.fieldBox}>
        {prefix && (
          <Text style={styles.fieldText} accessibilityElementsHidden importantForAccessibility="no">
            {prefix}
          </Text>
        )}
        <TextInput
          {...input}
          accessibilityLabel={label}
          autoCorrect={autoCorrect}
          returnKeyType="done"
          placeholderTextColor={color.textMuted}
          selectionColor={color.textPrimary}
          style={[styles.fieldText, styles.fieldInput]}
        />
      </View>
      {hint &&
        (hint.tone === "plain" ? (
          <Text style={[styles.fieldHint, hintTone.plain]}>{hint.text}</Text>
        ) : (
          // A verdict on what was typed arrives while VoiceOver's focus is in the field.
          <Announced style={[styles.fieldHint, hintTone[hint.tone]]}>{hint.text}</Announced>
        ))}
    </View>
  )
}

interface ChoiceProps<T extends string> {
  label: string
  options: readonly { value: T; label: string }[]
  value: T
  disabled?: boolean
  onChange(value: T): void
}

/** One of a few options, side by side. */
export function Choice<T extends string>({
  label,
  options,
  value,
  disabled,
  onChange,
}: ChoiceProps<T>) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map((option) => {
          const selected = option.value === value
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected, disabled }}
              disabled={disabled}
              onPress={() => onChange(option.value)}
              style={({ pressed }) => [
                styles.choice,
                selected && styles.choiceOn,
                pressed && pressable.pressed,
              ]}
            >
              <Text style={[styles.choiceLabel, selected && styles.choiceLabelOn]}>
                {option.label}
              </Text>
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}

/** Text that appears after an action. VoiceOver reads it out, since its focus is elsewhere. */
function Announced({ style, children }: { style: StyleProp<TextStyle>; children: string }) {
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(children)
  }, [children])
  return <Text style={style}>{children}</Text>
}

/** A failure in the app's words, and its debug text. */
export function Failure({ failure }: { failure: EngineFailure }) {
  return (
    <>
      <Announced style={styles.failure}>{failureWords(failure, failureCopy)}</Announced>
      <Debug text={debugText(failure)} />
    </>
  )
}

/** Holds a screen's failure or notice above its buttons, inset as `Header` is. */
export function Message({ children }: { children: ReactNode }) {
  return <View style={styles.message}>{children}</View>
}

/** Something the user should know that stops nothing. */
export function Notice({ children }: { children: string }) {
  return <Announced style={styles.notice}>{children}</Announced>
}

/** A failure's code and debug text, which only a development build shows. */
export function Debug({ text }: { text: string }) {
  return __DEV__ ? <Text style={styles.debug}>{text}</Text> : null
}

export const card = {
  backgroundColor: color.surfaceCard,
  borderRadius: radius[12],
  paddingHorizontal: space[16],
} as const

/** For any button that dims while pressed and keeps its label's room under a spinner. */
export const pressable = StyleSheet.create({
  pressed: { opacity: opacity.pressed },
  // Still laid out, so the button keeps its width under the spinner.
  hidden: { opacity: 0 },
})

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.surfaceCanvas },
  spread: { flexGrow: 1, justifyContent: "space-between" },
  header: { gap: space[4], paddingHorizontal: space[4] },
  title: { ...typography.display, color: color.textPrimary },
  lead: { ...typography.cardTitleMed, color: color.textSecondary },
  cta: {
    minHeight: size.cta,
    paddingHorizontal: space[24],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  gradient: { backgroundImage: gradient.brand },
  gradientOff: {
    backgroundColor: color.brandDisabledBase,
    backgroundImage: gradient.brandDisabled,
  },
  ctaLabelOff: { color: color.brandDisabledText },
  plain: {
    backgroundColor: color.surfacePlain,
    borderWidth: 1,
    borderColor: color.surfacePlain,
  },
  ctaLabel: { ...typography.section, color: color.textPrimary },
  textButton: { alignSelf: "center", paddingVertical: space[8] },
  textButtonLabel: { ...typography.bodyMed, color: color.textSecondary },
  message: { gap: space[4], paddingHorizontal: space[4] },
  failure: { ...typography.body, color: color.accentPink },
  notice: { ...typography.body, color: color.accentOrange },
  debug: { ...typography.caption, color: color.textMuted },
  field: { gap: space[8] },
  fieldLabel: { ...typography.body, color: color.textSecondary, paddingHorizontal: space[4] },
  fieldBox: {
    ...card,
    minHeight: size.cta,
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
  },
  // No line height: iOS sets a typed line low in a box sized for one.
  fieldText: {
    fontSize: typography.section.fontSize,
    fontWeight: typography.section.fontWeight,
    color: color.textPrimary,
  },
  fieldInput: { flex: 1, paddingVertical: space[12] },
  fieldHint: { ...typography.body, paddingHorizontal: space[4] },
  choices: { flexDirection: "row", gap: space[8] },
  choice: {
    flex: 1,
    minHeight: size.cta,
    paddingHorizontal: space[12],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.surfaceCard,
  },
  choiceOn: { backgroundColor: color.surfaceStrong },
  choiceLabel: { ...typography.cardTitleMed, color: color.textSecondary },
  choiceLabelOn: { color: color.textPrimary },
})

const hintTone = StyleSheet.create({
  good: { color: color.accentGreen },
  bad: { color: color.accentPink },
  plain: { color: color.textSecondary },
})
