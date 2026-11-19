import { useEffect, useRef, useState, type ReactNode } from "react"
import { Animated, Easing, Keyboard, Pressable, ScrollView, StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { layer, radius, space } from "./tokens"
import { themedStyles } from "./theme"

/** A modal sheet over the screen: the web wallet's `Modal`, at the foot of a phone. */
export function Sheet({ children, onClose }: { children: ReactNode; onClose?(): void }) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardHeight()
  const rise = useRef(new Animated.Value(0)).current
  useEffect(() => {
    Animated.timing(rise, {
      toValue: 1,
      duration: 260,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start()
  }, [rise])
  const translateY = rise.interpolate({ inputRange: [0, 1], outputRange: [480, 0] })
  return (
    <View
      style={[StyleSheet.absoluteFill, styles.modal]}
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
    >
      <Animated.View style={[StyleSheet.absoluteFill, styles.overlay, { opacity: rise }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityElementsHidden
          importantForAccessibility="no"
          onPress={onClose}
          disabled={!onClose}
        />
      </Animated.View>
      <View
        style={[styles.holder, { paddingTop: insets.top + space[8], paddingBottom: keyboard }]}
        pointerEvents="box-none"
      >
        <Animated.View style={[styles.sheet, { transform: [{ translateY }] }]}>
          <ScrollView
            style={styles.scroll}
            bounces={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              styles.body,
              { paddingBottom: keyboard ? space[24] : Math.max(insets.bottom, space[32]) },
            ]}
          >
            {children}
          </ScrollView>
        </Animated.View>
      </View>
    </View>
  )
}

/** How much of the screen the keyboard covers, so a sheet can sit on it. */
function useKeyboardHeight() {
  const [height, setHeight] = useState(() => Keyboard.metrics()?.height ?? 0)
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardWillShow", (e) =>
      setHeight(e.endCoordinates.height),
    )
    const hidden = Keyboard.addListener("keyboardWillHide", () => setHeight(0))
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [])
  return height
}

const useStyles = themedStyles(({ color }) => ({
  /** Over the shell's top bar, which floats over its page. */
  modal: { zIndex: layer.overlay },
  overlay: { backgroundColor: color.overlay },
  holder: { flex: 1, justifyContent: "flex-end" },
  sheet: {
    flexShrink: 1,
    overflow: "hidden",
    borderTopLeftRadius: radius[24],
    borderTopRightRadius: radius[24],
    borderTopWidth: 1,
    borderTopColor: color.sheetRim,
    backgroundColor: color.sheet,
  },
  scroll: { flexGrow: 0 },
  body: { gap: space[24], paddingTop: space[24], paddingHorizontal: space[16] },
}))
