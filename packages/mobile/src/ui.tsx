import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Image,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from "react-native-svg"
import { debugText, failureWords } from "./failure"
import { copy as failureCopy } from "./failure.copy"
import { Icon, type IconName } from "./icons"
import { color, gradient, opacity, radius, size, space, type } from "./theme"
import { copy } from "./ui.copy"

/** The glow the shell sits on: shell.css's `.ww-shell__glow`, a 1280-point field cropped centered. */
const SHELL_GLOW = {
  width: 1280,
  height: 749,
  art: { left: -506, top: 71.4, width: 2374, height: 1322.6 },
}

/** The landing's field: `.ww-invite__gradient--landing`, placed as shares of the screen. */
const LANDING_GLOW = { left: -0.395, top: 0.186, width: 1.855, height: 1.59 }

/** The background glow of the shell's pages, or of the landing and sign-in. */
export function Backdrop({ kind }: { kind: "shell" | "landing" }) {
  const { width, height } = useWindowDimensions()
  if (kind === "landing") {
    return (
      <Image
        source={require("../assets/landing-glow.webp")}
        resizeMode="stretch"
        style={{
          position: "absolute",
          opacity: 0.5,
          left: width * LANDING_GLOW.left,
          top: height * LANDING_GLOW.top,
          width: width * LANDING_GLOW.width,
          height: height * LANDING_GLOW.height,
        }}
      />
    )
  }
  return (
    <View
      pointerEvents="none"
      style={[
        styles.glow,
        {
          left: (width - SHELL_GLOW.width) / 2,
          width: SHELL_GLOW.width,
          height: SHELL_GLOW.height,
        },
      ]}
    >
      <Image
        source={require("../assets/glow.webp")}
        resizeMode="stretch"
        style={[styles.glowArt, SHELL_GLOW.art]}
      />
    </View>
  )
}

/** The app tile and wordmark. */
export function BrandLockup() {
  return (
    <View style={styles.brand} accessible accessibilityLabel="zk.money">
      <View style={styles.brandTile}>
        <Image source={require("../assets/app-icon-glow.webp")} style={styles.brandArt} />
        <Text style={[styles.brandTileText, { top: 13 }]}>zk.</Text>
        <Text style={[styles.brandTileText, { top: 21 }]}>money</Text>
      </View>
      <Text style={styles.wordmark}>zk.money</Text>
    </View>
  )
}

interface ButtonProps {
  label: string
  /** `primary` is the gradient capsule, for a surface's one main action. */
  kind?: "primary" | "secondary"
  icon?: IconName
  disabled?: boolean
  onPress(): void
}

/** The design system's `PrimaryGradientButton`. */
export function Button({ label, kind = "primary", icon, disabled, onPress }: ButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        kind === "primary" ? (disabled ? styles.primaryOff : styles.primary) : styles.secondary,
        disabled && kind === "secondary" && styles.secondaryOff,
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.buttonBody}>
        {icon && <Icon name={icon} size={24} color={disabled ? color.textMuted : color.white} />}
        <Text style={[styles.buttonLabel, disabled && styles.buttonLabelOff]}>{label}</Text>
      </View>
    </Pressable>
  )
}

/** A round glass button with an icon: `zkm-glass-circle`, and the header's `ww-iconbtn`. */
export function RoundButton({
  icon,
  label,
  iconSize = 16,
  big,
  disabled,
  onPress,
}: {
  icon: IconName
  label: string
  iconSize?: number
  /** The header's 50-point size, ringed. */
  big?: boolean
  disabled?: boolean
  onPress(): void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={big ? 0 : space[4]}
      onPress={onPress}
      style={({ pressed }) => [
        styles.round,
        big && styles.roundBig,
        disabled && styles.secondaryOff,
        pressed && styles.pressed,
      ]}
    >
      <Icon name={icon} size={iconSize} color={color.white} />
    </Pressable>
  )
}

