/**
 * Color palette for the Obsidion Wallet mobile app
 * Based on the original Tailwind config with custom purple brand colors
 */

export const colors = {
  // Brand colors
  primary: "#6436b4",
  primaryLight: "#7c5dde",
  primaryDark: "#6d4ec7",

  // Theme-specific colors
  light: {
    background: "#F9FAFB", // gray-50
    card: "#FFFFFF", // white
    cardSecondary: "#F3F4F6", // gray-100
    text: "#1F2937", // gray-800
    textSecondary: "#6B7280", // gray-500
    textTertiary: "#9CA3AF", // gray-400
    border: "#E5E7EB", // gray-200
    borderDark: "#D1D5DB", // gray-300
    shadow: "#000000",
    link: "#6436b4",
    linkHover: "#7c5dde",
  },
  dark: {
    background: "#111827", // gray-900
    card: "#1F2937", // gray-800
    cardSecondary: "#374151", // gray-700
    text: "#F9FAFB", // gray-50
    textSecondary: "#D1D5DB", // gray-300
    textTertiary: "#9CA3AF", // gray-400
    border: "#374151", // gray-700
    borderDark: "#4B5563", // gray-600
    shadow: "#000000",
    link: "#a180ff",
    linkHover: "#b89fff",
    activeTab: "#d1c2ff",
    activeTabStrip: "#6d4ec7",
    checkbox: "#7c5dde",
    checkboxHover: "#8263e6",
  },

  // Semantic colors (same for both themes)
  success: "#10B981", // green-500
  successLight: "#34D399", // green-400
  error: "#EF4444", // red-500
  errorLight: "#F87171", // red-400
  warning: "#F59E0B", // yellow-500
  warningLight: "#FBBF24", // yellow-400
  info: "#3B82F6", // blue-500
  infoLight: "#60A5FA", // blue-400

  // Special colors
  white: "#FFFFFF",
  black: "#000000",
  transparent: "transparent",
}

export type ColorTheme = "light" | "dark"

/**
 * Get theme-specific colors based on the current theme
 */
export const getThemeColors = (isDarkMode: boolean) => {
  return isDarkMode ? colors.dark : colors.light
}
