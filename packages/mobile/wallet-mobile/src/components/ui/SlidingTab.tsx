import React, { useEffect } from "react"
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Animated,
} from "react-native"

interface SlidingTabProps {
  tabs: string[]
  activeTab: number
  onTabChange: (index: number) => void
}

const MAX_WIDTH = 120

export const SlidingTab = ({ tabs, activeTab, onTabChange }: SlidingTabProps) => {
  const slideAnim = new Animated.Value(activeTab)

  useEffect(() => {
    Animated.spring(slideAnim, {
      toValue: activeTab,
      useNativeDriver: true,
      tension: 80,
      friction: 10,
    }).start()
  }, [activeTab])

  const translateX = slideAnim.interpolate({
    inputRange: [0, tabs.length - 1],
    outputRange: [2, (tabs.length - 1) * MAX_WIDTH + 2],
  })

  return (
    <View style={styles.tabContainer}>
      <Animated.View
        style={[
          styles.activeIndicator,
          {
            width: MAX_WIDTH,
            transform: [{ translateX }],
          },
        ]}
      />
      {tabs.map((tab, index) => (
        <TouchableOpacity
          key={index}
          style={styles.tab}
          onPress={() => onTabChange(index)}
          activeOpacity={0.7}
        >
          <Text
            style={[
              styles.tabText,
              activeTab === index ? styles.tabTextActive : styles.tabTextInactive,
            ]}
          >
            {tab}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  tabContainer: {
    flexDirection: "row",
    backgroundColor: "#1c203d",
    borderRadius: 999,
    padding: 2,
    alignSelf: "center",
    position: "relative",
  },
  activeIndicator: {
    position: "absolute",
    height: "100%",
    backgroundColor: "#7962ff",
    borderRadius: 9999,
    top: 2,
    bottom: 2,
    zIndex: 0,
  },
  tab: {
    paddingHorizontal: 32,
    paddingVertical: 4,
    borderRadius: 9999,
    width: 120,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1,
    maxHeight: 32,
    maxWidth: 120,
  },
  tabText: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 14,
    lineHeight: 22,
  },
  tabTextInactive: {
    color: "#9ca3af",
  },
  tabTextActive: {
    color: "#efefef",
  },
})

