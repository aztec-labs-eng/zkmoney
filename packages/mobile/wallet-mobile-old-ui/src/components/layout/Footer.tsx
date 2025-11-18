import React from "react"
import { View, Text, StyleSheet } from "react-native"
import { colors, spacing, fontSize, fontWeight } from "../../theme"

interface FooterProps {
  isDarkMode: boolean
}

export const Footer: React.FC<FooterProps> = ({ isDarkMode }) => {
  return (
    <View style={styles.container}>
      <View style={styles.content}>
        <Text style={[styles.text, isDarkMode ? styles.textDark : styles.textLight]}>
          Powered by
        </Text>
        <Text style={[styles.brand, isDarkMode ? styles.brandDark : styles.brandLight]}>AZTEC</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    paddingBottom: spacing.lg,
    paddingTop: spacing.sm,
  },
  content: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
  },
  text: {
    fontSize: fontSize.base,
    marginRight: 6,
    opacity: 0.5,
  },
  textLight: {
    color: colors.light.textSecondary,
  },
  textDark: {
    color: colors.dark.textSecondary,
  },
  brand: {
    fontSize: fontSize.base,
    fontWeight: fontWeight.bold,
    opacity: 0.7,
  },
  brandLight: {
    color: colors.light.text,
  },
  brandDark: {
    color: colors.dark.text,
  },
})
