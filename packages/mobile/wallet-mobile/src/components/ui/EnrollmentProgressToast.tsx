/**
 * EnrollmentProgressToast — Shows a minimal toast during background
 * App Attest enrollment and cert chain proof generation.
 */

import React, { useState, useEffect } from "react"
import { View, Text, StyleSheet, Animated } from "react-native"
import { useEnrollment } from "../../contexts/EnrollmentContext"
import type { EnrollmentStage } from "../../backend/SponsorZkService"

const STAGE_LABELS: Record<EnrollmentStage, string> = {
  "generating-key": "Generating device key...",
  "attesting": "Creating attestation...",
  "parsing-attestation": "Parsing attestation...",
  "loading-circuit": "Loading circuit...",
  "proving": "Generating proof...",
  "caching": "Saving...",
  "complete": "Setup complete",
}

export const EnrollmentProgressToast = () => {
  const { isEnrolling, progress } = useEnrollment()
  const [isVisible, setIsVisible] = useState(false)
  const [fadeAnim] = useState(new Animated.Value(0))
  const [spinAnim] = useState(new Animated.Value(0))
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [startTime, setStartTime] = useState<number | null>(null)

  // Spinner rotation
  useEffect(() => {
    const animation = Animated.loop(
      Animated.timing(spinAnim, {
        toValue: 1,
        duration: 1000,
        useNativeDriver: true,
      }),
    )
    animation.start()
    return () => animation.stop()
  }, [spinAnim])

  // Show/hide based on enrollment state
  useEffect(() => {
    if (isEnrolling && !isVisible) {
      setIsVisible(true)
      setStartTime(Date.now())
      setElapsedSeconds(0)
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 300,
        useNativeDriver: true,
      }).start()
    } else if (!isEnrolling && isVisible) {
      Animated.timing(fadeAnim, {
        toValue: 0,
        duration: 300,
        useNativeDriver: true,
      }).start(() => {
        setIsVisible(false)
        setStartTime(null)
      })
    }
  }, [isEnrolling, isVisible, fadeAnim])

  // Elapsed timer
  useEffect(() => {
    if (!startTime) return
    const interval = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startTime) / 1000))
    }, 1000)
    return () => clearInterval(interval)
  }, [startTime])

  if (!isVisible) return null

  const stageText = progress
    ? `${STAGE_LABELS[progress.stage]} ${elapsedSeconds}s`
    : `Setting up sponsored transactions... ${elapsedSeconds}s`

  const spin = spinAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  })

  return (
    <Animated.View
      style={[
        styles.toastContainer,
        {
          opacity: fadeAnim,
          transform: [
            {
              translateY: fadeAnim.interpolate({
                inputRange: [0, 1],
                outputRange: [20, 0],
              }),
            },
          ],
        },
      ]}
    >
      <View style={styles.toast}>
        <View style={styles.iconContainer}>
          <Animated.View style={[styles.spinner, { transform: [{ rotate: spin }] }]} />
        </View>
        <Text style={styles.toastText}>{stageText}</Text>
      </View>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  toastContainer: {
    position: "absolute",
    bottom: 100,
    right: 16,
    left: 16,
    zIndex: 999,
  },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1c203d",
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
    borderWidth: 1,
    borderColor: "#2a2f4f",
  },
  iconContainer: {
    marginRight: 12,
  },
  spinner: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: "#6366f1",
    borderTopColor: "transparent",
  },
  toastText: {
    fontFamily: "Inter",
    fontSize: 13,
    color: "#e5e7eb",
    fontWeight: "500",
    flex: 1,
  },
})
