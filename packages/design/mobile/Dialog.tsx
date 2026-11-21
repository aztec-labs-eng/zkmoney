import { useEffect, useRef, type ReactNode } from "react"
import { Animated, BackHandler, Easing, StyleSheet, View } from "react-native"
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
 * redesign's "We found your account". It scales in from 96% as it appears. Render it last in a
 * screen that fills the window, and keep it mounted while what it says changes.
 */
export function Dialog({ title, busy, aside, onClose, children }: DialogProps) {
  const styles = useStyles()
  const reduced = useReducedMotion()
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
    if (!onClose) return
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose()
      return true
    })
    return () => back.remove()
  }, [onClose])
  const scale = reduced ? 1 : shown.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] })
  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.scrim, { opacity: shown }]}>
      <Animated.View
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        style={[styles.card, { transform: [{ scale }] }]}
      >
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
    gap: space[20],
    padding: space[24],
    borderRadius: radius[24],
    backgroundColor: color.sheet,
    boxShadow: shadow.float,
  },
  head: { flexDirection: "row", alignItems: "center", gap: space[12] },
  title: { flex: 1 },
}))
