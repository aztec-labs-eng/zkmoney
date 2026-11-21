import { useEffect, useRef, type ReactNode } from "react"
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  Easing,
  ScrollView,
  StyleSheet,
  View,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { copy } from "./Dialog.copy"
import { useReducedMotion } from "./motion"
import { RoundButton } from "./RoundButton"
import { GradientSpinner } from "./Spinner"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

export interface DialogProps {
  title: string
  /** What it says still runs: a spinner leads the title. */
  busy?: boolean
  /** A few words at the title's end, such as how long a wait has run. */
  aside?: string
  /**
   * Shows a close button at the title's end, which Android's back and VoiceOver's escape also
   * press. Without it, only the page takes the dialog down, as while a wait runs.
   */
  onClose?(): void
  /** What it says and the actions it offers, under the title. */
  children?: ReactNode
}

/**
 * A card centered over the dimmed screen, for an outcome the user must see before going on, as the
 * redesign's "We found your account". It scales in from 96% as it appears, VoiceOver reads out
 * its title each time it changes, and it scrolls when it is taller than the safe area. Render it
 * last in a screen that fills the window, and keep it mounted while what it says changes.
 */
export function Dialog({ title, busy, aside, onClose, children }: DialogProps) {
  const styles = useStyles()
  const reduced = useReducedMotion()
  const insets = useSafeAreaInsets()
  const shown = useRef(new Animated.Value(0)).current
  useEffect(() => {
    Animated.timing(shown, {
      toValue: 1,
      duration: 200,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start()
  }, [shown])
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(title)
  }, [title])
  useEffect(() => {
    if (!onClose) return
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose()
      return true
    })
    return () => back.remove()
  }, [onClose])
  const scale = reduced ? 1 : shown.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] })
  return (
    <Animated.View
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
      style={[
        StyleSheet.absoluteFill,
        styles.scrim,
        { paddingVertical: Math.max(insets.top, insets.bottom) + space[16], opacity: shown },
      ]}
    >
      <Animated.View style={[styles.card, { transform: [{ scale }] }]}>
        <ScrollView bounces={false} style={styles.scroll} contentContainerStyle={styles.content}>
          <View style={styles.head}>
            {busy && <GradientSpinner size={size.dialogSpinner} />}
            <Text variant="page" accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            {aside && (
              <Text variant="caption" tone="secondary">
                {aside}
              </Text>
            )}
            {onClose && (
              <RoundButton
                icon="close"
                iconSize={18}
                size={size.sheetButton}
                label={copy.close}
                onPress={onClose}
              />
            )}
          </View>
          {children}
        </ScrollView>
      </Animated.View>
    </Animated.View>
  )
}

const useStyles = themedStyles(({ color, shadow }) => ({
  scrim: {
    justifyContent: "center",
    paddingHorizontal: space[16],
    backgroundColor: color.overlay,
  },
  card: {
    maxHeight: "100%",
    borderRadius: radius[24],
    backgroundColor: color.sheet,
    boxShadow: shadow.float,
  },
  scroll: { flexGrow: 0 },
  content: { gap: space[20], padding: space[24] },
  head: { flexDirection: "row", alignItems: "center", gap: space[12] },
  title: { flex: 1 },
}))
