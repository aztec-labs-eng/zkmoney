import { statusTones, type StatusTone } from "../core/src/components"
import { staticFonts } from "../core/src/fonts"
import { px, textStyles, themeValues, type TextStyle, type TextStyleName } from "../core/src/tokens"

/**
 * The mobile design system's tokens. The colors, gradients, shadows, spacing, radii, fonts and type
 * are `@obsidion/design-core`'s, under the names the app's screens use. The sizes and the layout are
 * the app's own.
 */
const design = themeValues("dark")

/** A color's value at an alpha, from its hex or rgb() form. */
function tint(value: string, alpha: number) {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value)
  const channels = hex
    ? hex
        .slice(1)
        .map((pair) => parseInt(pair, 16))
        .join(", ")
    : /^rgb\((.+)\)$/.exec(value)?.[1]
  if (channels === undefined) throw new Error(`No color to tint: ${value}`)
  return `rgba(${channels}, ${alpha})`
}

export const color = {
  canvas: design["surface-dark"],
  /** A sheet's, the tab bar's and the search results' fill. */
  sheet: design["surface-sheet"],
  /** The phone menu's fill. */
  menu: design["surface-phone-menu"],
  /** Glass: a panel's, a tile's, a round button's and an idle filter chip's fill. */
  glass: design["surface-faint"],
  glassRim: design["border-glass"],
  /** The rim of a card, a quick action tile and the search results. */
  cardRim: design["border-tile"],
  field: design["surface-faint"],
  fieldRim: design["border-hairline"],
  fieldFocus: design["purple-400"],
  /** The search field's rim while it has focus. */
  focusRim: design["border-focus"],
  /** The web's card surface: an activity row, Home's transactions card, an on menu item. */
  group: design["surface-card"],
  pill: design["surface-pill"],
  /** A small label capsule's fill, such as the currency beside an amount. */
  chip: design["surface-label"],
  /** The dashed rim of a hint row. */
  hintRim: design["border-hint"],
  divider: design["border-divider"],
  overlay: design["surface-overlay"],
  /** The top bar's fill once a page scrolls under it. The web blurs a thinner one. */
  topBarFill: design["surface-top-bar"],
  /** The tile behind the brand lockup's art. */
  brandTile: design["surface-canvas"],
  /** A disabled primary button's fill, under the faded brand gradient. */
  buttonOff: design["brand-disabled-base"],
  textPrimary: design["text-primary"],
  textSecondary: design["text-secondary"],
  textMuted: design["text-muted"],
  /** Text on a disabled primary button. */
  textOff: design["brand-disabled-text"],
  bad: design["accent-pink"],
  warn: design["accent-yellow"],
  /** A credit's amount and a paid badge. */
  good: design["accent-green"],
  /** A pending badge. */
  pending: design["accent-orange"],
  /** An awaiting-claim or request badge. */
  awaiting: design["accent-gold"],
  qrDark: design["surface-qr"],
  white: design["surface-white"],
} as const

export const gradient = {
  brand: design["gradient-brand"],
  /** The brand gradient at the opacity a disabled primary button shows it. */
  brandOff: design["gradient-brand-off"],
  avatar: design["gradient-avatar"],
} as const

/** A status badge's text and its faint fill, the text color at 3%, by tone. */
export const badge = Object.fromEntries(
  Object.entries(statusTones).map(([tone, { color: token }]) => [
    tone,
    { text: design[token], fill: tint(design[token], 0.03) },
  ]),
) as Readonly<Record<StatusTone, { readonly text: string; readonly fill: string }>>

/** Gradients drawn in SVG, as their stops from start to end. */
export const stops = {
  spinner: [design["spinner-start"], design["spinner-end"]],
} as const

export const shadow = {
  /** The tab bar's lift off the page. */
  tabBar: design["shadow-tabbar"],
  /** The glow around the search field while it has focus. */
  focus: design["shadow-focus"],
  /** The inner rim of an activity row and of its neutral action. */
  rowRim: design["shadow-row-rim"],
  /** The haze around a status badge. */
  badge: design["shadow-badge"],
  /** The haze around a filter chip. */
  chip: design["shadow-chip"],
} as const

export const space = {
  2: px(design["space-2"]),
  4: px(design["space-4"]),
  6: px(design["space-6"]),
  8: px(design["space-8"]),
  10: px(design["space-10"]),
  12: px(design["space-12"]),
  16: px(design["space-16"]),
  20: px(design["space-20"]),
  24: px(design["space-24"]),
  32: px(design["space-32"]),
  40: px(design["space-40"]),
} as const

export const radius = {
  8: px(design["radius-8"]),
  12: px(design["radius-12"]),
  16: px(design["radius-16"]),
  22: px(design["radius-22"]),
  32: px(design["radius-32"]),
  full: px(design["radius-full"]),
} as const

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
  regular: staticFonts[400].name,
  medium: staticFonts[500].name,
  semiBold: staticFonts[600].name,
  bold: staticFonts[700].name,
} as const

/** One of design-core's text styles, as React Native takes it. */
function text(name: TextStyleName) {
  const style: TextStyle = textStyles[name]
  return {
    fontFamily: staticFonts[style.weight].name,
    fontSize: style.size,
    ...(style.leading === undefined ? {} : { lineHeight: style.leading }),
    ...(style.letterSpacing === undefined ? {} : { letterSpacing: style.letterSpacing }),
  }
}

export const type = {
  hero: text("app-hero"),
  /** The hero size with no line height, for a figure that shrinks to fit its line. */
  heroFit: text("app-hero-fit"),
  /** An amount a payment's outcome shows. */
  amount: text("app-amount"),
  landing: text("app-landing"),
  title: text("app-title"),
  /** A chat bubble's amount. */
  bubble: text("app-bubble"),
  wordmark: text("app-wordmark"),
  nav: text("app-nav"),
  cta: text("app-cta"),
  heading: text("app-heading"),
  lead: text("app-lead"),
  /** A filter chip's label; the chip that is on sets it bold. */
  chip: text("app-chip"),
  label: text("app-label"),
  input: text("app-input"),
  stage: text("app-stage"),
  body: text("app-body"),
  bodyMed: text("app-body-med"),
  bodyBold: text("app-body-bold"),
  field: text("app-field"),
  caption: text("app-caption"),
  captionMed: text("app-caption-med"),
  captionBold: text("app-caption-bold"),
  fine: text("app-fine"),
  fineMed: text("app-fine-med"),
} as const
