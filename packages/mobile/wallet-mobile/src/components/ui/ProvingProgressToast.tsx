import React, { useState, useEffect } from "react"
import { View, Text, StyleSheet, Animated } from "react-native"
import { provingProgress, ProvingStage } from "@aztec/foundation/proving-progress"

export const ProvingProgressToast = () => {
  const [provingStage, setProvingStage] = useState<ProvingStage | null>(null)
  const [stageStartTime, setStageStartTime] = useState<number | null>(null)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [isVisible, setIsVisible] = useState(false)
  const [fadeAnim] = useState(new Animated.Value(0))
  const [spinAnim] = useState(new Animated.Value(0))

  // Spinner rotation animation
  useEffect(() => {
    const spinAnimation = Animated.loop(
      Animated.timing(spinAnim, {
        toValue: 1,
        duration: 1000,
        useNativeDriver: true,
      }),
    )
    spinAnimation.start()
    return () => spinAnimation.stop()
  }, [spinAnim])

  // Listen to proving progress events
  useEffect(() => {
    const handleStageStart = ({ stage, startTime }: { stage: ProvingStage; startTime: number }) => {
      // console.log(`[ProvingProgressToast] Stage started: ${stage}`)
      setProvingStage(stage)
      setStageStartTime(startTime)
      setElapsedSeconds(0)

      // Fade in animation (only if not already visible)
      if (!isVisible) {
        setIsVisible(true)
        Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 300,
          useNativeDriver: true,
        }).start()
      }
    }

    const handleStageComplete = ({ stage }: { stage: ProvingStage }) => {
      // Only fade out after the final "mining" stage completes
      if (stage === "mining") {
        dismiss()
      }
      // For other stages, keep the toast visible - it will update to the next stage
    }

    const dismiss = () => {
      Animated.timing(fadeAnim, {
        toValue: 0,
        duration: 300,
        useNativeDriver: true,
      }).start(() => {
        setProvingStage(null)
        setStageStartTime(null)
        setIsVisible(false)
      })
    }

    provingProgress.on("stage-start", handleStageStart)
    provingProgress.on("stage-complete", handleStageComplete)
    provingProgress.on("reset", dismiss)

    return () => {
      provingProgress.off("stage-start", handleStageStart)
      provingProgress.off("stage-complete", handleStageComplete)
      provingProgress.off("reset", dismiss)
    }
  }, [fadeAnim, isVisible])

  // Update elapsed time counter
  useEffect(() => {
    if (!stageStartTime || !provingStage) return

    const interval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - stageStartTime) / 1000)
      setElapsedSeconds(elapsed)
    }, 1000)

    return () => clearInterval(interval)
  }, [stageStartTime, provingStage])

  // Helper to get stage display text
  const getStageText = (stage: ProvingStage | null): string => {
    if (!stage) return ""

    switch (stage) {
      case "simulating":
        return `Simulating transaction... ${elapsedSeconds}s`
      case "witness-generation":
        return `Generating witnesses... ${elapsedSeconds}s`
      case "proving":
        return `Generating proof... ${elapsedSeconds}s`
      case "mining":
        return "Submitting to network..."
      default:
        return ""
    }
  }

  if (!provingStage) return null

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
        <Text style={styles.toastText}>{getStageText(provingStage)}</Text>
      </View>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  toastContainer: {
    position: "absolute",
    bottom: 40,
    right: 16,
    zIndex: 1000,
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
    fontSize: 14,
    color: "#e5e7eb",
    fontWeight: "500",
  },
})
