import React, { ReactNode } from "react"
import { TouchableOpacity, View, Text, StyleSheet } from "react-native"

interface ActionButtonProps {
  icon: ReactNode
  label: string
  onPress: () => void
}

export const ActionButton = ({ icon, label, onPress }: ActionButtonProps) => {
  return (
    <TouchableOpacity style={styles.menuItem} onPress={onPress}>
      <View style={styles.menuIconContainer}>
        {icon}
      </View>
      <Text style={styles.menuLabel}>{label}</Text>
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  menuItem: {
    alignItems: "center",
    gap: 10,
  },
  menuIconContainer: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#7962ff",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  menuLabel: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#efefef",
    lineHeight: 19.6,
  },
})

