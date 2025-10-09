import React from "react"
import {
  TouchableOpacity,
  Text,
  StyleSheet,
  ActivityIndicator,
  ViewStyle,
  TextStyle,
} from "react-native"
import { colors, spacing, fontSize, fontWeight, shadows } from "../../theme"

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger"
export type ButtonSize = "sm" | "md" | "lg"

interface ButtonProps {
  onPress: () => void
  children: React.ReactNode
  variant?: ButtonVariant
  size?: ButtonSize
  disabled?: boolean
  loading?: boolean
  isDarkMode?: boolean
  style?: ViewStyle
  textStyle?: TextStyle
  fullWidth?: boolean
}

export const Button: React.FC<ButtonProps> = ({
  onPress,
  children,
  variant = "primary",
  size = "md",
  disabled = false,
  loading = false,
  isDarkMode = false,
  style,
  textStyle,
  fullWidth = false,
}) => {
  const buttonStyles = [
    styles.base,
    styles[`size_${size}`],
    styles[`variant_${variant}`],
    isDarkMode && styles[`variant_${variant}_dark`],
    disabled && styles.disabled,
    fullWidth && styles.fullWidth,
    style,
  ]

  const textStyles = [
    styles.text,
    styles[`text_${size}`],
    styles[`text_variant_${variant}`],
    isDarkMode && styles[`text_variant_${variant}_dark`],
    disabled && styles.text_disabled,
    textStyle,
  ]

  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled || loading}
      style={buttonStyles}
      activeOpacity={0.7}
    >
      {loading ? (
        <ActivityIndicator
          color={variant === "outline" || variant === "ghost" ? colors.primary : colors.white}
        />
      ) : (
        <Text style={textStyles}>{children}</Text>
      )}
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  base: {
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
  },
  fullWidth: {
    width: "100%",
  },

  // Sizes
  size_sm: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
  },
  size_md: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  size_lg: {
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
  },

  // Variants
  variant_primary: {
    backgroundColor: colors.primary,
    ...shadows.sm,
  },
  variant_primary_dark: {
    backgroundColor: colors.primaryLight,
  },
  variant_secondary: {
    backgroundColor: colors.light.cardSecondary,
    borderWidth: 1,
    borderColor: colors.light.border,
  },
  variant_secondary_dark: {
    backgroundColor: colors.dark.cardSecondary,
    borderColor: colors.dark.border,
  },
  variant_outline: {
    backgroundColor: colors.transparent,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  variant_outline_dark: {
    borderColor: colors.primaryLight,
  },
  variant_ghost: {
    backgroundColor: colors.transparent,
  },
  variant_ghost_dark: {
    backgroundColor: colors.transparent,
  },
  variant_danger: {
    backgroundColor: colors.error,
    ...shadows.sm,
  },
  variant_danger_dark: {
    backgroundColor: colors.errorLight,
  },
  disabled: {
    opacity: 0.5,
  },

  // Text styles
  text: {
    fontWeight: fontWeight.semibold,
  },
  text_sm: {
    fontSize: fontSize.sm,
  },
  text_md: {
    fontSize: fontSize.base,
  },
  text_lg: {
    fontSize: fontSize.lg,
  },
  text_variant_primary: {
    color: colors.white,
  },
  text_variant_primary_dark: {
    color: colors.white,
  },
  text_variant_secondary: {
    color: colors.light.text,
  },
  text_variant_secondary_dark: {
    color: colors.dark.text,
  },
  text_variant_outline: {
    color: colors.primary,
  },
  text_variant_outline_dark: {
    color: colors.primaryLight,
  },
  text_variant_ghost: {
    color: colors.primary,
  },
  text_variant_ghost_dark: {
    color: colors.primaryLight,
  },
  text_variant_danger: {
    color: colors.white,
  },
  text_variant_danger_dark: {
    color: colors.white,
  },
  text_disabled: {
    opacity: 1, // Don't double-apply opacity
  },
})