/** A gradient disc holding an icon or a letter: an avatar, a badge, the paylink mark. */
export function Disc({
  icon,
  letter,
  size: diameter = 52,
  tone = "brand",
}: {
  icon?: IconName
  letter?: string
  size?: number
  tone?: "brand" | "avatar"
}) {
  return (
    <View
      style={[styles.disc, { width: diameter, height: diameter, backgroundImage: gradient[tone] }]}
    >
      {icon && <Icon name={icon} size={diameter / 2} color={color.white} />}
      {letter && (
        <Text style={[styles.discLetter, { fontSize: diameter * 0.42 }]}>
          {letter.toUpperCase()}
        </Text>
      )}
    </View>
  )
}

/** The design system's `GradientSpinner`. */
export function GradientSpinner({ size: side = 32 }: { size?: number }) {
  return (
    <Spinning period={1000}>
      <Svg width={side} height={side} viewBox="0 0 40 40" accessibilityLabel={copy.loading}>
        <Defs>
          <LinearGradient
            id="spinner"
            x1="20"
            y1="0"
            x2="20"
            y2="40"
            gradientUnits="userSpaceOnUse"
          >
            <Stop stopColor="#7C3AED" />
            <Stop offset="1" stopColor="#2D6BFF" />
          </LinearGradient>
        </Defs>
        <Path
          d="M40 20C40 23.9556 38.827 27.8224 36.6294 31.1114C34.4318 34.4004 31.3082 36.9638 27.6537 38.4776C23.9991 39.9913 19.9778 40.3874 16.0982 39.6157C12.2186 38.844 8.65491 36.9392 5.85786 34.1421C3.06081 31.3451 1.156 27.7814 0.384294 23.9018C-0.38741 20.0222 0.00865672 16.0009 1.52241 12.3463C3.03616 8.69181 5.59961 5.56824 8.8886 3.37061C12.1776 1.17298 16.0444 0 20 0V4C16.8355 4 13.7421 4.93838 11.1109 6.69649C8.47969 8.45459 6.42893 10.9534 5.21793 13.8771C4.00693 16.8007 3.69007 20.0177 4.30744 23.1214C4.9248 26.2251 6.44865 29.0761 8.68629 31.3137C10.9239 33.5513 13.7749 35.0752 16.8786 35.6926C19.9823 36.3099 23.1993 35.9931 26.1229 34.7821C29.0466 33.5711 31.5454 31.5203 33.3035 28.8891C35.0616 26.2579 36 23.1645 36 20H40Z"
          fill="url(#spinner)"
        />
      </Svg>
    </Spinning>
  )
}

/** The boot screen's ring, as index.html draws it. */
export function RingSpinner() {
  return (
    <Spinning period={1400}>
      <Svg width={28} height={28} viewBox="0 0 28 28">
        <Circle
          cx={14}
          cy={14}
          r={12.32}
          fill="none"
          stroke={color.textSecondary}
          strokeWidth={3.36}
          strokeLinecap="round"
          strokeDasharray="61.93 15.48"
        />
      </Svg>
    </Spinning>
  )
}

function Spinning({ period, children }: { period: number; children: ReactNode }) {
  const turn = useRef(new Animated.Value(0)).current
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(turn, {
        toValue: 1,
        duration: period,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    )
    loop.start()
    return () => loop.stop()
  }, [turn, period])
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] })
  return <Animated.View style={{ transform: [{ rotate }] }}>{children}</Animated.View>
}

interface FieldProps
  extends Pick<
    TextInputProps,
    "value" | "onChangeText" | "placeholder" | "keyboardType" | "autoFocus"
  > {
  label: string
  /** Beside the label, at the other end: "Available: $12.00", "Optional". */
  aside?: ReactNode
  /** Inside the box, after the text: MAX, a currency pill. */
  trailing?: ReactNode
  /** Inside the box, before the text: a currency sign. */
  leading?: string
  /** The request form's large amount. */
  large?: boolean
  error?: string
  autoCorrect?: boolean
}

