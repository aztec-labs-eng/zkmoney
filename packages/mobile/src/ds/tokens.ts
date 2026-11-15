/** The mobile design system's tokens. */
export const color = {
  canvas: "#070707",
  /** A sheet's, the tab bar's and the search results' fill. */
  sheet: "#212121",
  /** The phone menu's fill. */
  menu: "#131313",
  /** Glass: a panel's, a tile's and a round button's fill. */
  glass: "rgba(255, 255, 255, 0.03)",
  glassRim: "rgba(255, 255, 255, 0.07)",
  /** The rim of a card, a quick action tile and the search results. */
  cardRim: "rgba(255, 255, 255, 0.06)",
  field: "rgba(255, 255, 255, 0.03)",
  fieldRim: "rgba(255, 255, 255, 0.08)",
  fieldFocus: "rgb(173, 51, 255)",
  /** The search field's rim while it has focus. */
  focusRim: "rgba(255, 255, 255, 0.3)",
  group: "rgba(255, 255, 255, 0.05)",
  pill: "rgba(255, 255, 255, 0.1)",
  /** A small label capsule's fill, such as the currency beside an amount. */
  chip: "rgba(255, 255, 255, 0.06)",
  /** The dashed rim of a hint row. */
  hintRim: "rgba(255, 255, 255, 0.15)",
  divider: "rgba(255, 255, 255, 0.1)",
  overlay: "rgba(7, 7, 7, 0.65)",
  /** The top bar's fill once a page scrolls under it. The web blurs a thinner one. */
  topBarFill: "rgba(29, 10, 58, 0.9)",
  /** The tile behind the brand lockup's art. */
  brandTile: "#181818",
  /** A disabled primary button's fill, under the faded brand gradient. */
  buttonOff: "#1a1a1a",
  textPrimary: "#fdfdfd",
  textSecondary: "#bfc2d7",
  textMuted: "#8b8fa8",
  /** Text on a disabled primary button. */
  textOff: "rgba(255, 255, 255, 0.5)",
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

/** Gradients drawn in SVG, as their stops from start to end. */
export const stops = {
  spinner: ["#7C3AED", "#2D6BFF"],
} as const

export const shadow = {
  /** The tab bar's lift off the page. */
  tabBar: "0 -4px 7.5px 6px rgba(0, 0, 0, 0.5)",
  /** The glow around the search field while it has focus. */
  focus: "0 0 8px 2px rgba(255, 255, 255, 0.15)",
} as const

export const space = { 2: 2, 4: 4, 8: 8, 12: 12, 16: 16, 20: 20, 24: 24, 32: 32, 40: 40 } as const

export const radius = { 8: 8, 12: 12, 16: 16, 22: 22, 32: 32, full: 9999 } as const

export const opacity = { pressed: 0.7, off: 0.5, idle: 0.8 } as const

export const size = {
  cta: 56,
  field: 48,
  fieldLarge: 60,
  iconButton: 50,
  glassCircle: 40,
  tile: 71,
  /** A list row's least height. */
  row: 52,
  topBar: 57,
  /** The tab bar's height above the safe area. */
  tabBar: 67,
  /** An empty list's least height. */
  emptyList: 72,
  /** The widest a centered lead line runs. */
  readable: 306,
  /** A button that fits its label, such as a sheet's "Got it". */
  compactButton: 168,
  qr: 156,
  /** A person's disc in a list row, and the spinner that holds its place. */
  avatar: 44,
  /** The mark leading an option, such as Send via paylink. */
  optionMark: 48,
  /** The check on a finished payment's sheet. */
  resultMark: 64,
  /** The spinner on the signing-in card. */
  cardSpinner: 40,
  /** The icon in the menu button. */
  menuIcon: 30,
  /** The icon in the menu's close button. */
  menuCloseIcon: 32,
} as const

/**
 * Stacking order: a sheet's corner buttons over its head, the top bar over the page, and the menu
 * and sheets over both.
 */
export const layer = { raised: 1, topBar: 2, overlay: 3 } as const

export const layout = {
  /** From the safe area's top to the top bar. */
  topBarInset: 15,
  /** From the safe area's top to a page's first line, clear of the top bar. */
  pageInset: 96,
} as const

/** Illustrations, at the size they show. */
export const art = {
  envelope: { width: 120, height: 102 },
} as const

/** Sen, as four static instances of the web wallet's variable font. */
export const font = {
  regular: "Sen-Regular",
  medium: "Sen-Medium",
  semiBold: "Sen-SemiBold",
  bold: "Sen-Bold",
} as const

export const type = {
  hero: { fontFamily: font.semiBold, fontSize: 50, lineHeight: 60 },
  /** The hero size with no line height, for a figure that shrinks to fit its line. */
  heroFit: { fontFamily: font.semiBold, fontSize: 50 },
  /** An amount a payment's outcome shows. */
  amount: { fontFamily: font.bold, fontSize: 50, lineHeight: 60 },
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
  captionBold: { fontFamily: font.semiBold, fontSize: 12, lineHeight: 17 },
  fine: { fontFamily: font.regular, fontSize: 11, lineHeight: 15 },
  fineMed: { fontFamily: font.medium, fontSize: 11, lineHeight: 15 },
} as const
