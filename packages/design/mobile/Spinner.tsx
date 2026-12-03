import { useEffect, useRef, type ReactNode } from "react"
import { Animated, Easing } from "react-native"
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from "react-native-svg"
import { copy } from "./Spinner.copy"
import { usePalette } from "./theme"

/**
 * The web design system's `GradientSpinner`. With `color`, the ring takes that one color, as a
 * spinner inside a control takes its label's.
 */
export function GradientSpinner({ size: side = 32, color }: { size?: number; color?: string }) {
  const { stops } = usePalette()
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
            <Stop stopColor={stops.spinner[0]} />
            <Stop offset="1" stopColor={stops.spinner[1]} />
          </LinearGradient>
        </Defs>
        <Path
          d="M40 20C40 23.9556 38.827 27.8224 36.6294 31.1114C34.4318 34.4004 31.3082 36.9638 27.6537 38.4776C23.9991 39.9913 19.9778 40.3874 16.0982 39.6157C12.2186 38.844 8.65491 36.9392 5.85786 34.1421C3.06081 31.3451 1.156 27.7814 0.384294 23.9018C-0.38741 20.0222 0.00865672 16.0009 1.52241 12.3463C3.03616 8.69181 5.59961 5.56824 8.8886 3.37061C12.1776 1.17298 16.0444 0 20 0V4C16.8355 4 13.7421 4.93838 11.1109 6.69649C8.47969 8.45459 6.42893 10.9534 5.21793 13.8771C4.00693 16.8007 3.69007 20.0177 4.30744 23.1214C4.9248 26.2251 6.44865 29.0761 8.68629 31.3137C10.9239 33.5513 13.7749 35.0752 16.8786 35.6926C19.9823 36.3099 23.1993 35.9931 26.1229 34.7821C29.0466 33.5711 31.5454 31.5203 33.3035 28.8891C35.0616 26.2579 36 23.1645 36 20H40Z"
          fill={color ?? "url(#spinner)"}
        />
      </Svg>
    </Spinning>
  )
}

const FilledArc = Animated.createAnimatedComponent(Circle)
const RING_R = 18
const RING_LENGTH = 2 * Math.PI * RING_R

/**
 * `GradientSpinner`'s ring, still, filled clockwise from the top to `progress`, from 0 to 1. Each
 * new `progress` fills over a second, so one that moves each second fills without a jump.
 */
export function GradientRing({ size: side = 32, progress }: { size?: number; progress: number }) {
  const { stops, color } = usePalette()
  const filled = useRef(new Animated.Value(progress)).current
  useEffect(() => {
    const fill = Animated.timing(filled, {
      toValue: progress,
      duration: 1000,
      easing: Easing.linear,
      useNativeDriver: false,
    })
    fill.start()
    return () => fill.stop()
  }, [filled, progress])
  return (
    <Svg width={side} height={side} viewBox="0 0 40 40" accessibilityLabel={copy.loading}>
      <Defs>
        <LinearGradient id="ring" x1="20" y1="0" x2="20" y2="40" gradientUnits="userSpaceOnUse">
          <Stop stopColor={stops.spinner[0]} />
          <Stop offset="1" stopColor={stops.spinner[1]} />
        </LinearGradient>
      </Defs>
      <Circle
        cx={20}
        cy={20}
        r={RING_R}
        fill="none"
        stroke={color.textSecondary}
        strokeOpacity={0.2}
        strokeWidth={4}
      />
      <FilledArc
        cx={20}
        cy={20}
        r={RING_R}
        fill="none"
        stroke="url(#ring)"
        strokeWidth={4}
        strokeLinecap="round"
        strokeDasharray={`${RING_LENGTH} ${RING_LENGTH}`}
        strokeDashoffset={filled.interpolate({
          inputRange: [0, 1],
          outputRange: [RING_LENGTH, 0],
        })}
        transform="rotate(-90 20 20)"
      />
    </Svg>
  )
}

/** The boot screen's ring, as the wallet page's index.html draws it. */
export function RingSpinner() {
  const { color } = usePalette()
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
