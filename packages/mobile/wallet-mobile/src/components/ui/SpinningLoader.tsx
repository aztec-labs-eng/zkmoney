import { useEffect, useRef } from "react"
import { Animated, Easing, View, StyleSheet } from "react-native"

interface SpinningLoaderProps {
  size?: number
  borderWidth?: number
  color?: string
}

export const SpinningLoader = ({
  size = 60,
  borderWidth = 3,
  color = "#7962ff",
}: SpinningLoaderProps) => {
  const spinValue = useRef(new Animated.Value(0)).current

  useEffect(() => {
    spinValue.setValue(0)
    Animated.loop(
      Animated.timing(spinValue, {
        toValue: 1,
        duration: 1500,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    ).start()
  }, [spinValue])

  const spin = spinValue.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  })

  const borderRadius = size / 2
  const innerSize = size - borderWidth * 2 - 4
  const innerRadius = innerSize / 2

  return (
    <Animated.View
      style={[
        styles.loadingCircle,
        {
          width: size,
          height: size,
          borderRadius,
          borderWidth,
          borderColor: color,
          transform: [{ rotate: spin }],
        },
      ]}
    >
      <View
        style={[
          styles.loadingInner,
          {
            width: innerSize,
            height: innerSize,
            borderRadius: innerRadius,
          },
        ]}
      />
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  loadingCircle: {
    borderTopColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  loadingInner: {
    backgroundColor: "#1c203d",
  },
})