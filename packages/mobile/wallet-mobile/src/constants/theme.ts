import { Platform } from "react-native"

const tintColorLight = "#0a7ea4"
const tintColorDark = "#fff"

export const Colors = {
  light: {
    text: "#11181C",
    background: "#fff",
    tint: tintColorLight,
    icon: "#687076",
    tabIconDefault: "#687076",
    tabIconSelected: tintColorLight,
  },
  dark: {
    text: "#ECEDEE",
    background: "#070908",
    tint: tintColorDark,
    icon: "#9BA1A6",
    tabIconDefault: "#9BA1A6",
    tabIconSelected: tintColorDark,
  },
}

export const AppColors = {
  background: "#070908",
  cardGradientStart: "#A000FF",
  cardGradientEnd: "#0099FF",
  cardGradientOpacity: 0.1,
  secondaryText: "#C2BFBF",
  tabBarBackground: "rgba(255,255,255,0.1)",
  tabBarActiveBackground: "rgba(255,255,255,0.2)",
  inactiveTabText: "#C7CDEA",
  progressGradientStart: "#A000FF",
  progressGradientEnd: "#0099FF",
  buttonCircleActive: "rgba(255,255,255,0.2)",
  buttonCircleInactive: "rgba(255,255,255,0.03)",
}

export const Fonts = Platform.select({
  ios: {
    sans: "system-ui",
    serif: "ui-serif",
    rounded: "ui-rounded",
    mono: "ui-monospace",
  },
  default: {
    sans: "normal",
    serif: "serif",
    rounded: "normal",
    mono: "monospace",
  },
})
