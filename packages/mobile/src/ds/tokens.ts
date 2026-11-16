/** The mobile design system's tokens. */
export const color = {
  canvas: "#070707",
  /** A sheet's, the tab bar's and the search results' fill. */
  sheet: "#212121",
  /** The phone menu's fill. */
  menu: "#131313",
  /** Glass: a panel's, a tile's, a round button's and an idle filter chip's fill. */
  glass: "rgba(255, 255, 255, 0.03)",
  glassRim: "rgba(255, 255, 255, 0.07)",
  /** The rim of a card, a quick action tile and the search results. */
  cardRim: "rgba(255, 255, 255, 0.06)",
  field: "rgba(255, 255, 255, 0.03)",
  fieldRim: "rgba(255, 255, 255, 0.08)",
  fieldFocus: "rgb(173, 51, 255)",
  /** The search field's rim while it has focus. */
  focusRim: "rgba(255, 255, 255, 0.3)",
  /** The web's card surface: an activity row, Home's transactions card, an on menu item. */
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
  /** A credit's amount and a paid badge. */
  good: "rgb(86, 231, 157)",
  /** A pending badge. */
  pending: "#ee9b4e",
  /** An awaiting-claim or request badge. */
  awaiting: "rgb(238, 208, 78)",
  qrDark: "#141413",
  white: "#ffffff",
} as const

export const gradient = {
  brand: "linear-gradient(90deg, #a000ff 0%, #0099ff 100%)",
  /** The brand gradient at the opacity a disabled primary button shows it. */
  brandOff: "linear-gradient(90deg, rgba(160, 0, 255, 0.3) 0%, rgba(0, 153, 255, 0.3) 100%)",
  avatar: "linear-gradient(135deg, #fe708b 0%, #a000ff 100%)",
} as const

/** The pairs a person's avatar gradient takes, from start to end; `avatarColors` picks one by name. */
export const avatarPairs = [
  ["#A000FF", "#FE708B"],
  ["#A000FF", "#0099FF"],
  ["#0099FF", "#56E79D"],
  ["#FF7A00", "#FE708B"],
  ["#EED04E", "#FF7A00"],
  ["#56E79D", "#0099FF"],
  ["#FE708B", "#A000FF"],
  ["#9907FF", "#2E6DFE"],
] as const

/** A status badge's text and its faint fill, the text color at 3%, by tone. */
export const badge = {
  pending: { text: color.pending, fill: "rgba(238, 155, 78, 0.03)" },
  awaitingClaim: { text: color.awaiting, fill: "rgba(238, 208, 78, 0.03)" },
  request: { text: color.awaiting, fill: "rgba(238, 208, 78, 0.03)" },
  failed: { text: color.bad, fill: "rgba(254, 112, 139, 0.03)" },
  cancelled: { text: color.textSecondary, fill: "rgba(191, 194, 215, 0.03)" },
  paid: { text: color.good, fill: "rgba(86, 231, 157, 0.03)" },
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
  /** The inner rim of an activity row and of its neutral action. */
  rowRim: "inset 0 0 0 1px rgba(255, 255, 255, 0.1)",
  /** The haze around a status badge. */
  badge: "0 0 5px rgba(0, 0, 0, 0.1)",
  /** The haze around a filter chip. */
  chip: "0 0 10.9px 3px rgba(0, 0, 0, 0.1)",
} as const

export const space = {
  2: 2,
  4: 4,
  6: 6,
  8: 8,
  10: 10,
  12: 12,
  16: 16,
  20: 20,
  24: 24,
  32: 32,
  40: 40,
} as const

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
  /** An activity row's action button. */
  rowAction: 38,
  /** The icon leading an activity row's action. */
  rowActionIcon: 16,
  /** The icon on an activity row's gradient disc. */
  rowGlyph: 20,
  /** The clock on a status badge. */
  badgeIcon: 12,
  /** The explorer icon after a transaction hash. */
  hashIcon: 14,
  /** The counterparty's avatar over a transaction detail sheet's title. */
  sheetAvatar: 52,
  /** The plain icon in the avatar's place on a detail sheet, such as a deposit's. */
  sheetGlyph: 28,
  /** A chat's avatars, beside a bubble and in its head. */
  chatAvatar: 40,
  /** A contact page's rename and delete buttons. */
  chatAction: 32,
  chatActionIcon: 14,
  /** A chat bubble's narrowest and widest. */
  bubbleMin: 150,
  bubbleMax: 240,
  /** The line under an empty state's title. */
  emptyCopy: 222,
  /** A row's button, such as Add contact. */
  rowButton: 32,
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
  /** Contacts' empty state. */
  contacts: { width: 88, height: 86 },
  /** A contact page with no transfers yet. */
  chat: { width: 118, height: 121 },
} as const

/** A loading activity row's blocks, at the size of what they stand in for. */
export const skeleton = {
  title: { width: 130, height: 14 },
  time: { width: 90, height: 11 },
  amount: { width: 72, height: 14 },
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
  /** A chat bubble's amount. */
  bubble: { fontFamily: font.medium, fontSize: 24, lineHeight: 36 },
  wordmark: { fontFamily: font.regular, fontSize: 24, lineHeight: 35, letterSpacing: -0.6 },
  nav: { fontFamily: font.semiBold, fontSize: 20, lineHeight: 28 },
  cta: { fontFamily: font.semiBold, fontSize: 18, lineHeight: 26 },
  heading: { fontFamily: font.bold, fontSize: 17, lineHeight: 25 },
  lead: { fontFamily: font.regular, fontSize: 16, lineHeight: 24 },
  /** A filter chip's label; the chip that is on sets it bold. */
  chip: { fontFamily: font.regular, fontSize: 16, lineHeight: 21 },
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
