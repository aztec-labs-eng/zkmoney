import { useEffect, useRef, useState, type ReactNode } from "react"
import { AccessibilityInfo, Animated, StyleSheet, View } from "react-native"
import { motion } from "./tokens"

export interface CrossFadeProps {
  /** The content has arrived. */
  ready: boolean
  /** What shows until then, such as a skeleton. */
  placeholder: ReactNode
  children: ReactNode
}

/**
 * Shows `placeholder` until `ready`, then fades it out over the content as the content fades in where
 * it stood. Content ready on the first frame shows at once, so a page opened again does not fade.
 * The content keeps its place once the fade ends, so what runs inside it, such as a light, goes on.
 */
export function CrossFade({ ready, placeholder, children }: CrossFadeProps) {
  const shown = useRef(new Animated.Value(ready ? 1 : 0)).current
  const [was, setWas] = useState(ready)
  const [fading, setFading] = useState(false)
  if (ready !== was) {
    setWas(ready)
    setFading(ready)
  }
  useEffect(() => {
    if (!fading) return
    let current = true
    shown.setValue(0)
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (!current) return
      Animated.timing(shown, {
        toValue: 1,
        duration: reduce ? 0 : motion.crossFade,
        useNativeDriver: true,
      }).start(() => {
        if (current) setFading(false)
      })
    })
    return () => {
      current = false
    }
  }, [fading, shown])
  if (!ready) return <>{placeholder}</>
  return (
    <View>
      <Animated.View style={{ opacity: shown }}>{children}</Animated.View>
      {fading && (
        <Animated.View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.over, { opacity: shown.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }]}
        >
          {placeholder}
        </Animated.View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({ over: { ...StyleSheet.absoluteFill } })
