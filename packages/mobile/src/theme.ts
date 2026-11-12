/**
 * The dark theme's tokens, by the names and values the web design system gives them
 * (packages/design-system/src/styles/styles.css). Line heights are its ratios in points.
 */
export const color = {
  surfaceCanvas: "#181818",
  surfaceCard: "rgba(255, 255, 255, 0.05)",
  surfaceStrong: "rgba(255, 255, 255, 0.2)",
  textPrimary: "#fdfdfd",
  textSecondary: "#bfc2d7",
  textMuted: "#8b8fa8",
  accentGreen: "rgb(86, 231, 157)",
  accentPink: "rgb(254, 112, 139)",
  accentOrange: "#ee9b4e",
  borderHairline: "rgba(255, 255, 255, 0.08)",
} as const

export const space = { 4: 4, 8: 8, 12: 12, 16: 16, 24: 24 } as const

export const radius = { 12: 12, full: 9999 } as const

export const opacity = { pressed: 0.7, disabled: 0.5 } as const

export const typography = {
  display: { fontSize: 32, lineHeight: 37, fontWeight: "600" },
  titleMd: { fontSize: 24, lineHeight: 29, fontWeight: "600" },
  titleSm: { fontSize: 20, lineHeight: 24, fontWeight: "600" },
  cardTitle: { fontSize: 16, lineHeight: 20, fontWeight: "600" },
  cardTitleMed: { fontSize: 16, lineHeight: 20, fontWeight: "500" },
  body: { fontSize: 14, lineHeight: 20, fontWeight: "400" },
  bodyMed: { fontSize: 14, lineHeight: 20, fontWeight: "500" },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: "400" },
} as const
