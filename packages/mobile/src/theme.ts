/**
 * The web wallet's dark phone theme: the design system's tokens
 * (packages/design-system/src/styles/styles.css) and the values the wallet's phone shell
 * (packages/web-wallet/src/ui/shell.css) draws with, by what they style.
 */
export const color = {
  canvas: "#070707",
  /** A sheet's and the tab bar's fill. */
  sheet: "#212121",
  /** The phone menu's fill. */
  menu: "#131313",
  /** Glass: a panel's, a tile's and a round button's fill. */
  glass: "rgba(255, 255, 255, 0.03)",
  glassRim: "rgba(255, 255, 255, 0.07)",
  field: "rgba(255, 255, 255, 0.03)",
  fieldRim: "rgba(255, 255, 255, 0.08)",
  fieldFocus: "rgb(173, 51, 255)",
  group: "rgba(255, 255, 255, 0.05)",
  pill: "rgba(255, 255, 255, 0.1)",
  /** The dashed rim of a hint row. */
  hintRim: "rgba(255, 255, 255, 0.15)",
  divider: "rgba(255, 255, 255, 0.1)",
  overlay: "rgba(7, 7, 7, 0.65)",
  textPrimary: "#fdfdfd",
  textSecondary: "#bfc2d7",
  textMuted: "#8b8fa8",
  bad: "rgb(254, 112, 139)",
  warn: "rgb(245, 213, 71)",
  qrDark: "#141413",
  white: "#ffffff",
} as const

export const gradient = {
  brand: "linear-gradient(90deg, #a000ff 0%, #0099ff 100%)",
  /** The brand gradient at the opacity a disabled primary button shows it. */
  brandOff: "linear-gradient(90deg, rgba(160, 0, 255, 0.3) 0%, rgba(0, 153, 255, 0.3) 100%)",
  avatar: "linear-gradient(135deg, #fe708b 0%, #a000ff 100%)",
} as const

export const space = { 4: 4, 8: 8, 12: 12, 16: 16, 20: 20, 24: 24, 32: 32, 40: 40 } as const

export const radius = { 8: 8, 12: 12, 16: 16, 22: 22, 32: 32, full: 9999 } as const

export const opacity = { pressed: 0.7, off: 0.5 } as const

export const size = { cta: 56, field: 48, iconButton: 50, glassCircle: 40, tile: 71 } as const

/** Sen, as four static instances of the web wallet's variable font. */
export const font = {
  regular: "Sen-Regular",
  medium: "Sen-Medium",
  semiBold: "Sen-SemiBold",
  bold: "Sen-Bold",
} as const

export const type = {
  hero: { fontFamily: font.semiBold, fontSize: 50, lineHeight: 60 },
  landing: { fontFamily: font.bold, fontSize: 34, lineHeight: 38, letterSpacing: -0.34 },
  title: { fontFamily: font.bold, fontSize: 24, lineHeight: 35 },
  wordmark: { fontFamily: font.regular, fontSize: 24, lineHeight: 35, letterSpacing: -0.6 },
  nav: { fontFamily: font.semiBold, fontSize: 20, lineHeight: 28 },
  cta: { fontFamily: font.semiBold, fontSize: 18, lineHeight: 26 },
  heading: { fontFamily: font.bold, fontSize: 17, lineHeight: 25 },
  lead: { fontFamily: font.regular, fontSize: 16, lineHeight: 24 },
  label: { fontFamily: font.medium, fontSize: 16, lineHeight: 23 },
  input: { fontFamily: font.regular, fontSize: 15 },
  stage: { fontFamily: font.medium, fontSize: 15, lineHeight: 22 },
  body: { fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  bodyMed: { fontFamily: font.medium, fontSize: 14, lineHeight: 20 },
  bodyBold: { fontFamily: font.semiBold, fontSize: 14, lineHeight: 18 },
  field: { fontFamily: font.medium, fontSize: 13, lineHeight: 19 },
  caption: { fontFamily: font.regular, fontSize: 12, lineHeight: 17 },
  captionMed: { fontFamily: font.medium, fontSize: 12, lineHeight: 18 },
  fine: { fontFamily: font.regular, fontSize: 11, lineHeight: 15 },
} as const
