import { BlurView } from "expo-blur"
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react"
import {
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  TextInput,
  View,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Backdrop } from "./Backdrop"
import { Glass, liquidGlass } from "./Glass"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { useReduceMotion } from "./reduceMotion"
import { layout, motion, radius, size, space, type } from "./tokens"
import { themedStyles, usePalette, useTheme } from "./theme"
import { usePageSides } from "./usePageSides"

const android = Platform.OS === "android"

export interface SearchOverlayProps {
  open: boolean
  value: string
  onChangeText(text: string): void
  /** What VoiceOver calls the field. */
  label: string
  placeholder: string
  /** Closes the search: iOS's round button beside the field, Android's back button in it, and the system's back. */
  close: { label: string; onPress(): void }
  /** Empties the field: a cross at its end while it holds text. */
  clear: { label: string; onPress(): void }
  /** The keyboard's Search key. */
  onSubmit?(): void
  /** It has left the screen, once iOS has dismissed it, so a sheet can open without going with it. */
  onClosed?(): void
  /** What the search found, under the field: a ScrollView that clears the keyboard. */
  children: ReactNode
}

/**
 * The search over the whole screen, tab bar included, as a tap on `SearchBar` opens it, with the field
 * focused. On iOS the app stays in view under it, blurred, and the field and its close button are
 * Liquid Glass from iOS 26. On Android it is Material 3's full-screen search: the page's own surface,
 * a back button at the field's start and a hairline under it. It fades in as the field drops into place,
 * and fades out, at once when the phone asks for less motion.
 */
export function SearchOverlay({
  open,
  value,
  onChangeText,
  label,
  placeholder,
  close,
  clear,
  onSubmit,
  onClosed,
  children,
}: SearchOverlayProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
  const reduce = useReduceMotion()
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const shown = useRef(new Animated.Value(0)).current
  const [mounted, setMounted] = useState(open)
  if (open && !mounted) setMounted(true)
  const latest = useRef(onClosed)
  useEffect(() => {
    latest.current = onClosed
  })

  useEffect(() => {
    if (!mounted) return
    const run = Animated.timing(shown, {
      toValue: open ? 1 : 0,
      duration: reduce ? 0 : motion.search,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    })
    run.start(({ finished }) => {
      if (!finished || open) return
      setMounted(false)
      // Android's Modal reports no dismissal, and closing it takes nothing over it along.
      if (android) latest.current?.()
    })
    if (open) input.current?.focus()
    return () => run.stop()
  }, [open, mounted, reduce, shown])

  const moved = (from: number) =>
    reduce ? 0 : shown.interpolate({ inputRange: [0, 1], outputRange: [from, 0] })
  const field = (
    <TextInput
      ref={input}
      value={value}
      onChangeText={onChangeText}
      onSubmitEditing={onSubmit}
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
  )
  const emptier = value !== "" && (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={clear.label}
      hitSlop={space[8]}
      onPress={clear.onPress}
      style={({ pressed }) => [styles.clear, pressed && pressable.pressed]}
    >
      <Icon name="x-bold" size={size.exampleIcon} color={color.textSecondary} />
    </Pressable>
  )
  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onShow={() => {
        // Android opens the Modal's window with light status bar icons, whatever the app shows.
        if (android) StatusBar.setBarStyle(theme === "dark" ? "light-content" : "dark-content")
        input.current?.focus()
      }}
      onDismiss={onClosed}
      onRequestClose={close.onPress}
    >
      <View
        style={styles.layer}
        pointerEvents={open ? "auto" : "none"}
        onAccessibilityEscape={close.onPress}
      >
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: shown }]}>
          {android ? (
            <View style={[StyleSheet.absoluteFill, styles.surface]}>
              <Backdrop />
            </View>
          ) : (
            <BlurView tint="systemMaterial" intensity={100} style={StyleSheet.absoluteFill} />
          )}
        </Animated.View>
        <Animated.View
          style={[
            styles.head,
            {
              paddingTop: insets.top + (android ? space[8] : layout.topBarInset),
              // UIKit skips Liquid Glass under a parent faded below full opacity, and never draws it later.
              opacity: liquidGlass ? 1 : shown,
              transform: [{ translateY: moved(-space[8]) }],
            },
          ]}
        >
          {android ? (
            <>
              <View
                style={[
                  styles.androidField,
                  { paddingLeft: sides.left, paddingRight: sides.right },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={close.label}
                  hitSlop={space[8]}
                  onPress={close.onPress}
                  style={({ pressed }) => pressed && pressable.pressed}
                >
                  <Icon name="chevron-left" size={24} color={color.textPrimary} />
                </Pressable>
                {field}
                {emptier}
              </View>
              <View style={styles.hairline} />
            </>
          ) : (
            <View style={[styles.row, { paddingLeft: sides.left, paddingRight: sides.right }]}>
              <Glass fill={color.control} style={styles.field}>
                <Icon name="search-field" size={18} color={color.textSecondary} />
                {field}
                {emptier}
              </Glass>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={close.label}
                onPress={close.onPress}
                style={({ pressed }) => pressed && !liquidGlass && pressable.pressed}
              >
                <Glass fill={color.control} interactive style={styles.round}>
                  <Icon name="close" size={20} color={color.textPrimary} />
                </Glass>
              </Pressable>
            </View>
          )}
        </Animated.View>
        <Animated.View
          style={[
            styles.body,
            {
              paddingLeft: sides.left,
              paddingRight: sides.right,
              opacity: shown,
              transform: [{ translateY: moved(space[16]) }],
            },
          ]}
        >
          {children}
        </Animated.View>
      </View>
    </Modal>
  )
}

const useStyles = themedStyles(({ color }) => ({
  layer: { flex: 1 },
  surface: { backgroundColor: color.canvas },
  head: { paddingBottom: space[12] },
  row: { flexDirection: "row", alignItems: "center", gap: space[12] },
  field: {
    flex: 1,
    minHeight: size.glassCircle,
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingHorizontal: space[16],
    borderRadius: radius.full,
  },
  round: {
    width: size.glassCircle,
    height: size.glassCircle,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  androidField: {
    minHeight: size.field + space[8],
    flexDirection: "row",
    alignItems: "center",
    gap: space[16],
  },
  hairline: { height: StyleSheet.hairlineWidth, backgroundColor: color.divider },
  input: {
    flex: 1,
    alignSelf: "stretch",
    fontFamily: type.bodyMed.fontFamily,
    fontSize: type.bodyMed.fontSize,
    color: color.textPrimary,
  },
  clear: { padding: space[4] },
  body: { flex: 1 },
}))
