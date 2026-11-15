/**
 * The dark theme, from the web design system (packages/design-system/src/styles/styles.css): its
 * tokens by their names and values, with line heights as its ratios in points. `surfacePlain`,
 * `gradient.brandDisabled` and `size.cta` are values its `.zkm-primary-btn` rules write inline.
 */
export const color = {
  surfaceCanvas: "#181818",
  surfaceCard: "rgba(255, 255, 255, 0.05)",
  surfaceStrong: "rgba(255, 255, 255, 0.2)",
  /** The plain capsule's fill and rim. */
  surfacePlain: "rgba(255, 255, 255, 0.1)",
  brandDisabledBase: "#1a1a1a",
  brandDisabledText: "rgba(255, 255, 255, 0.5)",
  textPrimary: "#fdfdfd",
  textSecondary: "#bfc2d7",
  textMuted: "#8b8fa8",
  accentGreen: "rgb(86, 231, 157)",
  accentPink: "rgb(254, 112, 139)",
  accentOrange: "#ee9b4e",
  borderHairline: "rgba(255, 255, 255, 0.08)",
} as const

export const gradient = {
  brand: "linear-gradient(90deg, #a000ff 0%, #0099ff 100%)",
  /** Over `brandDisabledBase`. */
  brandDisabled: "linear-gradient(90deg, rgba(160, 0, 255, 0.3) 0%, rgba(0, 153, 255, 0.3) 100%)",
} as const

export const space = { 4: 4, 8: 8, 12: 12, 16: 16, 24: 24 } as const

export const radius = { 12: 12, full: 9999 } as const

export const opacity = { pressed: 0.7 } as const

export const size = { cta: 56 } as const

export const typography = {
  hero: { fontSize: 50, lineHeight: 58, fontWeight: "600" },
  display: { fontSize: 32, lineHeight: 37, fontWeight: "600" },
  titleMd: { fontSize: 24, lineHeight: 29, fontWeight: "600" },
  titleSm: { fontSize: 20, lineHeight: 24, fontWeight: "600" },
  section: { fontSize: 18, lineHeight: 23, fontWeight: "600" },
  cardTitle: { fontSize: 16, lineHeight: 20, fontWeight: "600" },
  cardTitleMed: { fontSize: 16, lineHeight: 20, fontWeight: "500" },
  body: { fontSize: 14, lineHeight: 20, fontWeight: "400" },
  bodyMed: { fontSize: 14, lineHeight: 20, fontWeight: "500" },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: "400" },
} as const
