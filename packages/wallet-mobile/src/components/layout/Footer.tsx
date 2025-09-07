import React from "react"
import { View, Text, StyleSheet } from "react-native"

interface FooterProps {
  isDarkMode: boolean
}

export const Footer: React.FC<FooterProps> = ({ isDarkMode }) => {
  return (
    <View style={styles.footer}>
      <View style={styles.container}>
        <Text style={[styles.poweredByText, isDarkMode && styles.poweredByTextDark]}>
          Powered by
        </Text>
        <Text style={[styles.aztecLogo, isDarkMode && styles.aztecLogoDark]}>AZTEC</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  footer: {
    paddingBottom: 16,
    paddingTop: 8,
  },
  container: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
  },
  poweredByText: {
    fontSize: 16,
    color: "#6b7280",
    marginRight: 6,
    opacity: 0.5,
  },
  poweredByTextDark: {
    color: "#d1d5db",
  },
  aztecLogo: {
    fontSize: 16,
    fontWeight: "bold",
    color: "#1f2937",
    opacity: 0.7,
  },
  aztecLogoDark: {
    color: "#f3f4f6",
  },
})
