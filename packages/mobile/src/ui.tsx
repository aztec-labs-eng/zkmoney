import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, type ReactNode } from "react"
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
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
  /** Only a `gradient` capsule has a disabled look. */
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
      <Text
        style={[
          styles.ctaLabel,
          disabled && kind === "gradient" && styles.gradientOffLabel,
          busy && pressable.hidden,
        ]}
      >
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

/** Text that appears after an action. VoiceOver reads it out, since its focus is elsewhere. */
function Announced({ style, children }: { style: TextStyle; children: string }) {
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
  gradientOffLabel: { color: color.brandDisabledText },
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
})
