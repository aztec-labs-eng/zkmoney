import React from "react"
import { View, StyleSheet, ViewStyle } from "react-native"
import { colors, spacing, shadows } from "../../theme"

interface CardProps {
  children: React.ReactNode
  isDarkMode?: boolean
  style?: ViewStyle
  padding?: keyof typeof spacing
  shadow?: keyof typeof shadows
}

export const Card: React.FC<CardProps> = ({
  children,
  isDarkMode = false,
  style,
  padding = "xl",
  shadow = "lg",
}) => {
  const cardStyles = [
    styles.base,
    isDarkMode ? styles.dark : styles.light,
    shadows[shadow],
    { padding: spacing[padding] },
    style,
  ]

  return <View style={cardStyles}>{children}</View>
}

const styles = StyleSheet.create({
  base: {
    borderRadius: 12,
    marginHorizontal: spacing.lg,
    marginVertical: spacing.sm,
  },
  light: {
    backgroundColor: colors.white,
  },
  dark: {
    backgroundColor: colors.dark.card,
  },
})