/** The design system's `TextField`. */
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
      <View style={styles.fieldHead}>
        {/* VoiceOver reads the label once, as the input's own. */}
        <Text style={styles.fieldLabel} accessibilityElementsHidden importantForAccessibility="no">
          {label}
        </Text>
        {aside}
      </View>
      <View
        style={[
          styles.fieldBox,
          large && styles.fieldBoxLarge,
          focused && styles.fieldFocus,
          !!error && styles.fieldError,
        ]}
      >
        {leading && (
          <Text
            style={styles.fieldLeading}
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {leading}
          </Text>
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
          style={[styles.fieldInput, large && styles.fieldInputLarge]}
        />
        {trailing}
      </View>
      {error && <Announced style={styles.fieldErrorText}>{error}</Announced>}
    </View>
  )
}

/** The bordered card of label and value rows a review shows. */
export function DetailRows({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <View style={styles.details}>
      {rows.map(([label, value]) => (
        <View
          key={label}
          style={styles.detailRow}
          accessible
          accessibilityLabel={`${label}, ${value}`}
        >
          <Text style={styles.detailLabel}>{label}</Text>
          <Text style={styles.detailValue}>{value}</Text>
        </View>
      ))}
    </View>
  )
}

/** A modal sheet over the screen: the web wallet's `Modal`, at the foot of a phone. */
export function Sheet({ children, onClose }: { children: ReactNode; onClose?(): void }) {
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
        style={[styles.sheetHolder, { paddingTop: insets.top + space[8], paddingBottom: keyboard }]}
        pointerEvents="box-none"
      >
        <Animated.View style={[styles.sheet, { transform: [{ translateY }] }]}>
          <ScrollView
            style={styles.sheetScroll}
            bounces={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              styles.sheetBody,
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

/** A sheet's head: back and close in its corners, a mark, a title and the line under it. */
export function SheetHead({
  title,
  subtitle,
  mark,
  onBack,
  onClose,
}: {
  title: string
  subtitle?: string
  mark?: ReactNode
  onBack?(): void
  onClose?(): void
}) {
  return (
    <View style={styles.sheetHead}>
      <View style={styles.sheetCorners}>
        {onBack ? <RoundButton icon="chevron-left" label={copy.back} onPress={onBack} /> : <View />}
        {onClose && <RoundButton icon="close" label={copy.close} onPress={onClose} />}
      </View>
      {mark}
      <Text style={styles.sheetTitle} accessibilityRole="header">
        {title}
      </Text>
      {subtitle && <Text style={styles.sheetSubtitle}>{subtitle}</Text>}
    </View>
  )
}

/** Text that appears after an action. VoiceOver reads it out, since its focus is elsewhere. */
export function Announced({ style, children }: { style: StyleProp<TextStyle>; children: string }) {
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(children)
  }, [children])
  return <Text style={style}>{children}</Text>
}

/** A failure in the app's words, and its debug text. */
export function Failure({
  failure,
  style,
}: {
  failure: EngineFailure
  style?: StyleProp<ViewStyle>
}) {
  return (
    <View style={[styles.failure, style]}>
      <Announced style={styles.failureText}>{failureWords(failure, failureCopy)}</Announced>
      <Debug text={debugText(failure)} />
    </View>
  )
}

/** A failure's code and debug text, which only a development build shows. */
export function Debug({ text }: { text: string }) {
  return __DEV__ ? <Text style={styles.debug}>{text}</Text> : null
}

/** For any control that dims while pressed. */
export const pressable = StyleSheet.create({ pressed: { opacity: opacity.pressed } })

