import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Animated, Easing, PixelRatio, StyleSheet, View } from "react-native"
import { useReduceMotion } from "./reduceMotion"
import { lightSteps, steppedLightPath } from "./sweep"
import { motion, opacity, skeleton } from "./tokens"

/** The light, in enough steps that its sides read as a gradient while it moves. */
const steps = lightSteps(16)

export interface GlyphShimmerProps {
  /** false shows the figure as it is. Default true. */
  active?: boolean
  /** The figure, such as a `Text`. It is drawn again inside each step of the light. */
  children: ReactNode
}

/**
 * The web wallet's shimmer clipped to the glyphs: while active, the figure shows dimmed and a light
 * crosses its glyphs, and only its glyphs, again and again. With Reduce Motion on, it holds still,
 * dimmed. The light crosses this component's own width, so let it hug the figure.
 */
export function GlyphShimmer({ active = true, children }: GlyphShimmerProps) {
  const [box, setBox] = useState({ width: 0, height: 0 })
  const progress = useRef(new Animated.Value(0)).current
  const still = useReduceMotion()
  const moving = active && !still && box.width > 0
  useEffect(() => {
    if (!moving) return
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: motion.glyphShimmer,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    )
    loop.start()
    return () => {
      loop.stop()
      progress.setValue(0)
    }
  }, [moving, progress])
  const light = useMemo(() => {
    if (!moving) return null
    const path = steppedLightPath(box.width, skeleton.glyphLight, steps.length, PixelRatio.get())
    return {
      width: path.width,
      step: path.step,
      translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [path.from, path.to] }),
      back: progress.interpolate({ inputRange: [0, 1], outputRange: [-path.from, -path.to] }),
    }
  }, [moving, box.width, progress])
  return (
    <View
      onLayout={({ nativeEvent: { layout } }) =>
        setBox({ width: layout.width, height: layout.height })
      }
    >
      <View style={active && styles.dimmed}>{children}</View>
      {light && (
        <Animated.View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[
            styles.light,
            { width: light.width, transform: [{ translateX: light.translateX }] },
          ]}
        >
          {steps.map((shown, index) => (
            <View
              key={index}
              style={[styles.step, { left: index * light.step, width: light.step, opacity: shown }]}
            >
              <Animated.View
                style={[
                  styles.figure,
                  {
                    left: -index * light.step,
                    width: box.width,
                    height: box.height,
                    transform: [{ translateX: light.back }],
                  },
                ]}
              >
                {children}
              </Animated.View>
            </View>
          ))}
        </Animated.View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  dimmed: { opacity: opacity.shimmerBase },
  light: { position: "absolute", top: 0, bottom: 0, left: 0 },
  step: { position: "absolute", top: 0, bottom: 0, overflow: "hidden" },
  figure: { position: "absolute", top: 0 },
})