const styles = StyleSheet.create({
  glow: {
    position: "absolute",
    top: 0,
    overflow: "hidden",
    opacity: 0.5,
    transform: [{ scaleY: -1 }],
  },
  glowArt: { position: "absolute" },
  brand: { flexDirection: "row", alignItems: "center", gap: space[12] },
  brandTile: {
    width: 44,
    height: 44,
    borderRadius: radius[8],
    overflow: "hidden",
    backgroundColor: "#181818",
  },
  brandArt: { position: "absolute", left: -16, top: 26, width: 73, height: 34 },
  brandTileText: {
    position: "absolute",
    left: 6,
    fontFamily: type.wordmark.fontFamily,
    fontSize: 10.5,
    lineHeight: 10,
    letterSpacing: -0.25,
    color: color.textPrimary,
  },
  wordmark: { ...type.wordmark, color: color.textPrimary },
  pressed: { opacity: opacity.pressed },
  button: {
    minHeight: size.cta,
    paddingHorizontal: space[16],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  primary: { backgroundImage: gradient.brand },
  primaryOff: { backgroundColor: "#1a1a1a", backgroundImage: gradient.brandOff },
  secondary: { backgroundColor: color.pill, borderWidth: 1, borderColor: color.pill },
  secondaryOff: { opacity: opacity.off },
  buttonBody: { flexDirection: "row", alignItems: "center", gap: space[8] },
  buttonLabel: { ...type.cta, color: color.white },
  buttonLabelOff: { color: "rgba(255, 255, 255, 0.5)" },
  round: {
    width: size.glassCircle,
    height: size.glassCircle,
    borderRadius: radius.full,
    backgroundColor: color.glass,
    alignItems: "center",
    justifyContent: "center",
  },
  roundBig: {
    width: size.iconButton,
    height: size.iconButton,
    borderWidth: 1,
    borderColor: color.glassRim,
  },
  disc: { borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  discLetter: { fontFamily: type.title.fontFamily, color: color.white },
  field: { gap: space[8] },
  fieldHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  fieldLabel: { ...type.field, color: color.textPrimary },
  fieldBox: {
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
  fieldBoxLarge: { minHeight: 60 },
  fieldFocus: { borderColor: color.fieldFocus },
  fieldError: { borderColor: color.bad },
  fieldLeading: { fontFamily: type.title.fontFamily, fontSize: 26, color: color.textSecondary },
  // No line height: iOS sets a typed line low in a box sized for one.
  fieldInput: {
    flex: 1,
    paddingVertical: space[12],
    fontFamily: type.input.fontFamily,
    fontSize: type.input.fontSize,
    color: color.textPrimary,
  },
  fieldInputLarge: { fontFamily: type.title.fontFamily, fontSize: 26 },
  fieldErrorText: { ...type.caption, color: color.bad },
  details: {
    gap: 22,
    padding: space[16],
    borderRadius: radius[12],
    borderWidth: 1,
    borderColor: color.fieldRim,
    backgroundColor: color.field,
  },
  detailRow: { flexDirection: "row", justifyContent: "space-between", gap: space[24] },
  detailLabel: { ...type.body, color: color.textSecondary },
  detailValue: { ...type.bodyMed, color: color.white, flexShrink: 1, textAlign: "right" },
  /** Over the shell's header, which floats over its page. */
  modal: { zIndex: 3 },
  overlay: { backgroundColor: color.overlay },
  sheetHolder: { flex: 1, justifyContent: "flex-end" },
  sheet: {
    flexShrink: 1,
    overflow: "hidden",
    borderTopLeftRadius: radius[32],
    borderTopRightRadius: radius[32],
    backgroundColor: color.sheet,
  },
  sheetScroll: { flexGrow: 0 },
  sheetBody: { gap: space[20], paddingTop: space[32], paddingHorizontal: space[24] },
  sheetHead: { alignItems: "center", gap: space[4] },
  sheetCorners: {
    position: "absolute",
    top: -12,
    left: -4,
    right: -6,
    flexDirection: "row",
    justifyContent: "space-between",
    zIndex: 1,
  },
  sheetTitle: {
    ...type.title,
    color: color.textPrimary,
    marginTop: space[16],
    textAlign: "center",
  },
  sheetSubtitle: { ...type.caption, color: color.textSecondary, textAlign: "center" },
  failure: { gap: space[4] },
  failureText: { ...type.body, color: color.bad },
  debug: { ...type.caption, color: color.textMuted },
})
